import { describe, expect, it } from "vitest";
import { sellerSimulationLines, sellerWaterfallSum } from "@/lib/calculator/simulation-lines";
import {
  calculatorInputFromUnknown,
  defaultCalculatorInput,
  simulateCalculator,
  simulateChannel,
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
    channels: [{ channel: "Shopee", adminPct: 0, paymentPct: 0, servicePct: 0, fixedPerOrder: 0, ...channel }],
  };
}

function one(patch: Partial<CalculatorInput> = {}, channel: Partial<ChannelFeeInput> = {}) {
  const row = simulateCalculator(input(patch, channel))[0];
  if (!row) throw new Error("missing channel");
  return row;
}

const sheetVoucher = {
  discount: { mode: "percent" as const, value: 20 },
  maxDiscount: null,
  minSpend: null,
  platformPct: 65,
  sellerPct: 35,
};

describe("Gross Revenue Seller dan aturan marketplace", () => {
  it("matches the co-funded sheet example: fees, affiliate, ACOS, margin on Gross Revenue Seller", () => {
    const row = one({
      sellingPrice: 140_000,
      hpp: 76_392,
      packingPerOrder: 1_500,
      marketing: { mode: "percent", value: 100 / 12 },
      affiliatePct: 5,
      voucher: sheetVoucher,
    }, { adminPct: 10, paymentPct: 2, servicePct: 10, fixedPerOrder: 1_250 });
    expect(row.purchaseValue).toBe(140_000);
    expect(row.voucherDiscount).toBe(28_000);
    expect(row.platformVoucher).toBe(18_200);
    expect(row.sellerVoucher).toBe(9_800);
    expect(row.buyerPays).toBe(112_000);
    expect(row.grossRevenueSeller).toBe(130_200);
    expect(row.adminFee).toBe(13_020);
    expect(row.paymentFee).toBe(2_604);
    expect(row.serviceFee).toBe(13_020);
    expect(row.affiliateFee).toBe(6_510);
    expect(row.marketing).toBe(10_850);
    expect(row.fixedFee).toBe(1_250);
    expect(row.packingFee).toBe(1_500);
    expect(row.totalProfit).toBe(5_054);
    expect(row.marginPct).toBe(3.88);
  });

  it("deducts a nominal store discount once per order, not per unit", () => {
    const row = one({ sellingPrice: 72_000, quantity: 2, discount: { mode: "nominal", value: 2_000 } });
    expect(row.purchaseValue).toBe(142_000);
    expect(row.sellerDiscountTotal).toBe(2_000);
    expect(row.grossRevenueSeller).toBe(142_000);
    expect(row.buyerPays).toBe(142_000);
  });

  it("keeps a percent store discount equal to the same share of the order subtotal", () => {
    const row = one({ sellingPrice: 72_000, quantity: 2, discount: { mode: "percent", value: 10 } });
    expect(row.purchaseValue).toBe(129_600);
  });

  it("charges affiliate as Affiliate % × Gross Revenue Seller on every channel, including TikTok", () => {
    const payload = {
      ...input({ sellingPrice: 140_000, affiliatePct: 5, voucher: sheetVoucher }),
      channels: [
        { channel: "Shopee", adminPct: 0, paymentPct: 0, servicePct: 0, fixedPerOrder: 0 },
        { channel: "TikTok Shop", adminPct: 0, paymentPct: 0, servicePct: 0, fixedPerOrder: 0 },
        { channel: "Lazada", adminPct: 0, paymentPct: 0, servicePct: 0, fixedPerOrder: 0 },
        { channel: "Website", adminPct: 0, paymentPct: 0, servicePct: 0, fixedPerOrder: 0 },
      ],
    };
    for (const row of simulateCalculator(payload)) {
      expect(row.grossRevenueSeller).toBe(130_200);
      expect(row.affiliateFee).toBe(6_510);
    }
  });

  it("uses Gross Revenue Seller / 1,11 as the Exclude PPN margin base and leaves fees undivided", () => {
    const row = one({
      sellingPrice: 140_000,
      hpp: 76_392,
      packingPerOrder: 1_500,
      marketing: { mode: "percent", value: 100 / 12 },
      affiliatePct: 5,
      voucher: sheetVoucher,
      excludePpn: true,
    }, { adminPct: 10, paymentPct: 2, servicePct: 10, fixedPerOrder: 1_250 });
    expect(row.grossRevenueSeller).toBe(130_200);
    expect(row.revenueBasis).toBeCloseTo(130_200 / 1.11, 2);
    expect(row.hppTotal).toBeCloseTo(76_392 / 1.11, 2);
    expect(row.adminFee).toBe(13_020);
    expect(row.affiliateFee).toBe(6_510);
    expect(row.marketing).toBe(10_850);
    expect(row.marginPct).toBeCloseTo((row.totalProfit / (130_200 / 1.11)) * 100, 1);
  });
});

