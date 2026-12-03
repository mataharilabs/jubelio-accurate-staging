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
  it("shows revenue as a reference and puts the percent only on seller profit", () => {
    const lines = sellerSimulationLines(simulate(split));
    expect(lines[0]?.label).toBe("Revenue");
    expect(lines[0]?.value).toBe("Rp162.000");
    expect(lines[0]?.amount).toBeUndefined();
    expect(lines[1]?.label).toBe("Nilai penjualan sebelum voucher");
    expect(lines[1]?.amount).toBe(180_000);
    const profit = lines.find((line) => line.label === "Profit diterima penjual");
    const perUnit = lines.find((line) => line.label === "Laba per unit");
    expect(profit?.value).toContain("% dari revenue");
    expect(profit?.amount).toBeUndefined();
    expect(perUnit?.value).toBe("Rp45.500");
    expect(perUnit?.value).not.toContain("%");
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
