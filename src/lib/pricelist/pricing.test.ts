import { describe, expect, it } from "vitest";
import { normalizeChannelFees } from "@/lib/calculator/channel-fees";
import {
  channelFeeCandidates,
  channelPrice,
  clampDiscount,
  DEFAULT_CHANNEL_DISCOUNTS,
  defaultPriceListSettings,
  filterPriceListProducts,
  normalizePriceListSettings,
  parseSrpInput,
  PRICE_LIST_CHANNELS,
  priceListRow,
  priceListRows,
  roundPrice,
  type PriceListProduct,
} from "@/lib/pricelist/pricing";

const settings = normalizePriceListSettings({ discounts: { pos: 5, website: 5, internal: 7, tier1: 10, tier2: 20, distributor: 30 } }); // AJ-31 discounts, so the arithmetic below stays readable
const fees = normalizeChannelFees([
  { channel: "Shopee", adminPct: 7, paymentPct: 5, servicePct: 10, fixedPerOrder: 1250 },
  { channel: "TikTok Shop", adminPct: 6, paymentPct: 3, servicePct: 4 },
  { channel: "POS", paymentPct: 2 },
  { channel: "Website", paymentPct: 3, fixedPerOrder: 500 },
]);
const options = { excludePpn: false, targetMarginPct: 10 };

function product(patch: Partial<PriceListProduct> = {}): PriceListProduct {
  return { sku: "A-1", name: "Produk A", brandId: "b1", brandName: "Bee", categoryId: "c1", categoryName: "Madu", hpp: 40_000, srp: 100_000, ...patch };
}

describe("channel discounts and rounding", () => {
  it("defaults to the AJ-32 discounts: Website 5, POS 10, Internal 12, Offline Tier 1 20, Tier 2 25, Distributor 30", () => {
    expect(DEFAULT_CHANNEL_DISCOUNTS).toEqual({ marketplace: 0, website: 5, pos: 10, internal: 12, tier1: 20, tier2: 25, distributor: 30 });
    const fresh = defaultPriceListSettings();
    expect(fresh.roundingStep).toBe(100);
    expect(fresh.roundingMode).toBe("nearest");
    // The user's example: SRP 100.000.
    expect(channelPrice(100_000, "marketplace", fresh)).toBe(100_000);
    expect(channelPrice(100_000, "website", fresh)).toBe(95_000);
    expect(channelPrice(100_000, "pos", fresh)).toBe(90_000);
    expect(channelPrice(100_000, "internal", fresh)).toBe(88_000);
    expect(channelPrice(100_000, "tier1", fresh)).toBe(80_000);
    expect(channelPrice(100_000, "tier2", fresh)).toBe(75_000);
    expect(channelPrice(100_000, "distributor", fresh)).toBe(70_000);
  });

  it("names the offline channels as in AJ-32 and lists them in the user's order", () => {
    expect(PRICE_LIST_CHANNELS.map((channel) => channel.label)).toEqual(["Marketplace", "Website", "POS", "Internal", "Offline Tier 1", "Offline Tier 2", "Offline Distributor"]);
  });

  it("prices Marketplace as SRP and the others as SRP minus their discount", () => {
    expect(channelPrice(100_000, "marketplace", settings)).toBe(100_000);
    expect(channelPrice(100_000, "pos", settings)).toBe(95_000);
    expect(channelPrice(100_000, "website", settings)).toBe(95_000);
    expect(channelPrice(100_000, "internal", settings)).toBe(93_000);
    expect(channelPrice(100_000, "tier1", settings)).toBe(90_000);
    expect(channelPrice(100_000, "tier2", settings)).toBe(80_000);
    expect(channelPrice(100_000, "distributor", settings)).toBe(70_000);
  });

  it("leaves Marketplace unrounded and rounds the other channels with the chosen step and direction", () => {
    expect(channelPrice(99_990, "marketplace", settings)).toBe(99_990);
    // 99.990 × 0,95 = 94.990,5
    expect(channelPrice(99_990, "pos", settings)).toBe(95_000);
    expect(channelPrice(99_990, "pos", { ...settings, roundingMode: "down" })).toBe(94_900);
    expect(channelPrice(99_990, "pos", { ...settings, roundingMode: "up" })).toBe(95_000);
    expect(channelPrice(99_990, "pos", { ...settings, roundingStep: 1000 })).toBe(95_000);
    expect(channelPrice(99_990, "pos", { ...settings, roundingStep: 1 })).toBe(94_991);
  });

  it("rounds cleanly and never returns a negative or non-finite price", () => {
    expect(roundPrice(1_250, 100, "nearest")).toBe(1_300);
    expect(roundPrice(1_249, 100, "nearest")).toBe(1_200);
    expect(roundPrice(1_201, 100, "up")).toBe(1_300);
    expect(roundPrice(1_200, 100, "up")).toBe(1_200);
    expect(roundPrice(1_299, 100, "down")).toBe(1_200);
    expect(roundPrice(0.1 + 0.2, 1, "down")).toBe(0);
    expect(roundPrice(-5, 100, "nearest")).toBe(0);
    expect(roundPrice(Number.NaN, 100, "nearest")).toBe(0);
    expect(channelPrice(0, "pos", settings)).toBe(0);
    expect(channelPrice(-10, "tier1", settings)).toBe(0);
  });

  it("applies an edited discount and keeps a 100% discount at 0", () => {
    const edited = normalizePriceListSettings({ discounts: { tier1: 12.5, distributor: 100 } });
    expect(channelPrice(200_000, "tier1", edited)).toBe(175_000);
    expect(channelPrice(200_000, "distributor", edited)).toBe(0);
  });

  it("normalizes stored settings: marketplace stays 0, bad values fall back, range is clamped", () => {
    const n = normalizePriceListSettings({
      discounts: { marketplace: 50, pos: "7", tier1: -4, tier2: 250, distributor: "abc" },
      roundingStep: 0,
      roundingMode: "sideways",
      marketplaceFee: "Ebay",
    });
    expect(n.discounts.marketplace).toBe(0);
    expect(n.discounts.pos).toBe(7);
    expect(n.discounts.tier1).toBe(0);
    expect(n.discounts.tier2).toBe(100);
    expect(n.discounts.distributor).toBe(30);
    expect(n.discounts.internal).toBe(12);
    expect(n.roundingStep).toBe(100);
    expect(n.roundingMode).toBe("nearest");
    expect(n.marketplaceFee).toBe("highest");
    expect(normalizePriceListSettings(null)).toEqual(defaultPriceListSettings());
    expect(clampDiscount("12.345")).toBe(12.35);
  });
});

