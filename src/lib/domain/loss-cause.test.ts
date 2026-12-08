import { describe, expect, it } from "vitest";
import {
  breakEvenUnitPrice,
  classifyLossCause,
  LARGE_DISCOUNT_RATIO,
  lossAnalysisFacts,
  lossPercents,
  presentLossAnalysis,
  unitHppAmount,
  type LossInputs,
  type LossPopulationOrder,
} from "@/lib/domain/loss-cause";

function input(patch: Partial<LossInputs> = {}): LossInputs {
  return { gross: 100, revenue: 100, hpp: 0, fee: 0, hppMissing: false, ...patch };
}

describe("classifyLossCause", () => {
  it("lets a missing or zero unit cost win over a large discount and a high fee", () => {
    const heavy = input({ gross: 100, revenue: 40, hpp: 0, fee: 50, hppMissing: true });
    expect(classifyLossCause(heavy)).toBe("HPP belum lengkap");
    expect(lossPercents(heavy).discountPct).toBe(60);
  });

  it("calls a discount above 20% Diskon besar even when the fee is a larger rupiah amount", () => {
    const row = input({ gross: 100, revenue: 70, hpp: 40, fee: 40 });
    expect((100 - 70) / 100).toBeGreaterThan(LARGE_DISCOUNT_RATIO);
    expect(row.fee).toBeGreaterThan(100 - 70);
    expect(classifyLossCause(row)).toBe("Diskon besar");
    expect(lossPercents(row)).toEqual({ discountPct: 30, feePct: (40 / 70) * 100 });
  });

  it("calls the discount Diskon besar when it is the largest contributor even under 20%", () => {
    const row = input({ gross: 100, revenue: 85, hpp: 80, fee: 12 });
    expect(classifyLossCause(row)).toBe("Diskon besar");
    expect(lossPercents(row).discountPct).toBe(15);
  });

  it("calls a fee ratio above 20% Biaya platform tinggi", () => {
    expect(classifyLossCause(input({ gross: 100, revenue: 95, hpp: 50, fee: 50 }))).toBe("Biaya platform tinggi");
  });

  it("calls the fee Biaya platform tinggi when it is the largest contributor even under 20%", () => {
    const row = input({ gross: 100, revenue: 96, hpp: 80, fee: 18 });
    expect(18 / 96).toBeLessThan(0.2);
    expect(classifyLossCause(row)).toBe("Biaya platform tinggi");
  });

  it("treats a positive fee on zero revenue as a high fee", () => {
    expect(classifyLossCause(input({ gross: 0, revenue: 0, hpp: 0, fee: 5 }))).toBe("Biaya platform tinggi");
    expect(lossPercents(input({ gross: 0, revenue: 0, hpp: 0, fee: 5 }))).toEqual({ discountPct: null, feePct: null });
  });

  it("calls a gross price under HPP Harga jual di bawah HPP when discount and fees are smaller", () => {
    const row = input({ gross: 80, revenue: 78, hpp: 100, fee: 1 });
    expect(classifyLossCause(row)).toBe("Harga jual di bawah HPP");
  });

  it("calls revenue under HPP Harga jual di bawah HPP when discount and fees tie and neither ratio is high", () => {
    const row = input({ gross: 100, revenue: 98, hpp: 99, fee: 2 });
    expect(classifyLossCause(row)).toBe("Harga jual di bawah HPP");
  });

  it("breaks a tie between an equal discount and fee toward Diskon besar", () => {
    const row = input({ gross: 100, revenue: 90, hpp: 85, fee: 10 });
    expect(classifyLossCause(row)).toBe("Diskon besar");
  });
});

describe("breakEvenUnitPrice", () => {
  it("ceilings the net price that covers unit HPP and the channel fee ratio", () => {
    expect(breakEvenUnitPrice(10000, 0.1)).toBe(11112);
    expect(breakEvenUnitPrice(1000, 0.5)).toBe(2000);
    expect(breakEvenUnitPrice(1000, 0)).toBe(1000);
    expect(breakEvenUnitPrice(90, 0.1)).toBe(100);
  });

  it("returns null when HPP is missing or the fee would consume the whole price", () => {
    expect(breakEvenUnitPrice(null, 0.1)).toBeNull();
    expect(breakEvenUnitPrice(0, 0.1)).toBeNull();
    expect(breakEvenUnitPrice(1000, null)).toBeNull();
    expect(breakEvenUnitPrice(1000, 1)).toBeNull();
    expect(breakEvenUnitPrice(1000, -0.1)).toBeNull();
  });

  it("uses round(unit cost) without ×1.11 when Exclude PPN is on, and round(unit cost × 1.11) otherwise", () => {
    expect(unitHppAmount(10000, true)).toBe(10000);
    expect(unitHppAmount(10000, false)).toBe(Math.round(10000 * 1.11));
    const withPpn = breakEvenUnitPrice(unitHppAmount(10000, false), 0.1);
    const withoutPpn = breakEvenUnitPrice(unitHppAmount(10000, true), 0.1);
    expect(withoutPpn).toBe(11112);
    expect(withPpn).toBeGreaterThan(withoutPpn ?? 0);
  });
});