describe("waterfall sisi penjual", () => {
  const cases = [
    ["tanpa voucher", { discount: { mode: "percent" as const, value: 0 }, maxDiscount: null, minSpend: null, platformPct: 0, sellerPct: 100 }],
    ["voucher 100% penjual", { discount: { mode: "percent" as const, value: 20 }, maxDiscount: null, minSpend: null, platformPct: 0, sellerPct: 100 }],
    ["voucher 35/65", sheetVoucher],
    ["voucher 50/50", { discount: { mode: "percent" as const, value: 20 }, maxDiscount: null, minSpend: null, platformPct: 50, sellerPct: 50 }],
  ] as const;

  it.each(cases)("jumlah baris sisi penjual = totalProfit (%s)", (_label, voucher) => {
    const row = one({
      sellingPrice: 140_000,
      hpp: 76_392,
      packingPerOrder: 1_500,
      marketing: { mode: "percent", value: 100 / 12 },
      affiliatePct: 5,
      voucher,
    }, { adminPct: 10, paymentPct: 2, servicePct: 10, fixedPerOrder: 1_250 });
    expect(sellerWaterfallSum(sellerSimulationLines(row))).toBeCloseTo(row.totalProfit, 2);
    expect(row.buyerPays).toBe(row.purchaseValue - row.voucherDiscount);
    expect(row.grossRevenueSeller).toBe(row.purchaseValue - row.sellerVoucher);
  });
});

describe("override per channel dan data lama", () => {
  it("uses each channel's own ACOS, qty, and voucher toggle", () => {
    const rows = simulateCalculator({
      ...defaultCalculatorInput(),
      sellingPrice: 100_000,
      hpp: 40_000,
      quantity: 1,
      marketing: { mode: "percent", value: 10 },
      voucher: { discount: { mode: "percent", value: 10 }, maxDiscount: null, minSpend: null, platformPct: 0, sellerPct: 100 },
      channels: [
        { channel: "Shopee", adminPct: 0, paymentPct: 0, servicePct: 0, fixedPerOrder: 0, marketing: { mode: "percent", value: 5 }, quantity: 2, useVoucher: true },
        { channel: "TikTok Shop", adminPct: 0, paymentPct: 0, servicePct: 0, fixedPerOrder: 0, marketing: { mode: "percent", value: 0 }, quantity: 1, useVoucher: false },
      ],
    });
    const shopee = rows[0]!;
    const tiktok = rows[1]!;
    expect(shopee.quantity).toBe(2);
    expect(shopee.voucherApplies).toBe(true);
    expect(shopee.grossRevenueSeller).toBe(180_000);
    expect(shopee.marketing).toBe(9_000);
    expect(tiktok.quantity).toBe(1);
    expect(tiktok.voucherApplies).toBe(false);
    expect(tiktok.voucherIgnored).toBe(true);
    expect(tiktok.grossRevenueSeller).toBe(100_000);
    expect(tiktok.marketing).toBe(0);
  });

  it("falls back to the old global ACOS, qty, and ignoreVoucher when channel fields are missing", () => {
    const restored = calculatorInputFromUnknown({
      sellingPrice: 100_000,
      hpp: 40_000,
      quantity: 3,
      marketing: { mode: "percent", value: 8 },
      ignoreVoucher: true,
      voucher: { discount: { mode: "percent", value: 10 }, maxDiscount: null, minSpend: null, platformPct: 50, sellerPct: 50 },
      channels: [{ channel: "Shopee", adminPct: 0, paymentPct: 0, servicePct: 0, fixedPerOrder: 0 }],
    });
    expect(restored?.channels[0]).not.toHaveProperty("quantity");
    expect(restored?.channels[0]).not.toHaveProperty("marketing");
    expect(restored?.channels[0]).not.toHaveProperty("useVoucher");
    const row = simulateChannel(restored!, restored!.channels[0]!);
    expect(row.quantity).toBe(3);
    expect(row.voucherIgnored).toBe(true);
    expect(row.voucherDiscount).toBe(0);
    expect(row.marketing).toBe(24_000);
    expect(row.grossRevenueSeller).toBe(300_000);
  });
});
