import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Everything runs in memory: the local product file and the access file are never written to disk,
// Supabase is switched off, and Accurate is a fake fetch. No live API is called.
const memory = vi.hoisted(() => new Map<string, string>());
const settings = vi.hoisted(() => ({ ppnReportDate: "2026-09-30" }));

vi.mock("node:fs", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:fs")>();
  const mine = (file: unknown) => /[\\/]data[\\/](products|access)\.json$/.test(String(file));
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
  getStore: async () => ({ getSettings: async () => ({ ppnReportDate: settings.ppnReportDate }), listOrderedSkus: async () => [] }),
}));

import { listAudit } from "@/lib/access/store";
import type { CostPoint } from "@/lib/products/cost";
import { advanceHppSync, applyHppPreview, beginHppPreview, planHppContinue } from "@/lib/products/hpp-sync";
import { getHppRun, listHppRuns, saveManualCost, type ProductRow } from "@/lib/products/service";

function product(sku: string, patch: Partial<ProductRow> = {}): ProductRow {
  return {
    sku, name: sku, categoryId: null, categoryName: null, brandId: null, brandName: null, active: true,
    accurateFound: "true", hpp: null, hppSource: null, hppDate: null, hppCarried: false, firstSoldAt: null,
    createdBy: null, updatedBy: null, jubelioItemId: null, nameSource: null, ...patch,
  };
}

function cost(sku: string, periodMonth: string, unitCost: number, source: "accurate" | "manual", fetchedAt = "2026-11-04T03:00:00Z"): CostPoint {
  return { sku, periodMonth, unitCost, source, fetchedAt };
}

const accurate: Record<string, number | null> = { P1: 120, P2: 70, P3: 30, P4: null };
const asked: string[] = [];

/** Fake Accurate: token endpoint, then get-nearest-cost by itemNo. Nothing else is reachable. */
const fakeFetch: typeof fetch = async (input) => {
  const url = new URL(String(input));
  if (url.hostname === "account.accurate.id") return Response.json({ s: true, d: { database: { host: "https://fake.accurate.test" } } });
  if (url.hostname !== "fake.accurate.test") throw new Error("unexpected host " + url.hostname);
  const sku = url.searchParams.get("itemNo") ?? "";
  asked.push(sku + "@" + url.searchParams.get("transDate"));
  const value = accurate[sku];
  if (value == null) return new Response("{}", { status: 404 });
  return Response.json({ s: true, d: { id: "id-" + sku, unitCost: value } });
};

function seed(costs: CostPoint[], products = [product("P1"), product("P2"), product("P3"), product("P4", { accurateFound: "unknown" }), product("OFF", { active: false })]) {
  memory.set(process.cwd() + "/data/products.json", JSON.stringify({ categories: [], brands: [], products, costs, runs: [] }));
}

function stored(): { costs: CostPoint[]; products: ProductRow[] } {
  return JSON.parse(memory.get(process.cwd() + "/data/products.json")!);
}

const october = (rows: CostPoint[]) => rows.filter((row) => row.periodMonth === "2026-10-01").sort((a, b) => (a.sku + a.source).localeCompare(b.sku + b.source));

