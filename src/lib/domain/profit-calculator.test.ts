import { describe, expect, it } from "vitest";
import {
  applyHistoryPrefill,
  breakEvenPrice,
  calculatorInputFromUnknown,
  defaultCalculatorInput,
  formatDeduction,
  marketingPercentOfSellingPrice,
  parseCalculatorHistory,
  pickCoveredFeeMonths,
  pickHighestHistoryFields,
  simulateCalculator,
  voucherShares,
  type CalculatorInput,
  type ChannelFeeInput,
} from "@/lib/domain/profit-calculator";

function input(patch: Partial<CalculatorInput> = {}, channel: Partial<ChannelFeeInput> = {}): CalculatorInput {
  const base = defaultCalculatorInput();
  return {
    ...base,
    ...patch,
    marketing: patch.marketing ?? base.marketing,
    discount: patch.discount ?? base.discount,
    voucher: patch.voucher ?? base.voucher,
    channels: [{
      channel: "Shopee",
      adminPct: 0,
      paymentPct: 0,
      servicePct: 0,
      fixedPerOrder: 0,
      ...channel,
    }],
  };
}

function one(patch: Partial<CalculatorInput> = {}, channel: Partial<ChannelFeeInput> = {}) {
  const row = simulateCalculator(input(patch, channel))[0];
  if (!row) throw new Error("missing channel");
  return row;
}

