import { describe, expect, it } from "vitest";
import { mapLastHpp, mapProductDetail } from "@/lib/products/detail";

describe("product detail", () => {
  it("maps the last HPP and the per-channel margin from product_detail", () => {
    expect(mapLastHpp({ unitCost: 1000, source: "accurate", periodMonth: "2026-11-01", fetchedAt: "2026-11-02T00:00:00Z" })).toMatchObject({
      unitCost: 1000,
      source: "accurate",
      inclusive: 1110,
    });
    expect(mapLastHpp(null)).toBeNull();

    const detail = mapProductDetail({
      found: true,
      sku: "NTM",
      name: "Vitamin",
      categoryName: "Sehat",
      brandName: "Bee",
      active: true,
      accurateFound: "true",
      from: "2026-11-01",
      to: "2026-11-30",
      lastHpp: { unitCost: "2000", source: "manual", periodMonth: "2026-11-01", fetchedAt: null },
      rates: [
        {
          grain: "channel",
          channel: "Shopee",
          storeName: "",
          feeRevenue: 200,
          feeQty: 4,
          fee: 20,
          feeOrders: 1,
          salesRevenue: 500,
          salesQty: 5,
          salesGross: 600,
          salesHpp: 200,
          salesFee: 20,
          salesOrders: 2,
          hppMissing: false,
        },
        {
          grain: "total",
          channel: "",
          storeName: "",
          feeRevenue: 200,
          feeQty: 4,
          fee: 20,
          feeOrders: 1,
          salesRevenue: 500,
          salesQty: 5,
          salesGross: 600,
          salesHpp: 200,
          salesFee: 20,
          salesOrders: 2,
          hppMissing: false,
        },
      ],
    });
    expect(detail?.lastHpp?.inclusive).toBe(2220);
    expect(detail?.lastHpp?.source).toBe("manual");
    expect(detail?.channels[0]?.feePct).toBe(10);
    expect(detail?.channels[0]?.feePerUnit).toBe(5);
    expect(detail?.channelMargins[0]?.profit).toBe(280);
    expect(detail?.channelMargins[0]?.marginPct).toBeCloseTo(56);
    expect(detail?.totalMargin?.orders).toBe(2);
    expect(detail?.feesAvailable).toBe(true);
    expect(mapProductDetail({ found: false })).toBeNull();
  });
});
