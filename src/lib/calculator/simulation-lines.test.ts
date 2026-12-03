import { describe, expect, it } from "vitest";
import { sellerSimulationLines } from "@/lib/calculator/simulation-lines";
import { simulateCalculator, type CalculatorInput } from "@/lib/domain/profit-calculator";

function row() {
  const input: CalculatorInput = {
    hpp: 40_000,
    sellingPrice: 100_000,
    marketing: { mode: "percent", value: 0 },
    discount: { mode: "percent", value: 10 },
    voucher: { discount: { mode: "percent", value: 10 }, maxDiscount: null, minSpend: null, platformPct: 50, sellerPct: 50 },
    affiliatePct: 0,
    packingPerOrder: 0,
    channels: [{ channel: "Shopee", adminPct: 0, paymentPct: 0, servicePct: 0, fixedPerOrder: 0 }],
    quantity: 2,
    targetMarginPct: 10,
  };
  const simulated = simulateCalculator(input)[0];
  if (!simulated) throw new Error("missing row");
  return simulated;
}

describe("sellerSimulationLines", () => {
  it("shows revenue before deductions and puts the percent only on seller profit", () => {
    const lines = sellerSimulationLines(row());
    expect(lines[0]?.label).toBe("Revenue");
    expect(lines[0]?.value).toBe("Rp162.000");
    expect(lines.map((line) => line.label).indexOf("HPP")).toBeGreaterThan(0);
    const profit = lines.find((line) => line.label === "Profit diterima penjual");
    const perUnit = lines.find((line) => line.label === "Laba per unit");
    expect(profit?.value).toContain("% dari revenue");
    expect(perUnit?.value).toBe("Rp45.500");
    expect(perUnit?.value).not.toContain("%");
  });
});