describe("simulateCalculator", () => {
  it("keeps the full price when nothing is deducted", () => {
    const row = one({ sellingPrice: 100_000, hpp: 40_000, quantity: 3 });
    expect(row.netPrice).toBe(100_000);
    expect(row.revenuePerUnit).toBe(100_000);
    expect(row.purchaseValue).toBe(300_000);
    expect(row.buyerPays).toBe(300_000);
    expect(row.nilaiPenjualan).toBe(300_000);
    expect(row.profitPerUnit).toBe(60_000);
    expect(row.marginPct).toBe(60);
    expect(row.totalProfit).toBe(180_000);
    expect(row.verdict).toBe("Layak");
    expect(row.feasible).toBe(true);
  });

  it("splits a co-funded voucher and charges only the seller share", () => {
    const row = one({
      sellingPrice: 100_000,
      hpp: 40_000,
      discount: { mode: "percent", value: 10 },
      marketing: { mode: "percent", value: 4 },
      affiliatePct: 3,
      voucher: {
        discount: { mode: "percent", value: 20 },
        maxDiscount: null,
        minSpend: null,
        platformPct: 50,
        sellerPct: 50,
      },
    }, { adminPct: 5, paymentPct: 2, servicePct: 1, fixedPerOrder: 1_000 });
    expect(row.sellerDiscount).toBe(10_000);
    expect(row.priceAfterDiscount).toBe(90_000);
    expect(row.voucherApplies).toBe(true);
    expect(row.voucherDiscount).toBe(18_000);
    expect(row.sellerVoucher).toBe(9_000);
    expect(row.platformVoucher).toBe(9_000);
    expect(row.buyerPays).toBe(72_000);
    expect(row.nilaiPenjualan).toBe(72_000);
    expect(row.grossRevenueSeller).toBe(81_000);
    expect(row.netPrice).toBe(81_000);
    expect(row.adminFee).toBe(4_050);
    expect(row.paymentFee).toBe(1_620);
    expect(row.serviceFee).toBe(810);
    expect(row.fixedFee).toBe(1_000);
    expect(row.platformFee).toBe(7_480);
    expect(row.affiliateFee).toBe(2_430);
    expect(row.marketing).toBe(3_240);
    expect(row.packingFee).toBe(0);
    expect(row.profitPerUnit).toBe(27_850);
    expect(row.marginPct).toBe(34.38);
    expect(row.purchaseValue - row.hppTotal - row.sellerVoucher - row.platformFee - row.packingFee - row.affiliateFee - row.marketing).toBe(row.totalProfit);
  });

  it("ignores a voucher below the minimum spend and caps the buyer discount", () => {
    const below = one({
      sellingPrice: 100_000,
      discount: { mode: "percent", value: 10 },
      voucher: { discount: { mode: "percent", value: 20 }, maxDiscount: null, minSpend: 200_000, platformPct: 0, sellerPct: 100 },
    });
    expect(below.voucherApplies).toBe(false);
    expect(below.voucherDiscount).toBe(0);
    expect(below.netPrice).toBe(90_000);
    expect(below.buyerPays).toBe(90_000);

    const capped = one({
      sellingPrice: 100_000,
      discount: { mode: "percent", value: 10 },
      voucher: { discount: { mode: "percent", value: 20 }, maxDiscount: 5_000, minSpend: null, platformPct: 50, sellerPct: 50 },
    });
    expect(capped.voucherApplies).toBe(true);
    expect(capped.voucherDiscount).toBe(5_000);
    expect(capped.sellerVoucher).toBe(2_500);
    expect(capped.nilaiPenjualan).toBe(85_000);
    expect(capped.grossRevenueSeller).toBe(87_500);
    expect(capped.netPrice).toBe(87_500);
  });

  it("caps a nominal discount at the selling price and treats a nominal marketing budget as per unit", () => {
    const row = one({
      sellingPrice: 10_000,
      hpp: 1_000,
      discount: { mode: "nominal", value: 25_000 },
      marketing: { mode: "nominal", value: 500 },
    });
    expect(row.sellerDiscount).toBe(10_000);
    expect(row.netPrice).toBe(0);
    expect(row.marketing).toBe(500);
    expect(row.profitPerUnit).toBe(-1_500);
    expect(row.verdict).toBe("Tidak layak");
  });

  it("scales seller and platform shares when they add up to more than 100%", () => {
    expect(voucherShares({ discount: { mode: "percent", value: 0 }, maxDiscount: null, minSpend: null, sellerPct: 150, platformPct: 50 })).toEqual({ seller: 0.75, platform: 0.25 });
    expect(voucherShares({ discount: { mode: "percent", value: 0 }, maxDiscount: null, minSpend: null, sellerPct: 30, platformPct: 30 })).toEqual({ seller: 0.5, platform: 0.5 });
    expect(voucherShares({ discount: { mode: "percent", value: 0 }, maxDiscount: null, minSpend: null, sellerPct: 0, platformPct: 0 })).toEqual({ seller: 0, platform: 0 });
    const row = one({
      sellingPrice: 10_000,
      voucher: { discount: { mode: "nominal", value: 4_000 }, maxDiscount: null, minSpend: null, sellerPct: 150, platformPct: 50 },
    });
    expect(row.sellerVoucher).toBe(3_000);
    expect(row.platformVoucher).toBe(1_000);
    expect(row.buyerPays).toBe(6_000);
    expect(row.grossRevenueSeller).toBe(7_000);
    expect(row.netPrice).toBe(7_000);
    expect(row.totalProfit).toBe(7_000);
  });

  it("marks the target margin exactly as layak and a lower margin as tidak layak", () => {
    const exact = one({ sellingPrice: 100_000, hpp: 80_000, targetMarginPct: 10 }, { adminPct: 10 });
    expect(exact.profitPerUnit).toBe(10_000);
    expect(exact.marginPct).toBe(10);
    expect(exact.verdict).toBe("Layak");
    const under = one({ sellingPrice: 100_000, hpp: 80_100, targetMarginPct: 10 }, { adminPct: 10 });
    expect(under.profitPerUnit).toBe(9_900);
    expect(under.marginPct).toBe(9.9);
    expect(under.feasible).toBe(false);
    expect(under.verdict).toBe("Tidak layak");
  });

  it("keeps channels independent and ignores a blank channel name", () => {
    const rows = simulateCalculator({
      ...input({ sellingPrice: 100_000, hpp: 50_000 }),
      channels: [
        { channel: "Shopee", adminPct: 10, paymentPct: 0, servicePct: 0, fixedPerOrder: 0 },
        { channel: " ", adminPct: 90, paymentPct: 0, servicePct: 0, fixedPerOrder: 0 },
        { channel: "Lazada", adminPct: 20, paymentPct: 0, servicePct: 0, fixedPerOrder: 500 },
      ],
    });
    expect(rows.map((row) => row.channel)).toEqual(["Shopee", "Lazada"]);
    expect(rows[0].profitPerUnit).toBe(40_000);
    expect(rows[1].profitPerUnit).toBe(29_500);
  });

  it("clamps negative money inputs to zero", () => {
    const row = one({ sellingPrice: -5, hpp: -10, quantity: -3, affiliatePct: -4 });
    expect(row.sellingPrice).toBe(0);
    expect(row.hpp).toBe(0);
    expect(row.quantity).toBe(0);
    expect(row.totalProfit).toBe(0);
    expect(row.profitPerUnit).toBe(0);
  });
});

