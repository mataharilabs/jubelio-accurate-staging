import { describe, expect, it } from "vitest";
import { parseQuantity, percentOverLimitWarnings } from "@/lib/calculator/percent-input";
import { defaultCalculatorInput, simulateCalculator } from "@/lib/domain/profit-calculator";

describe("AJ-28 calculator nilai penjualan", () => {
  it("reproduces the production screenshot: Diskon penjual 10000 in % mode makes Nilai penjualan Rp0", () => {
    const base = defaultCalculatorInput();
    const ch = (channel: string, fixed: number) => ({ channel, adminPct: 7, paymentPct: 5, servicePct: 10, fixedPerOrder: fixed });
    const input = {
      ...base,
      hpp: 100000,
      sellingPrice: 150000,
      marketing: { mode: "percent" as const, value: 7 },
      discount: { mode: "percent" as const, value: 10000 },
      affiliatePct: 7,
      packingPerOrder: 1500,
      targetMarginPct: 10,
      quantity: 1,
      channels: [ch("Shopee", 1250), ch("TikTok Shop", 1250), ch("Tokopedia", 1250), ch("Lazada", 0), ch("Blibli", 0)],
    };
    const rows = simulateCalculator(input);
    for (const row of rows.slice(0, 3)) {
      expect(row.nilaiPenjualan).toBe(0);
      expect(row.profitPerUnit).toBe(-102750);
      expect(row.totalProfit).toBe(-102750);
    }
    for (const row of rows.slice(3)) {
      expect(row.nilaiPenjualan).toBe(0);
      expect(row.profitPerUnit).toBe(-101500);
    }
    // Same numbers with the discount toggle on Rp: Nilai penjualan is computed normally.
    const nominal = simulateCalculator({ ...input, discount: { mode: "nominal", value: 10000 } })[0]!;
    expect(nominal.nilaiPenjualan).toBe(140000);
  });

  it("warns when a percent input exceeds 100, not when it is in Rp mode", () => {
    const warnings = percentOverLimitWarnings([
      { label: "Marketing", mode: "percent", value: "7" },
      { label: "Diskon penjual", mode: "percent", value: "10000", zerosSales: true },
    ]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("Diskon penjual 10.000% melebihi 100%");
    expect(warnings[0]).toContain("Gross Revenue Seller menjadi Rp0");
    expect(warnings[0]).toContain("pindahkan tombol % ke Rp");
    expect(percentOverLimitWarnings([{ label: "Diskon penjual", mode: "nominal", value: "10000", zerosSales: true }])).toEqual([]);
    expect(percentOverLimitWarnings([{ label: "Diskon penjual", mode: "percent", value: "100" }])).toEqual([]);
    expect(percentOverLimitWarnings([{ label: "Diskon penjual", mode: "percent", value: "" }])).toEqual([]);
  });

  it("treats an empty Jumlah unit as 1 and keeps an explicit 0", () => {
    expect(parseQuantity("")).toBe(1);
    expect(parseQuantity("   ")).toBe(1);
    expect(parseQuantity("abc")).toBe(1);
    expect(parseQuantity("0")).toBe(0);
    expect(parseQuantity("5")).toBe(5);
  });
});
