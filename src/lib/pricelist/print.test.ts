import { PDFDocument } from "pdf-lib";
import * as XLSX from "xlsx";
import { describe, expect, it } from "vitest";
import { buildPriceListPdf, fitText, pdfRupiah, pdfSafe, wrapText } from "@/lib/pricelist/pdf";
import { parsePrintRequest, printPdfInput, renderPriceListPdf } from "@/lib/pricelist/print";
import { normalizePriceListSettings, type PriceListProduct } from "@/lib/pricelist/pricing";
import { parseSrpCell, parseSrpSheet, priceListSheetRows, priceListWorkbookBuffer } from "@/lib/pricelist/sheet";

const settings = normalizePriceListSettings({ discounts: { pos: 5, website: 5, internal: 7, tier1: 10, tier2: 20, distributor: 30 } }); // AJ-31 discounts, so the arithmetic below stays readable
const names = { brands: [{ id: "b1", name: "Bee & Flower" }, { id: "b2", name: "Kopi Kita" }], categories: [{ id: "c1", name: "Madu" }] };
const now = new Date("2026-12-09T09:00:00Z");

function product(patch: Partial<PriceListProduct> = {}): PriceListProduct {
  return { sku: "A-1", name: "Madu klanceng 81 gr", brandId: "b1", brandName: "Bee & Flower", categoryId: "c1", categoryName: "Madu", hpp: 40_000, srp: 100_000, ...patch };
}

const list = [
  product({ sku: "B-1", name: "Kopi arabika", brandId: "b2", brandName: "Kopi Kita", srp: 80_000, hpp: 30_000 }),
  product({ sku: "A-2", name: "Madu hutan", srp: 150_000 }),
  product({ sku: "A-1" }),
  product({ sku: "A-3", name: "Madu tanpa SRP", srp: null }),
];

describe("print request", () => {
  it("keeps the fixed channel order, drops unknown ids, and needs at least one channel", () => {
    expect(parsePrintRequest({ channels: ["tier1", "marketplace", "tier1", "nope"] }).channels).toEqual(["marketplace", "tier1"]);
    expect(() => parsePrintRequest({ channels: [] })).toThrow(/minimal satu/);
    expect(() => parsePrintRequest({ channels: ["x"] })).toThrow();
    expect(() => parsePrintRequest(null)).toThrow();
    const request = parsePrintRequest({ channels: ["pos"], title: "  ", q: " madu ", brandId: "b1" });
    expect(request.title).toBe("Price List");
    expect(request.q).toBe("madu");
    expect(request.brandId).toBe("b1");
  });
});

describe("price list PDF content", () => {
  it("contains only the chosen channels, only products with an SRP, filtered by brand, and never HPP", () => {
    const request = parsePrintRequest({ channels: ["marketplace", "tier1"], brandId: "b1", title: "Reseller" });
    const { input, skippedWithoutSrp } = printPdfInput(list, settings, request, names, now);
    expect(input.columns.map((column) => column.id)).toEqual(["marketplace", "tier1"]);
    // Sorted by brand, then product name ("Madu hutan" before "Madu klanceng").
    expect(input.rows.map((row) => row.sku)).toEqual(["A-2", "A-1"]);
    expect(skippedWithoutSrp).toBe(1);
    expect(input.rows[0]?.prices).toEqual({ marketplace: 150_000, tier1: 135_000 });
    expect(input.subtitle).toBe("Brand: Bee & Flower");
    expect(input.generatedAt).toContain("2026");
    const json = JSON.stringify(input);
    expect(json).not.toContain("40000");
    expect(json).not.toContain("hpp");
    expect(json).not.toContain("margin");
  });

  it("prices every channel from the saved settings and sorts by brand then name", () => {
    const request = parsePrintRequest({ channels: ["marketplace", "pos", "internal", "tier1", "tier2", "distributor", "website"] });
    const { input } = printPdfInput(list, settings, request, names, now);
    expect(input.rows.map((row) => row.sku)).toEqual(["A-2", "A-1", "B-1"]);
    expect(input.rows[1]?.prices).toEqual({ marketplace: 100_000, pos: 95_000, website: 95_000, internal: 93_000, tier1: 90_000, tier2: 80_000, distributor: 70_000 });
    expect(input.columns[0]?.label).toBe("Marketplace (SRP)");
  });
});