describe("breakEvenPrice", () => {
  it("solves a percent platform fee", () => {
    const row = one({ hpp: 50_000, sellingPrice: 1 }, { adminPct: 10 });
    expect(row.breakEvenPrice).toBe(55_555.56);
    expect(one({ hpp: 50_000, sellingPrice: 55_555.56 }, { adminPct: 10 }).profitPerUnit).toBe(0);
    expect(one({ hpp: 50_000, sellingPrice: 55_555.55 }, { adminPct: 10 }).profitPerUnit).toBeLessThan(0);
  });

  it("adds a nominal discount and a percent marketing budget back into the price", () => {
    expect(one({ hpp: 50_000, discount: { mode: "nominal", value: 10_000 } }).breakEvenPrice).toBe(60_000);
    expect(one({ hpp: 50_000, marketing: { mode: "percent", value: 10 } }).breakEvenPrice).toBe(55_555.56);
  });

  it("returns the lowest profitable price when a minimum spend opens a later gap", () => {
    const gap = one({
      hpp: 50_000,
      voucher: { discount: { mode: "nominal", value: 90_000 }, maxDiscount: null, minSpend: 100_000, platformPct: 0, sellerPct: 100 },
    });
    expect(gap.breakEvenPrice).toBe(50_000);
    expect(one({
      hpp: 50_000,
      sellingPrice: 100_000,
      voucher: { discount: { mode: "nominal", value: 90_000 }, maxDiscount: null, minSpend: 100_000, platformPct: 0, sellerPct: 100 },
    }).profitPerUnit).toBeLessThan(0);

    const onlyHigh = one({
      hpp: 80_000,
      voucher: { discount: { mode: "nominal", value: 10_000 }, maxDiscount: null, minSpend: 50_000, platformPct: 0, sellerPct: 100 },
    });
    expect(onlyHigh.breakEvenPrice).toBe(90_000);
  });

  it("returns null when a full discount cannot cover HPP", () => {
    const row = one({ hpp: 1_000, discount: { mode: "percent", value: 100 }, sellingPrice: 50_000 });
    expect(row.breakEvenPrice).toBeNull();
    expect(row.netPrice).toBe(0);
    expect(row.verdict).toBe("Tidak layak");
  });

  it("is zero when every cost is zero", () => {
    expect(breakEvenPrice(input(), input().channels[0])).toBe(0);
  });

  it("crosses zero on the first cent after a minimum-spend cut", () => {
    const voucher = { discount: { mode: "percent" as const, value: 100 }, maxDiscount: null, minSpend: 100, platformPct: 100, sellerPct: 0 };
    const fees = { adminPct: 20 };
    const row = one({ quantity: 3, packingPerOrder: 90, hpp: 0, voucher }, fees);
    expect(row.breakEvenPrice).toBe(37.5);
    expect(one({ sellingPrice: 37.49, quantity: 3, packingPerOrder: 90, hpp: 0, voucher }, fees).totalProfit).toBeLessThan(0);
    expect(one({ sellingPrice: 37.5, quantity: 3, packingPerOrder: 90, hpp: 0, voucher }, fees).totalProfit).toBeGreaterThanOrEqual(0);
  });

  it("treats a zero voucher cap as inactive when finding break-even", () => {
    const voucher = { discount: { mode: "percent" as const, value: 100 }, maxDiscount: 0, minSpend: null, platformPct: 0, sellerPct: 100 };
    const row = one({ quantity: 2, packingPerOrder: 100, hpp: 0, voucher });
    expect(row.voucherApplies).toBe(false);
    expect(row.voucherDiscount).toBe(0);
    expect(row.breakEvenPrice).toBe(50);
  });

  it("charges a fixed fee once per order when quantity is more than one", () => {
    const row = one({ sellingPrice: 10_000, quantity: 10 }, { fixedPerOrder: 1_000 });
    expect(row.fixedFee).toBe(1_000);
    expect(row.profitPerUnit).toBe(9_900);
    expect(row.totalProfit).toBe(99_000);
    expect(row.breakEvenPrice).toBe(100);
    expect(one({ sellingPrice: 10_000, quantity: 1 }, { fixedPerOrder: 1_000 }).fixedFee).toBe(1_000);
  });
});

