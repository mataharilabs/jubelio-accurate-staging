import { describe, expect, it } from "vitest";
import {
  categoryMarginInput,
  categoryMarginRow,
  categoryMarginRows,
  categoryMarginStatus,
  filterCategoryMarginRows,
  parseCategoryPrices,
  summarizeCategories,
  type CategoryMarginProduct,
} from "@/lib/calculator/category-margin";
import { normalizeChannelFees } from "@/lib/calculator/channel-fees";
import { defaultCalculatorInput, simulateCalculator } from "@/lib/domain/profit-calculator";

const fees = normalizeChannelFees([
  { channel: "Shopee", adminPct: 7, paymentPct: 5, servicePct: 10, fixedPerOrder: 1250 },
  { channel: "POS", paymentPct: 2 },
  { channel: "Website", paymentPct: 3, fixedPerOrder: 500 },
]);
const options = { excludePpn: false, targetMarginPct: 10 };

function product(patch: Partial<CategoryMarginProduct> = {}): CategoryMarginProduct {
  return { sku: "SKU-1", name: "Produk satu", categoryId: "c1", categoryName: "Vitamin", hpp: 60_000, price: 100_000, priceMonth: "2026-11-01", ...patch };
}

describe("Kategori profit margin", () => {
  it("uses only HPP and harga jual: no marketing, discount, voucher, affiliate, or packing, one unit", () => {
    const input = categoryMarginInput(product(), fees, options);
    expect(input.hpp).toBe(60_000);
    expect(input.sellingPrice).toBe(100_000);
    expect(input.quantity).toBe(1);
    expect(input.marketing.value).toBe(0);
    expect(input.discount.value).toBe(0);
    expect(input.voucher.discount.value).toBe(0);
    expect(input.affiliatePct).toBe(0);
    expect(input.packingPerOrder).toBe(0);
  });

  it("matches the Calculator formula for every channel, including POS and Website", () => {
    const row = categoryMarginRow(product(), fees, options);
    expect(row.status).toBe("ok");
    expect(row.cells.map((cell) => cell.channel)).toEqual(fees.map((fee) => fee.channel));
    const calculator = simulateCalculator({ ...defaultCalculatorInput(), hpp: 60_000, sellingPrice: 100_000, channels: fees });
    for (const cell of row.cells) {
      const same = calculator.find((item) => item.channel === cell.channel)!;
      expect(cell.profit).toBe(same.profitPerUnit);
      expect(cell.marginPct).toBe(same.marginPct);
    }
    const byChannel = Object.fromEntries(row.cells.map((cell) => [cell.channel, cell]));
    // Shopee: 100.000 − 60.000 − 22% × 100.000 − 1.250
    expect(byChannel.Shopee?.profit).toBe(16_750);
    expect(byChannel.POS?.profit).toBe(38_000);
    expect(byChannel.POS?.marginPct).toBe(38);
    expect(byChannel.Website?.profit).toBe(36_500);
    expect(byChannel.Lazada?.profit).toBe(40_000);
  });

  it("applies Exclude PPN to harga jual and HPP, not to the fees", () => {
    const row = categoryMarginRow(product({ hpp: 55_500, price: 111_000 }), fees, { ...options, excludePpn: true });
    const pos = row.cells.find((cell) => cell.channel === "POS")!;
    // paid 111.000, fee 2% of that = 2.220; revenue 100.000; HPP 50.000
    expect(pos.profit).toBe(100_000 - 50_000 - 2_220);
    expect(pos.marginPct).toBe(47.78);
  });

  it("flags products that cannot be simulated instead of showing a fake margin", () => {
    expect(categoryMarginStatus(product())).toBe("ok");
    expect(categoryMarginStatus(product({ hpp: null }))).toBe("noHpp");
    expect(categoryMarginStatus(product({ hpp: 0 }))).toBe("noHpp");
    expect(categoryMarginStatus(product({ price: null }))).toBe("noPrice");
    expect(categoryMarginStatus(product({ hpp: null, price: null }))).toBe("noBoth");
    const row = categoryMarginRow(product({ price: null }), fees, options);
    expect(row.cells).toEqual([]);
    expect(row.status).toBe("noPrice");
  });

  it("sorts by category then SKU, filters by category and search, and averages per category", () => {
    const rows = categoryMarginRows([
      product({ sku: "B-2", name: "Teh hijau", categoryId: "c2", categoryName: "Minuman" }),
      product({ sku: "A-2", name: "Vit C", price: 120_000 }),
      product({ sku: "A-1", name: "Vit D", price: null }),
    ], fees, options);
    expect(rows.map((row) => row.sku)).toEqual(["B-2", "A-1", "A-2"]);
    expect(rows.map((row) => row.categoryName)).toEqual(["Minuman", "Vitamin", "Vitamin"]);
    expect(filterCategoryMarginRows(rows, { categoryId: "c1", q: "" }).map((row) => row.sku)).toEqual(["A-1", "A-2"]);
    expect(filterCategoryMarginRows(rows, { categoryId: "", q: "teh" }).map((row) => row.sku)).toEqual(["B-2"]);
    expect(filterCategoryMarginRows(rows, { categoryId: "", q: "" })).toHaveLength(3);
    const summary = summarizeCategories(rows, fees.map((fee) => fee.channel));
    expect(summary.map((item) => item.categoryName)).toEqual(["Minuman", "Vitamin"]);
    const vitamin = summary.find((item) => item.categoryId === "c1")!;
    expect(vitamin.products).toBe(2);
    expect(vitamin.simulated).toBe(1);
    expect(vitamin.averageMargin.POS).toBe(rows.find((row) => row.sku === "A-2")!.cells.find((cell) => cell.channel === "POS")!.marginPct);
  });

  it("reads the price function result and skips bad rows", () => {
    const prices = parseCategoryPrices([
      { sku: "A", price: "96542.5", month: "2026-10-01" },
      { sku: "B", price: 0 },
      { sku: "", price: 5 },
      { sku: "C", price: 1200, month: null },
      "x",
    ]);
    expect([...prices.keys()]).toEqual(["A", "C"]);
    expect(prices.get("A")).toEqual({ price: 96_542.5, month: "2026-10-01" });
    expect(parseCategoryPrices(null).size).toBe(0);
  });

  it("is fast enough for a few hundred products on seven channels", () => {
    const many = Array.from({ length: 400 }, (_, index) => product({ sku: "S" + index, hpp: 20_000 + index * 10, price: 50_000 + index * 25 }));
    const start = performance.now();
    const rows = categoryMarginRows(many, normalizeChannelFees(fees), options);
    const elapsed = performance.now() - start;
    expect(rows).toHaveLength(400);
    expect(elapsed).toBeLessThan(3_000);
  });
});
