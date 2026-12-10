import { describe, expect, it } from "vitest";
import {
  breakEvenPrice,
  calculatorInputFromUnknown,
  channelKey,
  defaultCalculatorInput,
  defaultChannelFees,
  simulateCalculator,
  CALCULATOR_CHANNELS,
  type CalculatorInput,
  type ChannelFeeInput,
  type VoucherInput,
} from "@/lib/domain/profit-calculator";

function build(patch: Partial<CalculatorInput> = {}, channel: Partial<ChannelFeeInput> = {}): CalculatorInput {
  const base = defaultCalculatorInput();
  return {
    ...base,
    ...patch,
    channels: [{ channel: "Shopee", adminPct: 0, paymentPct: 0, servicePct: 0, fixedPerOrder: 0, ...channel }],
  };
}

function first(input: CalculatorInput) {
  const row = simulateCalculator(input)[0];
  if (!row) throw new Error("missing channel");
  return row;
}

const coFunded: VoucherInput = { discount: { mode: "percent", value: 10 }, maxDiscount: null, minSpend: null, platformPct: 50, sellerPct: 50 };

describe("AJ-30 Abaikan co funded voucher", () => {
  const withVoucher = build({ sellingPrice: 100_000, hpp: 40_000, quantity: 2, voucher: coFunded }, { adminPct: 5 });

  it("keeps the voucher when the checkbox is off", () => {
    const row = first(withVoucher);
    expect(row.voucherApplies).toBe(true);
    expect(row.voucherIgnored).toBe(false);
    expect(row.voucherDiscount).toBe(20_000);
    expect(row.sellerVoucher).toBe(10_000);
    expect(row.nilaiPenjualan).toBe(180_000);
  });

  it("ignores the whole voucher when the checkbox is on: same result as having no voucher", () => {
    const ignored = first({ ...withVoucher, ignoreVoucher: true });
    const none = first({ ...withVoucher, voucher: defaultCalculatorInput().voucher });
    expect(ignored.voucherApplies).toBe(false);
    expect(ignored.voucherIgnored).toBe(true);
    expect(ignored.voucherDiscount).toBe(0);
    expect(ignored.sellerVoucher).toBe(0);
    expect(ignored.platformVoucher).toBe(0);
    expect(ignored.nilaiPenjualan).toBe(200_000);
    expect(ignored.totalProfit).toBe(none.totalProfit);
    expect(ignored.breakEvenPrice).toBe(none.breakEvenPrice);
    expect(none.voucherIgnored).toBe(false);
  });

  it("does not need a minimum spend to be met to be ignored", () => {
    const gated = build({ sellingPrice: 100_000, quantity: 1, ignoreVoucher: true, voucher: { ...coFunded, minSpend: 1 } });
    expect(first(gated).voucherDiscount).toBe(0);
  });
});