describe("history prefill", () => {
  it("parses numeric strings and drops junk channel rows", () => {
    const history = parseCalculatorHistory({
      sku: "SKU-1",
      name: "Sabun",
      hpp: "11100",
      dpp: 10000,
      hppPeriod: "2026-11-01",
      hppCarried: false,
      avgSellingPrice: "25000.5",
      avgDiscountPct: 5,
      avgMarketingPct: null,
      affiliatePct: "1.5",
      windowFrom: "2026-11-01",
      windowTo: "2026-11-30",
      windowFallback: false,
      qty: 10,
      orders: 4,
      channels: [{ channel: "shopee", adminPct: "6.5", paymentPct: 1, servicePct: 0, fixedPerOrder: 1250, orders: 4, revenue: 100000 }, { channel: "  " }, "nope"],
    });
    expect(history.hpp).toBe(11100);
    expect(history.avgSellingPrice).toBe(25000.5);
    expect(history.channels).toHaveLength(1);
    expect(history.channels[0].adminPct).toBe(6.5);
    expect(history.note).toContain("November 2026");
    expect(history.note).toContain("4 pesanan");
    expect(history.note).toContain("Rata-rata penjualan");
    const highest = parseCalculatorHistory({
      sku: "SKU-1",
      windowFrom: "2026-09-01",
      windowTo: "2026-11-30",
      qty: 30,
      orders: 6,
      historyRule: "highest-per-field-3m",
      salesMonths: [
        { month: "2026-09-01", qty: 10, orders: 2, net: 95_000, gross: 100_000, priceBase: 100_000, marketingSpend: 4_000 },
        { month: "2026-10-01", qty: 10, orders: 2, net: 140_000, gross: 150_000, priceBase: 150_000, marketingSpend: 1_500 },
        { month: "2026-11-01", qty: 10, orders: 2, net: 110_400, gross: 120_000, priceBase: 120_000, marketingSpend: 2_400 },
      ],
    });
    expect(highest.avgSellingPrice).toBe(15_000);
    expect(highest.priceMonth).toBe("2026-10-01");
    expect(highest.avgDiscountPct).toBe(8);
    expect(highest.discountMonth).toBe("2026-11-01");
    expect(highest.avgMarketingPct).toBe(4);
    expect(highest.marketingMonth).toBe("2026-09-01");
    expect(highest.note).toBe("Nilai tertinggi per isian dalam 3 bulan terakhir. Harga: Okt. Diskon: Nov. Marketing: Sep.");
  });

  it("fills price inputs from history and leaves the voucher and target alone", () => {
    const current: CalculatorInput = {
      ...defaultCalculatorInput(),
      voucher: { discount: { mode: "nominal", value: 2_000 }, maxDiscount: 2_000, minSpend: 50_000, platformPct: 40, sellerPct: 60 },
      targetMarginPct: 15,
      quantity: 8,
    };
    const history = parseCalculatorHistory({
      hpp: 12_000,
      avgSellingPrice: 30_000,
      avgDiscountPct: 8,
      avgMarketingPct: 3.5,
      affiliatePct: 2,
      windowFrom: "2026-10-01",
      qty: 1,
      orders: 1,
      channels: [
        { channel: "Shopee", adminPct: 4, paymentPct: 1, servicePct: 0.5, fixedPerOrder: 800 },
        { channel: "WhatsApp", adminPct: 0, paymentPct: 0, servicePct: 0, fixedPerOrder: 0 },
      ],
    });
    const next = applyHistoryPrefill(current, history, "all");
    expect(next.hpp).toBe(12_000);
    expect(next.sellingPrice).toBe(30_000);
    expect(next.discount).toEqual({ mode: "percent", value: 8 });
    expect(next.marketing).toEqual({ mode: "percent", value: 3.5 });
    expect(next.affiliatePct).toBe(2);
    expect(next.voucher).toEqual(current.voucher);
    expect(next.targetMarginPct).toBe(15);
    expect(next.quantity).toBe(8);
    expect(next.channels.find((row) => row.channel === "Shopee")?.adminPct).toBe(4);
    expect(next.channels.find((row) => row.channel === "TikTok Shop")?.adminPct).toBe(0);
    expect(next.channels.some((row) => row.channel === "WhatsApp")).toBe(true);
  });

  it("refills only the fee table when the scope is fees", () => {
    const current = { ...defaultCalculatorInput(), hpp: 9_000, sellingPrice: 20_000, affiliatePct: 7 };
    const history = parseCalculatorHistory({
      hpp: 1,
      avgSellingPrice: 2,
      avgDiscountPct: 3,
      avgMarketingPct: 4,
      affiliatePct: 5,
      channels: [{ channel: "lazada", adminPct: 9, paymentPct: 0, servicePct: 0, fixedPerOrder: 100 }],
    });
    const next = applyHistoryPrefill(current, history, "fees");
    expect(next.hpp).toBe(9_000);
    expect(next.sellingPrice).toBe(20_000);
    expect(next.affiliatePct).toBe(7);
    expect(next.channels.find((row) => row.channel === "Lazada")?.adminPct).toBe(9);
    expect(next.channels.find((row) => row.channel === "Lazada")?.fixedPerOrder).toBe(100);
  });

  it("restores a saved scenario and rejects a non-object", () => {
    expect(calculatorInputFromUnknown(null)).toBeNull();
    const restored = calculatorInputFromUnknown({
      hpp: "15000",
      sellingPrice: 40000,
      marketing: { mode: "nominal", value: 1000 },
      channels: [{ channel: "Blibli", adminPct: 3, paymentPct: 1, servicePct: 0, fixedPerOrder: 0 }],
      quantity: 2,
    });
    expect(restored?.hpp).toBe(15000);
    expect(restored?.marketing).toEqual({ mode: "nominal", value: 1000 });
    expect(restored?.channels).toHaveLength(1);
    expect(restored?.targetMarginPct).toBe(10);
    expect(restored?.voucher.sellerPct).toBe(100);
  });

  it("falls back to an earlier month when the sales month has orders but no settlement", () => {
    const picked = pickCoveredFeeMonths({
      salesMonth: "2026-11-01",
      rows: [
        { channel: "Shopee", month: "2026-11-01", orders: 2023, ordersWithFees: 0, revenue: 50_000_000, adminRp: 0, paymentRp: 0, serviceRp: 0, fixedRp: 0, affiliateRp: 0 },
        { channel: "Shopee", month: "2026-10-01", orders: 1800, ordersWithFees: 1700, revenue: 40_000_000, adminRp: 2_400_000, paymentRp: 400_000, serviceRp: 0, fixedRp: 1_800_000, affiliateRp: 200_000 },
        { channel: "TikTok Shop", month: "2026-11-01", orders: 40, ordersWithFees: 0, revenue: 1_000_000, adminRp: 0, paymentRp: 0, serviceRp: 0, fixedRp: 0, affiliateRp: 0 },
      ],
    });
    const shopee = picked.channels.find((row) => row.channel === "Shopee");
    expect(shopee?.covered).toBe(true);
    expect(shopee?.month?.startsWith("2026-10")).toBe(true);
    expect(shopee?.adminPct).toBe(6);
    expect(shopee?.fixedPerOrder).toBe(1000);
    expect(picked.warnings.some((warning) => warning.includes("Fee Shopee diambil dari Oktober 2026") && warning.includes("settlement November 2026 belum diimpor"))).toBe(true);
    const tiktok = picked.channels.find((row) => row.channel === "TikTok Shop");
    expect(tiktok?.covered).toBe(false);
    expect(picked.affiliatePct).toBe(0.5);

    const current = { ...defaultCalculatorInput(), channels: defaultCalculatorInput().channels.map((row) => row.channel === "Shopee" ? { ...row, adminPct: 8 } : row.channel === "TikTok Shop" ? { ...row, adminPct: 4 } : row) };
    const history = parseCalculatorHistory({
      windowFrom: "2026-11-01",
      marketingSpend: 1_000,
      marketingPriceBase: 10_000,
      avgMarketingPct: 12.5,
      feeMonths: [
        { channel: "Shopee", month: "2026-11-01", orders: 2023, ordersWithFees: 0, revenue: 50_000_000, adminRp: 0, paymentRp: 0, serviceRp: 0, fixedRp: 0, affiliateRp: 0 },
        { channel: "Shopee", month: "2026-10-01", orders: 1800, ordersWithFees: 1700, revenue: 40_000_000, adminRp: 2_400_000, paymentRp: 400_000, serviceRp: 0, fixedRp: 1_800_000, affiliateRp: 200_000 },
        { channel: "TikTok Shop", month: "2026-11-01", orders: 40, ordersWithFees: 0, revenue: 1_000_000, adminRp: 0, paymentRp: 0, serviceRp: 0, fixedRp: 0, affiliateRp: 0 },
      ],
    });
    const next = applyHistoryPrefill(current, history, "fees");
    expect(next.channels.find((row) => row.channel === "Shopee")?.adminPct).toBe(6);
    expect(next.channels.find((row) => row.channel === "TikTok Shop")?.adminPct).toBe(4);
    expect(history.avgMarketingPct).toBe(10);
  });

  it("keeps the history percent as spend divided by harga jual, then applies it to nilai penjualan", () => {
    expect(marketingPercentOfSellingPrice(1_000, 10_000)).toBe(10);
    expect(marketingPercentOfSellingPrice(1_000, 8_000)).toBe(12.5);
    expect(marketingPercentOfSellingPrice(1_000, 0)).toBeNull();
    const pct = marketingPercentOfSellingPrice(1_000, 10_000);
    const row = one({
      sellingPrice: 10_000,
      discount: { mode: "percent", value: 20 },
      marketing: { mode: "percent", value: pct ?? 0 },
    });
    expect(row.nilaiPenjualan).toBe(8_000);
    expect(row.marketing).toBe(800);
  });
});

