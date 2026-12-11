import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import type { CategoryFeeRow } from "@/lib/calculator/category-fees";
import { blankPriceList, type PriceListEntry, type SalesChannel } from "@/lib/price-lists/model";
import { buildPriceListPdf, pdfEntryModel, pdfMoney, priceListPdf } from "@/lib/price-lists/pdf";

const channels: SalesChannel[] = [
  { id: "shopee", name: "Shopee", note: "", sortOrder: 10, hasPlatformFee: true, active: true },
  { id: "pos", name: "POS", note: "", sortOrder: 20, hasPlatformFee: false, active: true },
  { id: "dist", name: "Distributor", note: "", sortOrder: 30, hasPlatformFee: false, active: true },
];
const fees: CategoryFeeRow[] = [{ channel: "Shopee", channelId: "shopee", adminPct: 10, paymentPct: 0, servicePct: 0, fixedPerOrder: 0 }];

function entry(patch: Partial<PriceListEntry> = {}): PriceListEntry {
  const base = blankPriceList("price_list", channels);
  return {
    ...base,
    id: "e1",
    name: "Sabun Cuci Tangan 500ml",
    componentType: "single",
    sku: "SB-500",
    categoryId: "cat",
    categoryName: "Sabun",
    hpp: 40_000,
    srp: 100_000,
    targetMarginPct: 20,
    quantity: 1,
    channels: [
      { channelId: "shopee", sold: true, discountPct: 0, moq: 1 },
      { channelId: "pos", sold: true, discountPct: 10, moq: 1 },
      { channelId: "dist", sold: true, discountPct: 30, moq: 12 },
    ],
    active: true,
    createdBy: "a@x.id",
    createdAt: null,
    updatedAt: null,
    updatedBy: "a@x.id",
    ...patch,
  };
}

describe("PDF Price List / Calculator", () => {
  it("rupiah with a minus sign for a loss", () => {
    expect(pdfMoney(1_250_000)).toBe("Rp 1.250.000");
    expect(pdfMoney(-5_000)).toBe("-Rp 5.000");
    expect(pdfMoney(null)).toBe("-");
  });

  it("model: product data, nilai jual, disc, MoQ and profit per channel; below MoQ is not calculated", () => {
    const model = pdfEntryModel(entry({ quantity: 5 }), channels, fees);
    expect(model.type).toBe("Price List");
    expect(model.facts).toContainEqual({ label: "SKU", value: "SB-500" });
    expect(model.facts).toContainEqual({ label: "Kategori", value: "Sabun" });
    expect(model.facts.find((fact) => fact.label === "HPP")?.value).toContain("include PPN");
    const shopee = model.rows.find((row) => row.channel === "Shopee");
    expect(shopee).toMatchObject({ disc: "-", price: "Rp 100.000", moq: "1", qty: "5", profitPerUnit: "Rp 50.000", totalProfit: "Rp 250.000" });
    const pos = model.rows.find((row) => row.channel === "POS");
    expect(pos).toMatchObject({ disc: "10%", price: "Rp 90.000", profitPerUnit: "Rp 50.000" });
    const dist = model.rows.find((row) => row.channel === "Distributor");
    expect(dist).toMatchObject({ disc: "30%", moq: "12", profitPerUnit: "-", note: "Tidak berlaku (di bawah MoQ)" });
  });

  it("Exclude PPN is stated and changes the profit in the PDF too", () => {
    const off = pdfEntryModel(entry(), channels, fees).rows.find((row) => row.channel === "POS");
    const on = pdfEntryModel(entry({ excludePpn: true }), channels, fees);
    expect(on.facts.find((fact) => fact.label === "Exclude PPN")?.value).toMatch(/^Ya/);
    expect(on.rows.find((row) => row.channel === "POS")?.profitPerUnit).not.toBe(off?.profitPerUnit);
  });

  it("channels not ticked Dijual are left out; Calculator has no SKU line", () => {
    const rows = entry().channels.map((row) => row.channelId === "pos" ? { ...row, sold: false } : row);
    const model = pdfEntryModel(entry({ channels: rows, type: "calculator", componentType: null, sku: "" }), channels, fees);
    expect(model.rows.map((row) => row.channel)).toEqual(["Shopee", "Distributor"]);
    expect(model.type).toBe("Calculator");
    expect(model.facts.some((fact) => fact.label === "SKU")).toBe(false);
  });

  it("no category: platform channels explain why they have no profit", () => {
    const model = pdfEntryModel(entry({ categoryId: null, categoryName: null }), channels, null);
    expect(model.rows.find((row) => row.channel === "Shopee")?.note).toBe("Tentukan kategori dulu");
    expect(model.rows.find((row) => row.channel === "POS")?.profitPerUnit).toBe("Rp 50.000");
  });

  it("renders a real PDF, several entries across pages", async () => {
    const many = Array.from({ length: 14 }, (_, index) => entry({ id: "e" + index, name: "Produk " + index + " – dengan nama ber‑karakter ✓" }));
    const bytes = await priceListPdf(many, channels, new Map([["cat", fees]]), new Date("2026-12-11T08:00:00Z"));
    expect(bytes.subarray(0, 5).toString()).toBe("%PDF-");
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBeGreaterThan(1);
    const one = await PDFDocument.load(await priceListPdf([entry()], channels, new Map([["cat", fees]])));
    expect(one.getPageCount()).toBe(1);
  });

  it("empty input still yields a valid PDF", async () => {
    const doc = await PDFDocument.load(await buildPriceListPdf([], { title: "Price List", generatedAt: "x" }));
    expect(doc.getPageCount()).toBe(1);
  });
});