describe("AJ-30 Exclude PPN", () => {
  // Harga jual 111.000 incl. PPN is Rp100.000 revenue; HPP 55.500 incl. PPN is Rp50.000.
  const base = build({ sellingPrice: 111_000, hpp: 55_500, quantity: 1 }, { adminPct: 10 });

  it("is unchanged when off or missing", () => {
    const row = first(base);
    expect(row.excludePpn).toBe(false);
    expect(row.ppnDeduction).toBe(0);
    expect(row.hppTotal).toBe(55_500);
    expect(row.totalProfit).toBe(111_000 - 55_500 - 11_100);
    expect(row.marginPct).toBe(40);
    expect(first({ ...base, excludePpn: false }).totalProfit).toBe(row.totalProfit);
  });

  it("divides revenue and HPP by 1,11 but leaves platform fees on the paid amount (Dashboard rule)", () => {
    const row = first({ ...base, excludePpn: true });
    expect(row.excludePpn).toBe(true);
    expect(row.nilaiPenjualan).toBe(111_000);
    expect(row.revenueBasis).toBe(100_000);
    expect(row.ppnDeduction).toBe(11_000);
    expect(row.hpp).toBe(50_000);
    expect(row.hppTotal).toBe(50_000);
    expect(row.adminFee).toBe(11_100);
    expect(row.totalProfit).toBe(100_000 - 50_000 - 11_100);
    expect(row.profitPerUnit).toBe(38_900);
    expect(row.marginPct).toBe(38.9);
  });

  it("takes only the seller share of the voucher out of the PPN base", () => {
    const row = first(build({ sellingPrice: 100_000, quantity: 2, voucher: coFunded, excludePpn: true }));
    expect(row.sellerVoucher).toBe(10_000);
    // (200.000 − 10.000) ÷ 1,11 is the revenue the seller keeps.
    expect(row.ppnDeduction).toBeCloseTo(190_000 - 190_000 / 1.11, 2);
    expect(row.totalProfit).toBeCloseTo(190_000 / 1.11, 2);
  });

  it("combines with ignoring the voucher", () => {
    const row = first(build({ sellingPrice: 111_000, quantity: 1, voucher: coFunded, excludePpn: true, ignoreVoucher: true }));
    expect(row.voucherDiscount).toBe(0);
    expect(row.ppnDeduction).toBe(11_000);
    expect(row.totalProfit).toBe(100_000);
  });

  it("keeps break-even consistent with the profit rule", () => {
    const input = { ...base, excludePpn: true, hpp: 55_500 };
    const channel = input.channels[0]!;
    const price = breakEvenPrice(input, channel);
    expect(price).not.toBeNull();
    const at = first({ ...input, sellingPrice: price! });
    const below = first({ ...input, sellingPrice: Math.round((price! - 0.01) * 100) / 100 });
    expect(at.totalProfit).toBeGreaterThanOrEqual(0);
    expect(below.totalProfit).toBeLessThan(0);
    // Without Exclude PPN the same product breaks even at a different, lower price.
    expect(breakEvenPrice({ ...input, excludePpn: false }, channel)).toBeLessThan(price!);
  });

  it("break-even also holds with a co-funded voucher, packing, and a fixed fee", () => {
    const input = build({ sellingPrice: 80_000, hpp: 55_500, quantity: 2, packingPerOrder: 1_000, voucher: coFunded, excludePpn: true }, { adminPct: 8, fixedPerOrder: 1_250 });
    const price = breakEvenPrice(input, input.channels[0]!);
    expect(price).not.toBeNull();
    expect(first({ ...input, sellingPrice: price! }).totalProfit).toBeGreaterThanOrEqual(0);
    expect(first({ ...input, sellingPrice: Math.round((price! - 0.01) * 100) / 100 }).totalProfit).toBeLessThan(0);
  });
});

describe("AJ-30 channels and saved scenarios", () => {
  it("lists POS and Website with zero fees by default", () => {
    expect(CALCULATOR_CHANNELS).toContain("POS");
    expect(CALCULATOR_CHANNELS).toContain("Website");
    const fees = defaultChannelFees();
    expect(fees.map((row) => row.channel).slice(-2)).toEqual(["POS", "Website"]);
    for (const row of fees) expect([row.adminPct, row.paymentPct, row.servicePct, row.fixedPerOrder]).toEqual([0, 0, 0, 0]);
    expect(simulateCalculator({ ...defaultCalculatorInput(), sellingPrice: 100_000 })).toHaveLength(7);
  });

  it("deducts a payment fee on POS and Website like any other channel", () => {
    const input = { ...defaultCalculatorInput(), sellingPrice: 100_000, hpp: 60_000 };
    input.channels = input.channels.map((row) => row.channel === "POS" || row.channel === "Website" ? { ...row, paymentPct: 2 } : row);
    const rows = simulateCalculator(input);
    const pos = rows.find((row) => row.channel === "POS")!;
    const web = rows.find((row) => row.channel === "Website")!;
    const shopee = rows.find((row) => row.channel === "Shopee")!;
    expect(pos.paymentFee).toBe(2_000);
    expect(web.totalProfit).toBe(38_000);
    expect(shopee.totalProfit).toBe(40_000);
  });

  it("maps Jubelio POS, WEBSTORE, and Website to the POS and Website channels", () => {
    expect(channelKey("Jubelio POS")).toBe("pos");
    expect(channelKey("POS")).toBe("pos");
    expect(channelKey("WEBSTORE")).toBe("website");
    expect(channelKey("Website")).toBe("website");
    expect(channelKey("Shopee")).toBe("shopee");
    expect(channelKey("Compose")).toBe("compose");
  });

  it("round-trips the two checkboxes and leaves old scenarios untouched", () => {
    const saved = calculatorInputFromUnknown({ ...defaultCalculatorInput(), ignoreVoucher: true, excludePpn: true });
    expect(saved?.ignoreVoucher).toBe(true);
    expect(saved?.excludePpn).toBe(true);
    const old = calculatorInputFromUnknown({ ...defaultCalculatorInput() });
    expect(old).not.toHaveProperty("ignoreVoucher");
    expect(old).not.toHaveProperty("excludePpn");
    const bad = calculatorInputFromUnknown({ ...defaultCalculatorInput(), ignoreVoucher: "yes", excludePpn: 1 });
    expect(bad).not.toHaveProperty("ignoreVoucher");
    expect(bad).not.toHaveProperty("excludePpn");
  });
});
