import { describe, expect, it } from "vitest";
import type { CategoryFeeRow } from "@/lib/calculator/category-fees";
import { sellerSimulationLines, sellerWaterfallSum } from "@/lib/calculator/simulation-lines";
import { blankPriceList, simulatePriceList, type PriceListInput, type SalesChannel } from "@/lib/price-lists/model";

/**
 * Exclude PPN on the Perkiraan Profit card (AJ-34 follow-up). Selling price 100.000, HPP 40.000 incl. PPN.
 * Platform, packing, marketing and affiliate costs are not divided by 1,11.
 */
const channels: SalesChannel[] = [
  { id: "shopee", name: "Shopee", note: "", sortOrder: 10, hasPlatformFee: true, active: true },
  { id: "internal", name: "Internal", note: "", sortOrder: 20, hasPlatformFee: false, active: true },
];
const fees: CategoryFeeRow[] = [{ channel: "Shopee", channelId: "shopee", adminPct: 10, paymentPct: 0, servicePct: 0, fixedPerOrder: 0 }];

function entry(patch: Partial<PriceListInput> = {}): PriceListInput {
  return { ...blankPriceList("price_list", channels), categoryId: "cat", hpp: 40_000, srp: 100_000, ...patch };
}

function run(patch: Partial<PriceListInput>, name: string) {
  const result = simulatePriceList(entry(patch), channels, fees).find((row) => row.channel.name === name);
  if (!result?.simulation) throw new Error("no simulation for " + name);
  return result.simulation;
}

describe("Exclude PPN mengubah profit", () => {
  it("off: profit = harga jual − HPP inkl. PPN", () => {
    const sim = run({}, "Internal");
    expect(sim.excludePpn).toBe(false);
    expect(sim.totalProfit).toBe(60_000);
    expect(sim.ppnDeduction).toBe(0);
  });

  it("on: DPP penjualan (÷ 1,11) dan DPP HPP (÷ 1,11), profit turun ke 60.000 ÷ 1,11", () => {
    const sim = run({ excludePpn: true }, "Internal");
    expect(sim.excludePpn).toBe(true);
    expect(sim.revenueBasis).toBeCloseTo(100_000 / 1.11, 0);
    expect(sim.hpp).toBeCloseTo(40_000 / 1.11, 0);
    expect(sim.ppnDeduction).toBeCloseTo(100_000 - 100_000 / 1.11, 0);
    expect(sim.totalProfit).toBeCloseTo(60_000 / 1.11, 0);
    expect(sim.totalProfit).toBeLessThan(run({}, "Internal").totalProfit);
  });

  it("biaya platform tidak dibagi 1,11", () => {
    expect(run({}, "Shopee").totalProfit).toBe(50_000);
    expect(run({ excludePpn: true }, "Shopee").totalProfit).toBeCloseTo(60_000 / 1.11 - 10_000, 0);
  });

  it("HPP tanpa PPN dikali 1,11 dulu, lalu Exclude PPN mengembalikannya ke DPP semula", () => {
    const off = run({ hpp: 36_036, hppIncludesPpn: false }, "Internal");
    expect(off.hpp).toBeCloseTo(36_036 * 1.11, 0);
    const on = run({ hpp: 36_036, hppIncludesPpn: false, excludePpn: true }, "Internal");
    expect(on.hpp).toBeCloseTo(36_036, 0);
  });

  it("margin dihitung dari revenue tanpa PPN dan target margin ikut dibandingkan", () => {
    const sim = run({ excludePpn: true }, "Internal");
    expect(sim.marginPct).toBeCloseTo(60, 1);
    const result = simulatePriceList(entry({ excludePpn: true, targetMarginPct: 65 }), channels, fees).find((row) => row.channel.name === "Internal");
    expect(result?.belowTarget).toBe(true);
  });
});

describe("Simulasi Lengkap mengikuti checkbox yang sama", () => {
  it("off: tidak ada baris PPN, jumlah rincian = profit", () => {
    const sim = run({}, "Shopee");
    const lines = sellerSimulationLines(sim);
    expect(lines.some((line) => line.label.startsWith("PPN"))).toBe(false);
    expect(lines.some((line) => line.label === "HPP")).toBe(true);
    expect(sellerWaterfallSum(lines)).toBeCloseTo(sim.totalProfit, 0);
  });

  it("on: baris PPN + HPP tanpa PPN, jumlah rincian = profit di tabel Perkiraan Profit", () => {
    const results = simulatePriceList(entry({ excludePpn: true, packingPerOrder: 2_000, acos: { mode: "percent", value: 5 } }), channels, fees);
    for (const result of results) {
      const sim = result.simulation;
      if (!sim) throw new Error("expected simulation");
      const lines = sellerSimulationLines(sim);
      expect(lines.some((line) => line.label.startsWith("PPN"))).toBe(true);
      expect(lines.some((line) => line.label === "HPP (tanpa PPN)")).toBe(true);
      expect(sellerWaterfallSum(lines)).toBeCloseTo(sim.totalProfit, 0);
    }
  });
});
