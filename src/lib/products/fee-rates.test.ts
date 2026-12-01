import { describe, expect, it } from "vitest";
import {
  averagePlatformFee,
  estimatedMargin,
  feePerUnit,
  feePercent,
  mapFeeRateRow,
  splitFeeRates,
  type ProductFeeAggregate,
} from "@/lib/products/fee-rates";

function aggregate(patch: Partial<ProductFeeAggregate> = {}): ProductFeeAggregate {
  return {
    grain: "channel",
    channel: "Shopee",
    storeName: "",
    revenue: 200,
    qty: 4,
    fee: 20,
    orders: 2,
    salesRevenue: 1000,
    salesQty: 10,
    salesGross: 1100,
    salesHpp: 400,
    salesFee: 50,
    salesOrders: 5,
    hppMissing: false,
    ...patch,
  };
}

describe("product fee rates", () => {
  it("turns imported fee totals into a percent of revenue and a per-unit amount", () => {
    const rate = averagePlatformFee(aggregate());
    expect(rate.feePct).toBe(10);
    expect(rate.feePerUnit).toBe(5);
    expect(feePercent(20, 0)).toBeNull();
    expect(feePerUnit(20, 0)).toBeNull();
    expect(averagePlatformFee(aggregate({ revenue: 0, qty: 0, fee: 0 })).feePct).toBeNull();
  });

  it("estimates profit as revenue − HPP − platform fee, and leaves margin blank when revenue is 0", () => {
    const margin = estimatedMargin(aggregate());
    expect(margin.profit).toBe(550);
    expect(margin.marginPct).toBeCloseTo(55);
    expect(margin.revenue).toBe(1000);
    expect(margin.hpp).toBe(400);
    expect(margin.fee).toBe(50);

    const loss = estimatedMargin(aggregate({ salesRevenue: 100, salesHpp: 80, salesFee: 40 }));
    expect(loss.profit).toBe(-20);
    expect(loss.marginPct).toBeCloseTo(-20);

    const empty = estimatedMargin(aggregate({ salesRevenue: 0, salesHpp: 10, salesFee: 0 }));
    expect(empty.profit).toBe(-10);
    expect(empty.marginPct).toBeNull();
  });

  it("reads a SQL row and splits channel, toko, and total", () => {
    const mapped = mapFeeRateRow({
      grain: "store",
      channel: "TikTok",
      store_name: "Toko A",
      fee_revenue: "80",
      fee_qty: "2",
      fee: "8",
      fee_orders: 1,
      sales_revenue: 80,
      sales_qty: 2,
      sales_gross: 90,
      sales_hpp: 30,
      sales_fee: 8,
      sales_orders: 1,
      hpp_missing: true,
    });
    expect(mapped?.storeName).toBe("Toko A");
    expect(mapped?.revenue).toBe(80);
    expect(mapped?.hppMissing).toBe(true);
    expect(averagePlatformFee(mapped!).feePct).toBe(10);

    const split = splitFeeRates([
      aggregate({ grain: "total", channel: "", salesRevenue: 100, salesHpp: 40, salesFee: 10 }),
      aggregate({ grain: "channel", channel: "Blibli" }),
      aggregate({ grain: "channel", channel: "Shopee" }),
      aggregate({ grain: "store", channel: "Shopee", storeName: "Utama" }),
    ]);
    expect(split.channels.map((row) => row.channel)).toEqual(["Blibli", "Shopee"]);
    expect(split.stores).toHaveLength(1);
    expect(split.storeMargins[0]?.storeName).toBe("Utama");
    expect(split.totalMargin?.profit).toBe(50);
    expect(mapFeeRateRow({ grain: "other" })).toBeNull();
  });
});