describe("margin per channel", () => {
  it("uses HPP, the channel price, and that channel's shared fee", () => {
    const row = priceListRow(product(), { ...settings, marketplaceFee: "Shopee" }, fees, options);
    const by = Object.fromEntries(row.cells.map((cell) => [cell.channel, cell]));
    // Marketplace (Shopee): 100.000 − 40.000 − 22% × 100.000 − 1.250
    expect(by.marketplace?.profit).toBe(36_750);
    expect(by.marketplace?.marginPct).toBe(36.75);
    // POS: price 95.000, 2% payment fee
    expect(by.pos?.price).toBe(95_000);
    expect(by.pos?.profit).toBe(95_000 - 40_000 - 1_900);
    // Website: price 95.000, 3% + Rp500
    expect(by.website?.profit).toBe(95_000 - 40_000 - 2_850 - 500);
    // Internal, tiers, distributor: no fee config, so price − HPP
    expect(by.internal?.profit).toBe(93_000 - 40_000);
    expect(by.tier1?.profit).toBe(50_000);
    expect(by.tier2?.profit).toBe(40_000);
    expect(by.distributor?.profit).toBe(30_000);
    expect(by.distributor?.marginPct).toBe(42.86);
    expect(by.tier1?.discountPct).toBe(10);
    expect(by.marketplace?.discountPct).toBe(0);
  });

  it("flags margin against the target", () => {
    const row = priceListRow(product({ hpp: 60_000 }), settings, fees, { ...options, targetMarginPct: 40 });
    const by = Object.fromEntries(row.cells.map((cell) => [cell.channel, cell]));
    expect(by.distributor?.marginPct).toBe(14.29);
    expect(by.distributor?.feasible).toBe(false);
    expect(by.marketplace?.feasible).toBe(false);
    const easy = priceListRow(product({ hpp: 10_000 }), settings, fees, options);
    expect(easy.cells.every((cell) => cell.feasible)).toBe(true);
  });

  it("applies Exclude PPN to price and HPP for the margin, not to the fees or the shown price", () => {
    const row = priceListRow(product({ hpp: 55_500, srp: 111_000 }), settings, fees, { ...options, excludePpn: true });
    const pos = row.cells.find((cell) => cell.channel === "pos")!;
    // POS price 111.000 × 0,95 = 105.450, rounded to 105.500. Revenue 105.500 / 1,11. HPP 50.000. Fee 2% × 105.500 = 2.110.
    expect(pos.price).toBe(105_500);
    expect(pos.profit).toBeCloseTo(105_500 / 1.11 - 50_000 - 2_110, 1);
    const tier1 = row.cells.find((cell) => cell.channel === "tier1")!;
    expect(tier1.price).toBe(99_900);
    expect(tier1.profit).toBe(90_000 - 50_000);
    expect(tier1.marginPct).toBe(44.44);
  });

  it("shows prices but no margin when the product has no HPP, and nothing without an SRP", () => {
    const noHpp = priceListRow(product({ hpp: null }), settings, fees, options);
    expect(noHpp.cells).toHaveLength(7);
    expect(noHpp.cells.every((cell) => cell.profit === null && cell.marginPct === null && cell.feasible === null)).toBe(true);
    expect(noHpp.cells.find((cell) => cell.channel === "tier1")?.price).toBe(90_000);
    expect(priceListRow(product({ hpp: 0 }), settings, fees, options).cells[0]?.profit).toBeNull();
    expect(priceListRow(product({ srp: null }), settings, fees, options).cells).toEqual([]);
    expect(priceListRow(product({ srp: 0 }), settings, fees, options).cells).toEqual([]);
  });

  it("is a loss, shown as negative, when the discount takes the price under HPP", () => {
    const row = priceListRow(product({ hpp: 80_000 }), settings, fees, options);
    const distributor = row.cells.find((cell) => cell.channel === "distributor")!;
    expect(distributor.profit).toBe(-10_000);
    expect(distributor.marginPct).toBe(-14.29);
  });
});

