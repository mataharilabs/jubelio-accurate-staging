import { describe, expect, it } from "vitest";
import { sellerSimulationLines, sellerWaterfallSum } from "@/lib/calculator/simulation-lines";
import { simulateCalculator, type CalculatorInput, type VoucherInput } from "@/lib/domain/profit-calculator";

function simulate(voucher: VoucherInput) {
  const input: CalculatorInput = {
    hpp: 40_000,
    sellingPrice: 100_000,
    marketing: { mode: "percent", value: 0 },
    discount: { mode: "percent", value: 10 },
    voucher,
    affiliatePct: 0,
    packingPerOrder: 0,
    channels: [{ channel: "Shopee", adminPct: 0, paymentPct: 0, servicePct: 0, fixedPerOrder: 0 }],
    quantity: 2,
    targetMarginPct: 10,
  };
  const row = simulateCalculator(input)[0];
  if (!row) throw new Error("missing row");
  return row;
}

const none: VoucherInput = { discount: { mode: "percent", value: 0 }, maxDiscount: null, minSpend: null, platformPct: 0, sellerPct: 100 };
const sellerOnly: VoucherInput = { discount: { mode: "percent", value: 10 }, maxDiscount: null, minSpend: null, platformPct: 0, sellerPct: 100 };
const split: VoucherInput = { discount: { mode: "percent", value: 10 }, maxDiscount: null, minSpend: null, platformPct: 50, sellerPct: 50 };

describe("sellerSimulationLines", () => {
  it("hides the Revenue and Subsidi platform rows and puts the percent only on seller profit", () => {
    const row = simulate(split);
    const lines = sellerSimulationLines(row);
    expect(lines.map((line) => line.label)).not.toContain("Revenue");
    expect(lines.some((line) => line.label.startsWith("Subsidi platform"))).toBe(false);
    // The numbers are still on the simulation, only the rows are gone.
    expect(row.nilaiPenjualan).toBe(162_000);
    expect(row.platformVoucher).toBe(9_000);
    expect(lines[0]?.label).toBe("Nilai penjualan sebelum voucher");
    expect(lines[0]?.amount).toBe(180_000);
    const profit = lines.find((line) => line.label === "Profit diterima penjual");
    const perUnit = lines.find((line) => line.label === "Laba per unit");
    expect(profit?.value).toContain("% dari revenue");
    expect(profit?.amount).toBeUndefined();
    expect(perUnit?.value).toBe("Rp45.500");
    expect(perUnit?.value).not.toContain("%");
  });

  it("adds a PPN line and HPP tanpa PPN under Exclude PPN, and the waterfall still equals profit", () => {
    const base: CalculatorInput = {
      hpp: 55_500,
      sellingPrice: 111_000,
      marketing: { mode: "percent", value: 0 },
      discount: { mode: "percent", value: 0 },
      voucher: split,
      affiliatePct: 0,
      packingPerOrder: 1_000,
      channels: [{ channel: "Shopee", adminPct: 10, paymentPct: 0, servicePct: 0, fixedPerOrder: 500 }],
      quantity: 2,
      targetMarginPct: 10,
      excludePpn: true,
    };
    const row = simulateCalculator(base)[0]!;
    const lines = sellerSimulationLines(row);
    const labels = lines.map((line) => line.label);
    expect(labels).toContain("PPN (÷ 1,11)");
    expect(labels).toContain("HPP (tanpa PPN)");
    expect(labels).not.toContain("HPP");
    expect(sellerWaterfallSum(lines)).toBeCloseTo(row.totalProfit, 2);
    const off = sellerSimulationLines(simulateCalculator({ ...base, excludePpn: false })[0]!);
    expect(off.map((line) => line.label)).not.toContain("PPN (÷ 1,11)");
  });

  it.each([
    ["tanpa voucher", none],
    ["voucher 100% penjual", sellerOnly],
    ["voucher 50/50", split],
  ] as const)("waterfall baris sisi penjual sama dengan profit (%s)", (_label, voucher) => {
    const row = simulate(voucher);
    const lines = sellerSimulationLines(row);
    expect(sellerWaterfallSum(lines)).toBe(row.totalProfit);
  });
});