describe("pickHighestHistoryFields", () => {
  it("takes each field from the month where that field is highest, and keeps the newer month on a tie", () => {
    const picked = pickHighestHistoryFields([
      { month: "2026-09-01", qty: 4, orders: 2, net: 80_000, gross: 100_000, priceBase: 100_000, marketingSpend: 1_000 },
      { month: "2026-10-01", qty: 4, orders: 2, net: 90_000, gross: 100_000, priceBase: 160_000, marketingSpend: null },
      { month: "2026-11-01", qty: 2, orders: 1, net: 50_000, gross: 60_000, priceBase: 60_000, marketingSpend: 3_000 },
    ]);
    expect(picked.sellingPrice).toBe(40_000);
    expect(picked.sellingMonth).toBe("2026-10-01");
    expect(picked.discountPct).toBe(20);
    expect(picked.discountMonth).toBe("2026-09-01");
    expect(picked.marketingPct).toBe(5);
    expect(picked.marketingMonth).toBe("2026-11-01");

    const tie = pickHighestHistoryFields([
      { month: "2026-10-01", qty: 1, orders: 1, net: 100, gross: 100, priceBase: 100, marketingSpend: 10 },
      { month: "2026-11-01", qty: 1, orders: 1, net: 100, gross: 100, priceBase: 100, marketingSpend: 10 },
    ]);
    expect(tie.sellingMonth).toBe("2026-11-01");
    expect(tie.discountMonth).toBe("2026-11-01");
    expect(tie.marketingMonth).toBe("2026-11-01");
  });
});

