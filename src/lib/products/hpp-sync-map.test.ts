import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const memory = vi.hoisted(() => new Map<string, string>());

vi.mock("node:fs", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:fs")>();
  const mine = (file: unknown) => /[\\/]data[\\/](products|access|sku-sync-maps)\.json$/.test(String(file));
  const patched = {
    ...original,
    mkdirSync: ((file: unknown, ...rest: unknown[]) => (String(file).endsWith("data") ? undefined : (original.mkdirSync as (...args: unknown[]) => unknown)(file, ...rest))) as typeof original.mkdirSync,
    readFileSync: ((file: unknown, ...rest: unknown[]) => {
      if (mine(file)) {
        const text = memory.get(String(file));
        if (text == null) throw new Error("ENOENT");
        return text;
      }
      return (original.readFileSync as (...args: unknown[]) => unknown)(file, ...rest);
    }) as typeof original.readFileSync,
    writeFileSync: ((file: unknown, data: unknown, ...rest: unknown[]) => {
      if (mine(file)) {
        memory.set(String(file), String(data));
        return undefined;
      }
      return (original.writeFileSync as (...args: unknown[]) => unknown)(file, data, ...rest);
    }) as typeof original.writeFileSync,
  };
  return { ...patched, default: patched };
});

vi.mock("@/lib/db", () => ({
  getStore: async () => ({ getSettings: async () => ({ ppnReportDate: "2026-09-30" }), listOrderedSkus: async () => [] }),
}));

import type { CostPoint } from "@/lib/products/cost";
import { advanceHppSync, beginHppPreview, beginHppSync } from "@/lib/products/hpp-sync";
import { SEEDED_SKU_SYNC_MAPS } from "@/lib/products/sku-sync-map";
import type { ProductRow } from "@/lib/products/service";

function product(sku: string): ProductRow {
  return {
    sku, name: sku, categoryId: null, categoryName: null, brandId: null, brandName: null, active: true,
    accurateFound: "true", hpp: null, hppSource: null, hppDate: null, hppCarried: false, firstSoldAt: null,
  };
}

const accurate: Record<string, number | null> = {
  MRI001002L: 3500,
  MRI001001L: 3500,
  BGSSRA700: 8200,
  BGSSRA700BR: 0,
  ZERO: 0,
};
const asked: string[] = [];

const fakeFetch: typeof fetch = async (input) => {
  const url = new URL(String(input));
  if (url.hostname === "account.accurate.id") return Response.json({ s: true, d: { database: { host: "https://fake.accurate.test" } } });
  const sku = url.searchParams.get("itemNo") ?? url.searchParams.get("no") ?? "";
  asked.push(sku);
  const value = accurate[sku];
  if (value == null) return new Response("{}", { status: 404 });
  return Response.json({ s: true, d: { id: "id-" + sku, unitCost: value } });
};

function seed(products: ProductRow[], costs: CostPoint[] = []) {
  memory.set(process.cwd() + "/data/products.json", JSON.stringify({ categories: [], brands: [], products, costs, runs: [] }));
  memory.set(process.cwd() + "/data/sku-sync-maps.json", JSON.stringify({ maps: SEEDED_SKU_SYNC_MAPS }));
}

function stored(): { costs: CostPoint[] } {
  return JSON.parse(memory.get(process.cwd() + "/data/products.json")!);
}

beforeEach(() => {
  memory.clear();
  asked.length = 0;
  vi.stubEnv("SUPABASE_URL", "");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
  vi.stubEnv("ACCURATE_API_TOKEN", "test-token");
  vi.stubEnv("ACCURATE_SIGNATURE_KEY", "test-key");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("HPP sync with SKU mapping", () => {
  it("stores Mirai Box HPP as Accurate PCS cost times 3 and leaves MRI001001L at the PCS cost", async () => {
    seed([product("MRI001002L"), product("MRI001001L")]);
    await beginHppSync("manual", "kak@toko.test");
    const step = await advanceHppSync(60_000, fakeFetch);
    expect(step.run.status).toBe("done");
    expect([...new Set(asked)].sort()).toEqual(["MRI001001L", "MRI001002L"]);
    expect(stored().costs.filter((row) => row.sku === "MRI001002L").every((row) => row.unitCost === 10500)).toBe(true);
    expect(stored().costs.filter((row) => row.sku === "MRI001001L").every((row) => row.unitCost === 3500)).toBe(true);
    expect(stored().costs.some((row) => row.sku === "MRI001002L")).toBe(true);
  });

  it("pulls Bagus Group HPP from the parent Persediaan SKU instead of the Group 0 cost", async () => {
    seed([product("BGSSRA700BR")]);
    await beginHppSync("manual", "kak@toko.test");
    await advanceHppSync(60_000, fakeFetch);
    expect(asked.every((sku) => sku === "BGSSRA700")).toBe(true);
    expect(asked.length).toBeGreaterThan(0);
    expect(stored().costs.filter((row) => row.sku === "BGSSRA700BR").every((row) => row.unitCost === 8200)).toBe(true);
    expect(stored().costs.some((row) => row.sku === "BGSSRA700BR")).toBe(true);
  });

  it("treats Accurate 0 as missing HPP and does not save a Rp0 Accurate row", async () => {
    seed([product("ZERO")]);
    await beginHppSync("manual", "kak@toko.test");
    const step = await advanceHppSync(60_000, fakeFetch);
    expect(step.run.notFoundCount).toBeGreaterThan(0);
    expect(step.run.okCount).toBe(0);
    expect(stored().costs.find((row) => row.sku === "ZERO")).toBeUndefined();
    expect(JSON.parse(memory.get(process.cwd() + "/data/products.json")!).products.find((row: { sku: string; accurateFound: string }) => row.sku === "ZERO")?.accurateFound).toBe("true");
  });

  it("applies mapping on a month preview and still does not overwrite a manual HPP on daily refresh", async () => {
    seed(
      [product("MRI001002L")],
      [{ sku: "MRI001002L", periodMonth: "2026-10-01", unitCost: 9999, source: "manual", fetchedAt: "2026-10-02T00:00:00Z" }],
    );
    const preview = await beginHppPreview("2026-10", "kak@toko.test");
    const read = await advanceHppSync(60_000, fakeFetch);
    expect(read.run.id).toBe(preview.id);
    expect(read.run.summary?.manualRows).toEqual([{ sku: "MRI001002L", manual: 9999, accurate: 10500 }]);
    expect(stored().costs.find((row) => row.sku === "MRI001002L" && row.source === "manual")?.unitCost).toBe(9999);
  });
});
