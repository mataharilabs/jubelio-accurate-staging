import { describe, expect, it } from "vitest";
import type { CategoryFeeRow } from "@/lib/calculator/category-fees";
import { blankPriceList, parsePriceListInput, simulatePriceList, type PriceListInput, type SalesChannel } from "@/lib/price-lists/model";

const channels: SalesChannel[] = [
  { id: "shopee", name: "Shopee", note: "", sortOrder: 10, hasPlatformFee: true, active: true },
  { id: "tiktok", name: "TikTok Shop", note: "", sortOrder: 20, hasPlatformFee: true, active: true },
  { id: "internal", name: "Internal", note: "", sortOrder: 30, hasPlatformFee: false, active: true },
];
const fees: CategoryFeeRow[] = [
  { channel: "Shopee", channelId: "shopee", adminPct: 0, paymentPct: 0, servicePct: 0, fixedPerOrder: 0 },
  { channel: "TikTok Shop", channelId: "tiktok", adminPct: 0, paymentPct: 0, servicePct: 0, fixedPerOrder: 0 },
];

function entry(patch: Partial<PriceListInput> = {}): PriceListInput {
  return { ...blankPriceList("price_list", channels), categoryId: "cat", hpp: 40_000, srp: 100_000, ...patch };
}

describe("Price List override per channel", () => {
  it("applies ACOS, qty, and voucher per channel", () => {
    const results = simulatePriceList(entry({
      acos: { mode: "percent", value: 10 },
      quantity: 1,
      voucher: { discountPct: 10, maxDiscount: null, minSpend: null, platformPct: 0, sellerPct: 100 },
      channels: [
        { channelId: "shopee", sold: true, discountPct: 0, moq: 1, acos: { mode: "percent", value: 5 }, quantity: 2, useVoucher: true },
        { channelId: "tiktok", sold: true, discountPct: 0, moq: 1, acos: { mode: "percent", value: 0 }, quantity: 1, useVoucher: false },
        { channelId: "internal", sold: true, discountPct: 0, moq: 1, acos: { mode: "nominal", value: 1_000 }, quantity: 3, useVoucher: false },
      ],
    }), channels, fees);
    const shopee = results.find((row) => row.channel.name === "Shopee")?.simulation;
    const tiktok = results.find((row) => row.channel.name === "TikTok Shop")?.simulation;
    const internal = results.find((row) => row.channel.name === "Internal")?.simulation;
    expect(shopee?.quantity).toBe(2);
    expect(shopee?.voucherApplies).toBe(true);
    expect(shopee?.marketing).toBe(9_000);
    expect(tiktok?.quantity).toBe(1);
    expect(tiktok?.voucherIgnored).toBe(true);
    expect(tiktok?.marketing).toBe(0);
    expect(internal?.quantity).toBe(3);
    expect(internal?.marketing).toBe(3_000);
  });

  it("reads old rows without per-channel fields from the header ACOS, qty, and ignoreVoucher", () => {
    const results = simulatePriceList(entry({
      acos: { mode: "percent", value: 10 },
      quantity: 2,
      ignoreVoucher: true,
      voucher: { discountPct: 10, maxDiscount: null, minSpend: null, platformPct: 50, sellerPct: 50 },
      channels: [
        { channelId: "shopee", sold: true, discountPct: 0, moq: 1 },
        { channelId: "internal", sold: true, discountPct: 0, moq: 1 },
      ],
    }), channels, fees);
    for (const result of results.filter((row) => row.simulation)) {
      expect(result.quantity).toBe(2);
      expect(result.simulation?.voucherIgnored).toBe(true);
      expect(result.simulation?.marketing).toBe(20_000);
    }
  });

  it("parses per-channel ACOS, qty, and voucher, and maps a fully ignored voucher to ignoreVoucher", () => {
    const parsed = parsePriceListInput({
      name: "Sabun",
      componentType: "single",
      components: [{ sku: "S-1", qty: 1 }],
      srp: 100_000,
      acos: { mode: "percent", value: 9 },
      quantity: 4,
      ignoreVoucher: false,
      channels: [
        { channelId: "shopee", sold: true, discountPct: 0, moq: 1, acos: { mode: "percent", value: 3 }, quantity: 2, useVoucher: false },
        { channelId: "internal", sold: true, discountPct: 0, moq: 1, acos: { mode: "nominal", value: 500 }, quantity: 5, useVoucher: false },
      ],
    }, "price_list");
    expect(parsed.channels[0]).toMatchObject({ acos: { mode: "percent", value: 3 }, quantity: 2, useVoucher: false });
    expect(parsed.ignoreVoucher).toBe(true);
    const legacy = parsePriceListInput({
      name: "Sabun",
      componentType: "single",
      components: [{ sku: "S-1", qty: 1 }],
      srp: 100_000,
      ignoreVoucher: true,
      channels: [{ channelId: "shopee", sold: true, discountPct: 0, moq: 1 }],
    }, "price_list");
    expect(legacy.channels[0]).not.toHaveProperty("acos");
    expect(legacy.channels[0]).not.toHaveProperty("quantity");
    expect(legacy.channels[0]).not.toHaveProperty("useVoucher");
    expect(legacy.ignoreVoucher).toBe(true);
  });
});