describe("order-level voucher, packing, and deductions", () => {
  it("applies a co-funded voucher only when the order after the seller discount meets the minimum", () => {
    const voucher = {
      discount: { mode: "percent" as const, value: 10 },
      maxDiscount: null,
      minSpend: 150_000,
      platformPct: 40,
      sellerPct: 60,
    };
    const blocked = one({ sellingPrice: 100_000, quantity: 1, hpp: 20_000, voucher });
    expect(blocked.purchaseValue).toBe(100_000);
    expect(blocked.voucherApplies).toBe(false);
    expect(blocked.voucherDiscount).toBe(0);
    expect(blocked.sellerVoucher).toBe(0);
    expect(blocked.buyerPays).toBe(100_000);
    expect(blocked.totalProfit).toBe(80_000);

    const open = one({ sellingPrice: 100_000, quantity: 2, hpp: 20_000, voucher });
    expect(open.purchaseValue).toBe(200_000);
    expect(open.voucherApplies).toBe(true);
    expect(open.voucherDiscount).toBe(20_000);
    expect(open.sellerVoucher).toBe(12_000);
    expect(open.platformVoucher).toBe(8_000);
    expect(open.buyerPays).toBe(180_000);
    expect(open.nilaiPenjualan).toBe(180_000);
    expect(open.totalProfit).toBe(148_000);
    expect(open.profitPerUnit).toBe(74_000);
    expect(open.grossRevenueSeller).toBe(188_000);
    expect(open.revenuePerUnit).toBe(94_000);
    expect(open.marginPct).toBe(78.72);
  });

  it("caps the voucher once per order and bases percent fees on Gross Revenue Seller", () => {
    const row = one({
      sellingPrice: 100_000,
      quantity: 2,
      hpp: 40_000,
      discount: { mode: "percent", value: 0 },
      marketing: { mode: "percent", value: 5 },
      affiliatePct: 2,
      voucher: { discount: { mode: "percent", value: 20 }, maxDiscount: 5_000, minSpend: null, platformPct: 0, sellerPct: 100 },
    }, { adminPct: 10, fixedPerOrder: 1_000 });
    expect(row.purchaseValue).toBe(200_000);
    expect(row.voucherDiscount).toBe(5_000);
    expect(row.nilaiPenjualan).toBe(195_000);
    expect(row.adminFee).toBe(19_500);
    expect(row.affiliateFee).toBe(3_900);
    expect(row.marketing).toBe(9_750);
    expect(row.fixedFee).toBe(1_000);
    expect(row.sellerVoucher).toBe(5_000);
    expect(row.totalProfit).toBe(200_000 - 80_000 - 5_000 - 19_500 - 1_000 - 3_900 - 9_750);
  });

  it("subtracts packing once per order and leaves an older scenario without the field at zero", () => {
    const row = one({ sellingPrice: 20_000, quantity: 4, packingPerOrder: 8_000 });
    expect(row.packingFee).toBe(8_000);
    expect(row.totalProfit).toBe(72_000);
    expect(row.profitPerUnit).toBe(18_000);
    expect(one({ sellingPrice: 20_000, quantity: 4, packingPerOrder: 8_000 }).breakEvenPrice).toBe(2_000);

    const legacy = calculatorInputFromUnknown({ sellingPrice: 20_000, quantity: 4, hpp: 5_000 });
    expect(legacy?.packingPerOrder).toBe(0);
    const restored = simulateCalculator(legacy ?? defaultCalculatorInput())[0];
    expect(restored.packingFee).toBe(0);
    expect(restored.totalProfit).toBe(60_000);

    const kept = applyHistoryPrefill(
      { ...defaultCalculatorInput(), packingPerOrder: 4_500, sellingPrice: 10_000 },
      parseCalculatorHistory({ hpp: 1, avgSellingPrice: 2, channels: [] }),
      "all",
    );
    expect(kept.packingPerOrder).toBe(4_500);
    expect(formatDeduction(5_000)).toBe("- Rp 5.000");
    expect(formatDeduction(0)).toBe("- Rp 0");
  });

  it("scales a voucher split below 100% before charging the seller", () => {
    const row = one({
      sellingPrice: 100_000,
      quantity: 1,
      voucher: { discount: { mode: "nominal", value: 10_000 }, maxDiscount: null, minSpend: null, platformPct: 30, sellerPct: 30 },
    });
    expect(row.voucherDiscount).toBe(10_000);
    expect(row.sellerVoucher).toBe(5_000);
    expect(row.platformVoucher).toBe(5_000);
    expect(row.totalProfit).toBe(95_000);
  });
});
