import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as XLSX from "xlsx";
import { describe, expect, it } from "vitest";
import { WorkbookError } from "@/lib/cleanup/read-xlsx";
import { bundleTemplateWorkbook } from "@/lib/domain/bundle-template";
import { BUNDLE_IMPORT_EMPTY, readBundleWeightWorkbook, selectLegacyBundles } from "@/lib/domain/bundle-workbook";

function sheet(name: string, rows: unknown[][]): Buffer {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), name);
  return XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer;
}

function components(buffer: Buffer) {
  const parsed = readBundleWeightWorkbook(buffer);
  expect(parsed.format).toBe("components");
  if (parsed.format !== "components") throw new Error("expected component format");
  return parsed;
}

describe("bundle weight workbook", () => {
  it("reads the template example as a 50/50 bundle", () => {
    const parsed = components(bundleTemplateWorkbook());
    expect(parsed.failed).toEqual([]);
    expect(parsed.bundles).toEqual([{
      bundleSku: "CONTOH-PAKET",
      components: [
        { sku: "CONTOH-A", qty: 1, weightPct: 50 },
        { sku: "CONTOH-B", qty: 1, weightPct: 50 },
      ],
    }]);
  });

  it("accepts headers regardless of case and spaces versus underscores", () => {
    const parsed = components(sheet("Bobot Bundle", [
      ["SKU Bundle", "SKU Komponen", "Qty", "Bobot Persen"],
      ["PAKET", "A", 1, 40],
      ["PAKET", "B", 1, 60],
    ]));
    expect(parsed.failed).toEqual([]);
    expect(parsed.bundles[0]?.components.map((row) => row.weightPct)).toEqual([40, 60]);
  });

  it("rejects a bundle whose weights do not total 100", () => {
    const parsed = components(sheet("Bobot Bundle", [
      ["sku_bundle", "sku_komponen", "qty", "bobot_persen"],
      ["PAKET", "A", 1, 40],
      ["PAKET", "B", 1, 40],
    ]));
    expect(parsed.bundles).toEqual([]);
    expect(parsed.failed[0]?.bundleSku).toBe("PAKET");
    expect(parsed.failed[0]?.error).toMatch(/100%/);
  });

  it("rejects a duplicate component SKU", () => {
    const parsed = components(sheet("Bobot Bundle", [
      ["sku_bundle", "sku_komponen", "qty", "bobot_persen"],
      ["PAKET", "A", 1, 50],
      ["PAKET", "A", 1, 50],
    ]));
    expect(parsed.failed[0]?.error).toMatch(/dobel/);
  });

  it("rejects an empty qty", () => {
    const parsed = components(sheet("Bobot Bundle", [
      ["sku_bundle", "sku_komponen", "qty", "bobot_persen"],
      ["PAKET", "A", "", 100],
    ]));
    expect(parsed.failed[0]?.error).toMatch(/Qty/);
  });

  it("splits by qty when every weight in the bundle is blank", () => {
    const parsed = components(sheet("Bobot Bundle", [
      ["sku_bundle", "sku_komponen", "qty", "bobot_persen"],
      ["PAKET", "A", 1, ""],
      ["PAKET", "B", 3, null],
    ]));
    expect(parsed.failed).toEqual([]);
    expect(parsed.bundles[0]?.components).toEqual([
      { sku: "A", qty: 1, weightPct: 25 },
      { sku: "B", qty: 3, weightPct: 75 },
    ]);
  });

  it("rejects a Bobot Bundle sheet that is missing a required column instead of reading it as the old format", () => {
    expect(() => readBundleWeightWorkbook(sheet("Bobot Bundle", [
      ["sku_komponen", "sku_bundle", "bobot_persen"],
      ["A", "P", 100],
    ]))).toThrow(/qty/);
  });

  it("still reads the old Tabel Bundle sheet", () => {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
    const parsed = readBundleWeightWorkbook(readFileSync(path.join(root, "samples/bobot-bundle.xlsx")));
    expect(parsed.format).toBe("legacy");
    if (parsed.format !== "legacy") return;
    expect(parsed.rows.length).toBeGreaterThan(0);
    expect(parsed.rows[0]).toEqual(expect.objectContaining({ bundleKey: expect.any(String), bobot: expect.any(Number) }));
  });

  it("names the new format and the template when the file is empty", () => {
    expect(() => readBundleWeightWorkbook(sheet("Kosong", [["Catatan"]]))).toThrow(WorkbookError);
    try {
      readBundleWeightWorkbook(sheet("Kosong", [["Catatan"]]));
    } catch (error) {
      expect(error).toBeInstanceOf(WorkbookError);
      expect((error as Error).message).toBe(BUNDLE_IMPORT_EMPTY);
      expect((error as Error).message).toMatch(/Bobot Bundle/);
      expect((error as Error).message).toMatch(/\/api\/weights\/template/);
    }
  });
});

describe("legacy bundle import", () => {
  const bundles = [
    { bundleSku: "SUDAH", components: [{ sku: "A", qty: 1, weightPct: 100 }] },
    { bundleSku: "BARU", components: [{ sku: "B", qty: 1, weightPct: 50 }, { sku: "C", qty: 1, weightPct: 50 }] },
    { bundleSku: "UTUH", components: [{ sku: "UTUH", qty: 1, weightPct: 100 }] },
  ];

  it("skips paket that already have components and ignores an unsplit key", () => {
    expect(selectLegacyBundles(bundles, new Set(["SUDAH"]))).toEqual({
      save: [bundles[1]],
      skipped: 1,
      skippedSkus: ["SUDAH"],
    });
  });
});