describe("marketplace fee choice", () => {
  const candidates = (choice: Parameters<typeof normalizePriceListSettings>[0]) => channelFeeCandidates("marketplace", normalizePriceListSettings(choice), fees);

  it("uses one chosen marketplace", () => {
    const [tiktok] = candidates({ marketplaceFee: "TikTok Shop" });
    expect(tiktok).toMatchObject({ channel: "Marketplace", adminPct: 6, paymentPct: 3, servicePct: 4, fixedPerOrder: 0 });
    expect(candidates({ marketplaceFee: "Lazada" })[0]).toMatchObject({ adminPct: 0, paymentPct: 0 });
  });

  it("averages only the marketplaces that have a fee", () => {
    const [avg] = candidates({ marketplaceFee: "average" });
    expect(candidates({ marketplaceFee: "average" })).toHaveLength(1);
    expect(avg).toMatchObject({ adminPct: 6.5, paymentPct: 4, servicePct: 7, fixedPerOrder: 625 });
  });

  it("'highest' takes the lowest margin among the configured marketplaces", () => {
    expect(candidates({ marketplaceFee: "highest" })).toHaveLength(2);
    const highest = priceListRow(product(), { ...settings, marketplaceFee: "highest" }, fees, options).cells[0]!;
    const shopee = priceListRow(product(), { ...settings, marketplaceFee: "Shopee" }, fees, options).cells[0]!;
    const tiktok = priceListRow(product(), { ...settings, marketplaceFee: "TikTok Shop" }, fees, options).cells[0]!;
    expect(highest.profit).toBe(Math.min(shopee.profit!, tiktok.profit!));
  });

  it("is zero everywhere when no fee is configured", () => {
    const none = normalizeChannelFees([]);
    expect(channelFeeCandidates("marketplace", settings, none)).toHaveLength(1);
    const row = priceListRow(product(), settings, none, options);
    expect(row.cells[0]?.profit).toBe(60_000);
  });

  it("has no fee for Internal, Reseller, and Distributor", () => {
    for (const id of ["internal", "tier1", "tier2", "distributor"] as const) {
      expect(channelFeeCandidates(id, settings, fees)).toEqual([expect.objectContaining({ adminPct: 0, paymentPct: 0, servicePct: 0, fixedPerOrder: 0 })]);
    }
  });
});

describe("filters and SRP input", () => {
  const list: PriceListProduct[] = [
    product({ sku: "B-2", name: "Teh hijau", brandId: "b2", brandName: "Kopi Kita", categoryId: "c2", categoryName: "Minuman", srp: null }),
    product({ sku: "A-2", name: "Madu hutan", srp: 150_000 }),
    product({ sku: "A-1", name: "Madu klanceng" }),
    product({ sku: "Z-9", name: "Tanpa brand", brandId: null, brandName: null, categoryId: null, categoryName: null }),
  ];
  const f = (patch: Partial<Parameters<typeof filterPriceListProducts>[1]> = {}) => filterPriceListProducts(list, { brandId: "", categoryId: "", q: "", ...patch }).map((row) => row.sku);

  it("filters by brand, category, search, and missing SRP", () => {
    expect(f()).toHaveLength(4);
    expect(f({ brandId: "b1" })).toEqual(["A-2", "A-1"]);
    expect(f({ brandId: "none" })).toEqual(["Z-9"]);
    expect(f({ categoryId: "c2" })).toEqual(["B-2"]);
    expect(f({ categoryId: "none" })).toEqual(["Z-9"]);
    expect(f({ q: "MADU" })).toEqual(["A-2", "A-1"]);
    expect(f({ q: "kopi" })).toEqual(["B-2"]);
    expect(f({ missingSrpOnly: true })).toEqual(["B-2"]);
    expect(f({ brandId: "b1", q: "hutan" })).toEqual(["A-2"]);
  });

  it("sorts rows by brand then SKU", () => {
    const rows = priceListRows(list, settings, fees, options);
    expect(rows.map((row) => row.sku)).toEqual(["Z-9", "A-1", "A-2", "B-2"]);
  });

  it("reads an SRP typed in the table", () => {
    expect(parseSrpInput("")).toEqual({ ok: true, srp: null });
    expect(parseSrpInput("  ")).toEqual({ ok: true, srp: null });
    expect(parseSrpInput("0")).toEqual({ ok: true, srp: null });
    expect(parseSrpInput("125000")).toEqual({ ok: true, srp: 125_000 });
    expect(parseSrpInput("99999.999")).toEqual({ ok: true, srp: 100_000 });
    expect(parseSrpInput("-5")).toEqual({ ok: false });
    expect(parseSrpInput("12abc")).toEqual({ ok: false });
  });
});