function order(patch: Partial<LossPopulationOrder> & Pick<LossPopulationOrder, "profit" | "skus">): LossPopulationOrder {
  return {
    store: "Toko A",
    channel: "Shopee",
    cancelled: false,
    gross: 100,
    revenue: 100,
    hpp: 0,
    fee: 0,
    hppMissing: false,
    ...patch,
  };
}

describe("loss analysis facts", () => {
  it("keeps cancelled orders in the denominator, prices the SKU from the worst channel's fee ratio, and shares the order loss", () => {
    const population: LossPopulationOrder[] = [
      order({
        profit: 80000,
        gross: 100000,
        revenue: 100000,
        hpp: 10000,
        fee: 10000,
        skus: [{ sku: "A", name: "Aman", qty: 1, hppKnown: 10000, qtyKnown: 1, hppMissing: false, profit: 80000 }],
      }),
      order({
        store: "Toko A",
        channel: "Shopee",
        profit: -10000,
        gross: 100000,
        revenue: 100000,
        hpp: 90000,
        fee: 20000,
        skus: [{ sku: "B", name: "Rugi Shopee", qty: 9, hppKnown: 90000, qtyKnown: 9, hppMissing: false, profit: -10000 }],
      }),
      order({
        store: "Toko B",
        channel: "TikTok",
        profit: -4000,
        gross: 50000,
        revenue: 50000,
        hpp: 30000,
        fee: 24000,
        skus: [{ sku: "B", name: "Rugi Shopee", qty: 3, hppKnown: 30000, qtyKnown: 3, hppMissing: false, profit: -4000 }],
      }),
      order({
        cancelled: true,
        profit: -99999,
        gross: 10,
        revenue: 10,
        hpp: 10,
        fee: 10,
        skus: [{ sku: "B", name: "Rugi Shopee", qty: 1, hppKnown: 10, qtyKnown: 1, hppMissing: false, profit: -99999 }],
      }),
    ];
    const facts = lossAnalysisFacts(population);
    expect(facts.allOrders).toBe(4);
    expect(facts.orders).toHaveLength(2);
    const analysis = presentLossAnalysis(facts);
    expect(analysis.orders).toBe(2);
    expect(analysis.loss).toBe(-14000);
    expect(analysis.allOrders).toBe(4);

    const shopee = analysis.byStoreChannel.find((row) => row.channel === "Shopee");
    expect(shopee).toMatchObject({ store: "Toko A", lossOrders: 1, allOrders: 3, loss: -10000 });
    expect(shopee?.lossPct).toBeCloseTo(1 / 3);
    expect(shopee?.share).toBeCloseTo(10000 / 14000);

    const sku = analysis.bySku.find((row) => row.sku === "B");
    expect(sku).toMatchObject({
      lossOrders: 2,
      allOrders: 3,
      loss: -14000,
      channel: "Shopee",
      hppMissing: false,
    });
    // Non-cancelled Shopee revenue 200000 and fees 30000 → 15%. Unit HPP uses the live Shopee and TikTok lines: 120000 / 12.
    expect(sku?.feeRatio).toBeCloseTo(30000 / 200000);
    expect(sku?.unitHpp).toBeCloseTo(120000 / 12);
    expect(sku?.breakEven).toBe(breakEvenUnitPrice(120000 / 12, 30000 / 200000));
    expect(analysis.causes.map((row) => row.cause)).toEqual(["Biaya platform tinggi"]);
    expect(analysis.causes.reduce((sum, row) => sum + row.orders, 0)).toBe(2);
    expect(analysis.byStoreChannel.reduce((sum, row) => sum + row.loss, 0)).toBe(analysis.loss);
  });
});