beforeEach(() => {
  memory.clear();
  asked.length = 0;
  settings.ppnReportDate = "2026-09-30";
  vi.stubEnv("SUPABASE_URL", "");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
  vi.stubEnv("ACCURATE_API_TOKEN", "test-token");
  vi.stubEnv("ACCURATE_SIGNATURE_KEY", "test-key");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("refresh HPP for a chosen month: preview, then apply", () => {
  const before = [
    cost("P1", "2026-10-01", 100, "accurate"),
    cost("P2", "2026-10-01", 50, "manual"),
    cost("P2", "2026-10-01", 60, "accurate"),
    cost("P1", "2026-11-01", 111, "accurate"),
  ];

  async function preview() {
    const started = await beginHppPreview("2026-10", "kak@toko.test");
    expect(started.mode).toBe("preview");
    const step = await advanceHppSync(60_000, fakeFetch);
    expect(step.run.status).toBe("done");
    return step.run;
  }

  it("reads every active SKU for that month and writes nothing until applied", async () => {
    seed(before);
    const snapshot = JSON.stringify(stored().costs);
    const run = await preview();
    expect(asked.sort()).toEqual(["P1@01/10/2026", "P2@01/10/2026", "P3@01/10/2026", "P4@01/10/2026"]);
    expect(JSON.stringify(stored().costs)).toBe(snapshot);
    expect(stored().products.find((row) => row.sku === "P4")?.accurateFound).toBe("unknown");
    expect(run.summary).toMatchObject({ month: "2026-10-01", skus: 4, read: 3, notFound: 1, changed: 3, added: 1, manualReplaced: 1, totalBefore: 150, totalAfter: 220, appliedAt: null });
    expect(run.summary?.manualRows).toEqual([{ sku: "P2", manual: 50, accurate: 70 }]);
    expect(run.readings).toEqual([]);
    expect(run.writes.map((row) => row.sku).sort()).toEqual(["P1", "P2", "P3"]);
    // The list sent to the browser carries the summary but not the rows to write.
    const listed = (await listHppRuns())[0];
    expect(listed.summary?.changed).toBe(3);
    expect(listed.writes).toEqual([]);
  });

  it("apply overwrites the month with Accurate, manual rows included, and leaves other months alone", async () => {
    seed(before);
    const run = await preview();
    const applied = await applyHppPreview(run.id, "kak@toko.test");
    expect(applied.summary).toMatchObject({ written: 3, skippedNewManual: 0, appliedBy: "kak@toko.test" });
    const rows = october(stored().costs);
    expect(rows.map((row) => [row.sku, row.source, row.unitCost])).toEqual([["P1", "accurate", 120], ["P2", "accurate", 70], ["P3", "accurate", 30]]);
    expect(stored().costs.find((row) => row.periodMonth === "2026-11-01")?.unitCost).toBe(111);
    expect((await getHppRun(run.id))?.summary?.appliedAt).toBeTruthy();
    const audit = (await listAudit()).find((row) => row.action === "hpp.refresh");
    expect(audit?.entityId).toBe("2026-10-01");
    expect(JSON.stringify(audit?.before)).toContain("\"manual\":50");
    // Manual edits stay possible after a refresh, and win again for that month.
    await saveManualCost("P1", 999, "koreksi", "kak@toko.test", "2026-10-01");
    expect(october(stored().costs).find((row) => row.sku === "P1" && row.source === "manual")?.unitCost).toBe(999);
    await expect(applyHppPreview(run.id, "kak@toko.test")).rejects.toThrow(/sudah diterapkan/);
  });

  it("skips a SKU whose manual HPP was saved after the preview, because nobody saw it", async () => {
    seed(before);
    const run = await preview();
    await new Promise((resolve) => setTimeout(resolve, 5));
    await saveManualCost("P1", 999, "koreksi", "kak@toko.test", "2026-10-01");
    const applied = await applyHppPreview(run.id, null);
    expect(applied.summary).toMatchObject({ written: 2, skippedNewManual: 1 });
    const p1 = october(stored().costs).filter((row) => row.sku === "P1");
    // The old Accurate row stays untouched and the newer manual value keeps winning.
    expect(p1.map((row) => [row.source, row.unitCost])).toEqual([["accurate", 100], ["manual", 999]]);
  });

  it("refuses a preview older than 6 hours", async () => {
    seed(before);
    const run = await preview();
    await expect(applyHppPreview(run.id, null, new Date(Date.now() + 7 * 3600_000))).rejects.toThrow(/lebih dari 6 jam/);
  });

  it("never refreshes a closed month, when previewing or when applying", async () => {
    seed(before);
    await expect(beginHppPreview("2026-09", null)).rejects.toThrow(/tutup buku/);
    await expect(beginHppPreview("2027-02", null)).rejects.toThrow(/belum dimulai/);
    const run = await preview();
    settings.ppnReportDate = "2026-10-31";
    await expect(applyHppPreview(run.id, null)).rejects.toThrow(/tutup buku/);
    await expect(beginHppPreview("2026-10", null)).rejects.toThrow(/tutup buku/);
    expect(october(stored().costs).find((row) => row.sku === "P1")?.unitCost).toBe(100);
  });

  it("does not start while another sync is running", async () => {
    seed(before);
    await beginHppPreview("2026-10", null);
    await expect(beginHppPreview("2026-11", null)).rejects.toThrow(/masih berjalan/);
  });
});

describe("daily refresh of last month and this month", () => {
  it("re-reads Accurate rows older than today, keeps manual rows, and runs once a day", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-12T03:00:00Z"));
    seed([
      cost("P1", "2026-10-01", 100, "accurate"),
      cost("P2", "2026-10-01", 100, "accurate"),
      cost("P3", "2026-10-01", 100, "accurate"),
      cost("P1", "2026-11-01", 100, "accurate", "2026-12-11T10:00:00Z"),
      cost("P2", "2026-11-01", 55, "manual", "2026-12-01T10:00:00Z"),
      cost("P2", "2026-11-01", 100, "accurate", "2026-12-01T10:00:00Z"),
      cost("P3", "2026-11-01", 100, "accurate", "2026-12-11T10:00:00Z"),
      cost("P1", "2026-12-01", 100, "accurate", "2026-12-11T10:00:00Z"),
      cost("P2", "2026-12-01", 100, "accurate", "2026-12-11T10:00:00Z"),
      cost("P3", "2026-12-01", 100, "accurate", "2026-12-11T10:00:00Z"),
    ], [product("P1"), product("P2"), product("P3")]);
    expect(await planHppContinue(Date.now())).toBe("resume");
    const step = await advanceHppSync(60_000, fakeFetch);
    expect(step.run).toMatchObject({ mode: "cron", status: "done" });
    // October (older than last month) and the manual SKU's November are not read.
    expect(asked.sort()).toEqual(["P1@01/11/2026", "P1@01/12/2026", "P2@01/12/2026", "P3@01/11/2026", "P3@01/12/2026"]);
    const rows = stored().costs;
    expect(rows.find((row) => row.sku === "P2" && row.periodMonth === "2026-11-01" && row.source === "manual")?.unitCost).toBe(55);
    expect(rows.find((row) => row.sku === "P1" && row.periodMonth === "2026-12-01")?.unitCost).toBe(120);
    expect(rows.find((row) => row.sku === "P1" && row.periodMonth === "2026-10-01")?.unitCost).toBe(100);
    // Same day again: nothing left to do, even though a read could have failed.
    expect(await planHppContinue(Date.now())).toBe("idle");
  });

  it("stops once last month is closed, and stops completely when both months are closed", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-12T03:00:00Z"));
    const rows = [cost("P1", "2026-10-01", 100, "accurate"), cost("P1", "2026-11-01", 100, "accurate", "2026-12-11T10:00:00Z"), cost("P1", "2026-12-01", 100, "accurate", "2026-12-11T10:00:00Z")];
    seed(rows, [product("P1")]);
    settings.ppnReportDate = "2026-11-30";
    await advanceHppSync(60_000, fakeFetch);
    expect(asked).toEqual(["P1@01/12/2026"]);
    asked.length = 0;
    seed(rows, [product("P1")]);
    settings.ppnReportDate = "2026-12-31";
    expect(await planHppContinue(Date.now())).toBe("idle");
  });
});