describe("price list PDF file", () => {
  it("is a real PDF with a page per ~45 rows, and landscape when there are many columns", async () => {
    const many = Array.from({ length: 130 }, (_, index) => product({ sku: "S" + String(index).padStart(3, "0"), name: "Produk " + index, srp: 50_000 + index }));
    const wide = await renderPriceListPdf(many, settings, parsePrintRequest({ channels: ["marketplace", "pos", "website", "tier1"] }), names, now);
    expect(wide.pdf.subarray(0, 5).toString()).toBe("%PDF-");
    expect(wide.rows).toBe(130);
    const doc = await PDFDocument.load(wide.pdf);
    expect(doc.getPageCount()).toBeGreaterThanOrEqual(3);
    expect(doc.getPage(0).getWidth()).toBe(842);
    const narrow = await renderPriceListPdf(many.slice(0, 5), settings, parsePrintRequest({ channels: ["marketplace", "tier1"] }), names, now);
    const narrowDoc = await PDFDocument.load(narrow.pdf);
    expect(narrowDoc.getPageCount()).toBe(1);
    expect(narrowDoc.getPage(0).getWidth()).toBe(595);
  });

  it("still produces a PDF with long names, odd characters, and no matching product", async () => {
    const odd = [product({ name: "Madu \u201cpremium\u201d \u2014 kelapa sawit \u4e2d\u6587 ".repeat(6), srp: 99_000 })];
    const first = await buildPriceListPdf(printPdfInput(odd, settings, parsePrintRequest({ channels: ["marketplace"] }), names, now).input);
    expect((await PDFDocument.load(first)).getPageCount()).toBe(1);
    const empty = await renderPriceListPdf(list, settings, parsePrintRequest({ channels: ["marketplace"], q: "tidak ada" }), names, now);
    expect(empty.rows).toBe(0);
    expect((await PDFDocument.load(empty.pdf)).getPageCount()).toBe(1);
  });

  it("formats rupiah, strips unsupported characters, and fits text to a width", () => {
    expect(pdfRupiah(1_250_000)).toBe("Rp 1.250.000");
    expect(pdfRupiah(0)).toBe("-");
    expect(pdfRupiah(undefined)).toBe("-");
    expect(pdfSafe("a\u2014b \u4e2d")).toBe("a-b ?");
    const font = { widthOfTextAtSize: (text: string, size: number) => text.length * size * 0.5 };
    expect(fitText("pendek", font, 10, 100)).toBe("pendek");
    const cut = fitText("teks yang sangat panjang sekali", font, 10, 60);
    expect(cut.endsWith("...")).toBe(true);
    expect(font.widthOfTextAtSize(cut, 10)).toBeLessThanOrEqual(60);
    expect(wrapText("satu dua tiga empat lima", font, 10, 60).every((line) => font.widthOfTextAtSize(line, 10) <= 60)).toBe(true);
  });
});

describe("Excel import and export", () => {
  it("reads Indonesian and plain price formats", () => {
    expect(parseSrpCell(125_000)).toBe(125_000);
    expect(parseSrpCell("125000")).toBe(125_000);
    expect(parseSrpCell("1.250.000")).toBe(1_250_000);
    expect(parseSrpCell("Rp 1.250.000,50")).toBe(1_250_000.5);
    expect(parseSrpCell("99,5")).toBe(99.5);
    expect(parseSrpCell("")).toBeNull();
    expect(parseSrpCell("abc")).toBeNull();
    expect(parseSrpCell(-1)).toBeNull();
  });

  it("imports SKU and SRP, skips unknown SKUs, bad prices, and empty cells, and lets the last row win", () => {
    const known = new Set(["A-1", "A-2", "B-1"]);
    const result = parseSrpSheet([
      { SKU: "A-1", SRP: 100_000 },
      { sku: " A-2 ", srp: "150.000" },
      { SKU: "A-1", SRP: 110_000 },
      { SKU: "ZZZ", SRP: 5_000 },
      { SKU: "B-1", SRP: "murah" },
      { SKU: "B-1", SRP: "" },
      { SKU: "", SRP: 1 },
    ], known);
    expect(result.items).toEqual([{ sku: "A-2", srp: 150_000 }, { sku: "A-1", srp: 110_000 }]);
    expect(result.unknownSkus).toEqual(["ZZZ"]);
    expect(result.invalid).toEqual([{ row: 6, sku: "B-1", value: "murah" }]);
    expect(result.emptySrp).toBe(1);
  });

  it("exports SKU, name, brand, SRP, and channel prices, without HPP or margin", () => {
    const rows = priceListSheetRows(list, settings);
    const a1 = rows.find((row) => row.SKU === "A-1")!;
    expect(a1["Offline Tier 1"]).toBe(90_000);
    expect(a1.SRP).toBe(100_000);
    expect(Object.keys(a1).join(" ")).not.toMatch(/HPP|margin|laba/i);
    expect(rows.find((row) => row.SKU === "A-3")?.["Offline Distributor"]).toBe("");
    const book = XLSX.read(priceListWorkbookBuffer(list, settings), { type: "buffer" });
    expect(book.SheetNames).toEqual(["Price List", "Keterangan"]);
    const back = parseSrpSheet(XLSX.utils.sheet_to_json<Record<string, unknown>>(book.Sheets["Price List"], { defval: "" }), new Set(list.map((item) => item.sku)));
    expect(back.items).toHaveLength(3);
    expect(back.emptySrp).toBe(1);
  });
});
