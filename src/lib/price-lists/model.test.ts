import { describe, expect, it } from "vitest";
import { categoryFeeSet, parseFeeSet, type CategoryFeeRow } from "@/lib/calculator/category-fees";
import { checkChannelName, moveChannel, nextSortOrder, orderChannels } from "@/lib/price-lists/channels";
import {
  blankPriceList,
  channelRowsFor,
  channelSellingPrice,
  componentHpp,
  filterPriceLists,
  hppInclusiveOf,
  parsePriceListInput,
  PriceListInputError,
  simulatePriceList,
  type PriceListInput,
  type SalesChannel,
} from "@/lib/price-lists/model";

const SEED = ["Shopee", "TikTok Shop", "Tokopedia", "Lazada", "Blibli", "POS", "Website", "Internal", "Reseller Tier 1", "Reseller Tier 2", "Distributor"];
const channels: SalesChannel[] = SEED.map((name, index) => ({
  id: "ch" + index,
  name,
  note: "",
  sortOrder: (index + 1) * 10,
  hasPlatformFee: index < 7,
  active: true,
}));
const byName = (name: string) => channels.find((channel) => channel.name === name) as SalesChannel;

const fees: CategoryFeeRow[] = channels.slice(0, 7).map((channel) => ({ channel: channel.name, channelId: channel.id, adminPct: 0, paymentPct: 0, servicePct: 0, fixedPerOrder: 0 }));
fees[0] = { ...fees[0] as CategoryFeeRow, adminPct: 10, paymentPct: 0, servicePct: 0, fixedPerOrder: 0 };

function entry(patch: Partial<PriceListInput> = {}): PriceListInput {
  return { ...blankPriceList("price_list", channels), categoryId: "cat", hpp: 40_000, srp: 100_000, ...patch };
}

describe("harga per channel", () => {
  it("nilai jual = SRP − disc, rounded; no SRP gives 0", () => {
    expect(channelSellingPrice(100_000, 0)).toBe(100_000);
    expect(channelSellingPrice(99_900, 12.5)).toBe(87_413);
    expect(channelSellingPrice(null, 10)).toBe(0);
    expect(channelSellingPrice(100_000, 150)).toBe(0);
  });

  it("new entries: every active channel Dijual, disc 0%, MoQ 1, in channel order", () => {
    const rows = blankPriceList("calculator", channels).channels;
    expect(rows).toHaveLength(11);
    expect(rows.every((row) => row.sold && row.discountPct === 0 && row.moq === 1)).toBe(true);
    const withDeleted = channelRowsFor([...channels.slice(0, 2), { ...byName("Tokopedia"), active: false }], [{ channelId: "ch1", sold: false, discountPct: 5, moq: 3 }]);
    expect(withDeleted).toEqual([
      { channelId: "ch0", sold: true, discountPct: 0, moq: 1 },
      { channelId: "ch1", sold: false, discountPct: 5, moq: 3 },
    ]);
    expect(channelRowsFor([...channels.slice(0, 1)], [], { acos: { mode: "percent", value: 4 }, quantity: 3, ignoreVoucher: true })[0]).toMatchObject({ acos: { mode: "percent", value: 4 }, quantity: 3, useVoucher: false });
  });

  it("HPP from components = sum HPP × qty; a component without HPP gives null", () => {
    expect(componentHpp([{ sku: "A", qty: 2, hpp: 10_000 }, { sku: "B", qty: 1, hpp: 5_550 }])).toBe(25_550);
    expect(componentHpp([{ sku: "A", qty: 2, hpp: null }])).toBeNull();
    expect(componentHpp([])).toBeNull();
    expect(hppInclusiveOf(10_000, true)).toBe(10_000);
    expect(hppInclusiveOf(10_000, false)).toBe(11_100);
  });
});

describe("perkiraan profit per channel", () => {
  it("margin = nilai jual − HPP − biaya platform kategori; channels without platform fee have none", () => {
    const results = simulatePriceList(entry(), channels, fees);
    expect(results).toHaveLength(11);
    const shopee = results.find((row) => row.channel.name === "Shopee");
    expect(shopee?.status).toBe("ok");
    expect(shopee?.simulation?.profitPerUnit).toBe(100_000 - 40_000 - 10_000);
    const internal = results.find((row) => row.channel.name === "Internal");
    expect(internal?.simulation?.platformFee).toBe(0);
    expect(internal?.simulation?.profitPerUnit).toBe(60_000);
  });

  it("uses the channel discount as harga jual and flags margins under target", () => {
    const input = entry({ targetMarginPct: 45, channels: channelRowsFor(channels, [{ channelId: byName("Distributor").id, sold: true, discountPct: 30, moq: 1 }]) });
    const results = simulatePriceList(input, channels, fees);
    const distributor = results.find((row) => row.channel.name === "Distributor");
    expect(distributor?.price).toBe(70_000);
    expect(distributor?.simulation?.profitPerUnit).toBe(30_000);
    expect(distributor?.belowTarget).toBe(true);
    expect(results.find((row) => row.channel.name === "Internal")?.belowTarget).toBe(false);
  });

  it("channels not ticked Dijual are left out", () => {
    const rows = channelRowsFor(channels, []).map((row) => (row.channelId === "ch0" ? { ...row, sold: false } : row));
    const results = simulatePriceList(entry({ channels: rows }), channels, fees);
    expect(results.map((row) => row.channel.name)).not.toContain("Shopee");
    expect(results).toHaveLength(10);
  });

  it("qty under a channel's MoQ: not calculated; Sesuai MoQ uses each channel's MoQ", () => {
    const rows = channelRowsFor(channels, [{ channelId: byName("Distributor").id, sold: true, discountPct: 0, moq: 12 }]);
    const manual = simulatePriceList(entry({ channels: rows, quantity: 5 }), channels, fees);
    const distributor = manual.find((row) => row.channel.name === "Distributor");
    expect(distributor?.status).toBe("belowMoq");
    expect(distributor?.simulation).toBeNull();
    expect(manual.find((row) => row.channel.name === "Internal")?.quantity).toBe(5);
    const byMoq = simulatePriceList(entry({ channels: rows, qtyMode: "moq", quantity: 1 }), channels, fees);
    expect(byMoq.find((row) => row.channel.name === "Distributor")).toMatchObject({ status: "ok", quantity: 12 });
    expect(byMoq.find((row) => row.channel.name === "Shopee")?.quantity).toBe(1);
  });

  it("no category: platform channels show no margin; a channel without a fee row is 'noFee' only for that channel", () => {
    const none = simulatePriceList(entry({ categoryId: null }), channels, null);
    expect(none.find((row) => row.channel.name === "Shopee")?.status).toBe("noCategory");
    expect(none.find((row) => row.channel.name === "Internal")?.status).toBe("ok");
    const partial = simulatePriceList(entry(), channels, fees.slice(0, 3));
    expect(partial.find((row) => row.channel.name === "Lazada")?.status).toBe("noFee");
    expect(partial.find((row) => row.channel.name === "Lazada")?.simulation).toBeNull();
    expect(partial.find((row) => row.channel.name === "Shopee")?.status).toBe("ok");
    expect(simulatePriceList(entry({ srp: null }), channels, fees)[0]?.status).toBe("noPrice");
    expect(simulatePriceList(entry({ hpp: null }), channels, fees)[0]?.status).toBe("noHpp");
  });

  it("Exclude PPN divides revenue and HPP by 1,11; HPP without PPN is grossed up first", () => {
    const plain = simulatePriceList(entry({ excludePpn: true }), channels, fees).find((row) => row.channel.name === "Internal");
    expect(plain?.simulation?.revenueBasis).toBeCloseTo(100_000 / 1.11, 0);
    expect(plain?.simulation?.hpp).toBeCloseTo(40_000 / 1.11, 0);
    const dpp = simulatePriceList(entry({ hpp: 40_000, hppIncludesPpn: false }), channels, fees).find((row) => row.channel.name === "Internal");
    expect(dpp?.simulation?.hpp).toBe(44_400);
  });

  it("marketing, packing and the seller's voucher share lower the profit", () => {
    const base = simulatePriceList(entry(), channels, fees).find((row) => row.channel.name === "Internal")?.simulation?.profitPerUnit ?? 0;
    const withCosts = simulatePriceList(entry({ acos: { mode: "percent", value: 10 }, packingPerOrder: 2_000 }), channels, fees).find((row) => row.channel.name === "Internal")?.simulation?.profitPerUnit ?? 0;
    expect(withCosts).toBe(base - 10_000 - 2_000);
    const channelAcos = simulatePriceList(entry({
      acos: { mode: "percent", value: 10 },
      channels: channelRowsFor(channels, [{ channelId: byName("Internal").id, sold: true, discountPct: 0, moq: 1, acos: { mode: "percent", value: 0 } }]),
    }), channels, fees).find((row) => row.channel.name === "Internal")?.simulation?.profitPerUnit ?? 0;
    expect(channelAcos).toBe(base);
  });
});

describe("validasi simpan", () => {
  const raw = (patch: Record<string, unknown>) => ({ name: "Sabun", componentType: "single", components: [{ sku: "S-1", qty: 1 }], srp: "100000", channels: [{ channelId: "ch0", sold: true, discountPct: "5", moq: "2" }], ...patch });

  it("Single: SKU comes from the product", () => {
    const parsed = parsePriceListInput(raw({ sku: "IGNORED" }), "price_list");
    expect(parsed.sku).toBe("S-1");
    expect(parsed.components).toEqual([{ sku: "S-1", qty: 1 }]);
    expect(parsed.channels).toEqual([{ channelId: "ch0", sold: true, discountPct: 5, moq: 2 }]);
    expect(parsed.srp).toBe(100_000);
    expect(parsed.hppIncludesPpn).toBe(true);
  });

  it("Bundle: SKU typed by hand, products with qty, no duplicates", () => {
    const parsed = parsePriceListInput(raw({ componentType: "bundle", sku: "BDL-1", components: [{ sku: "A", qty: 2 }, { sku: "B", qty: "3" }] }), "price_list");
    expect(parsed.sku).toBe("BDL-1");
    expect(parsed.components).toEqual([{ sku: "A", qty: 2 }, { sku: "B", qty: 3 }]);
    expect(() => parsePriceListInput(raw({ componentType: "bundle", sku: "", components: [{ sku: "A", qty: 1 }] }), "price_list")).toThrow(/SKU bundle/);
    expect(() => parsePriceListInput(raw({ componentType: "bundle", sku: "B", components: [{ sku: "A", qty: 1 }, { sku: "a", qty: 1 }] }), "price_list")).toThrow(/dua kali/);
    expect(() => parsePriceListInput(raw({ componentType: "bundle", sku: "B", components: [{ sku: "A", qty: 0 }] }), "price_list")).toThrow(/Qty/);
  });

  it("Calculator: no komponen and no SKU", () => {
    const parsed = parsePriceListInput(raw({ sku: "X", components: [{ sku: "A", qty: 2 }], hpp: "25000" }), "calculator");
    expect(parsed.componentType).toBeNull();
    expect(parsed.sku).toBe("");
    expect(parsed.components).toEqual([]);
    expect(parsed.hpp).toBe(25_000);
  });

  it("rejects missing name, no product, bad numbers", () => {
    expect(() => parsePriceListInput(raw({ name: " " }), "price_list")).toThrow(PriceListInputError);
    expect(() => parsePriceListInput(raw({ components: [] }), "price_list")).toThrow(/satu produk/);
    expect(() => parsePriceListInput(raw({ srp: -1 }), "price_list")).toThrow(/negatif/);
    expect(() => parsePriceListInput(raw({ channels: [{ channelId: "ch0", discountPct: 101 }] }), "price_list")).toThrow(/maksimal/);
    expect(() => parsePriceListInput(raw({ channels: [{ channelId: "ch0", moq: 0 }] }), "price_list")).toThrow(/MoQ/);
    expect(() => parsePriceListInput(raw({ quantity: 0 }), "price_list")).toThrow(/qty/);
  });

  it("filters the list by name/keterangan, kategori and status", () => {
    const rows = [
      { name: "Sabun", note: "wangi", sku: "S-1", categoryId: "c1", active: true },
      { name: "Sampo", note: "", sku: "S-2", categoryId: null, active: true },
      { name: "Lama", note: "", sku: "S-3", categoryId: "c1", active: false },
    ];
    expect(filterPriceLists(rows, { q: "wangi", categoryId: "", status: "active" }).map((row) => row.name)).toEqual(["Sabun"]);
    expect(filterPriceLists(rows, { q: "", categoryId: "none", status: "all" }).map((row) => row.name)).toEqual(["Sampo"]);
    expect(filterPriceLists(rows, { q: "", categoryId: "c1", status: "deleted" }).map((row) => row.name)).toEqual(["Lama"]);
  });
});

describe("master channel", () => {
  it("names are unique ignoring case; a deleted name points to Pulihkan", () => {
    const rows = [{ id: "1", name: "Shopee", active: true }, { id: "2", name: "Reseller Tier 1", active: false }];
    expect(checkChannelName(rows, "  Toko   Teman ")).toBe("Toko Teman");
    expect(() => checkChannelName(rows, "shopee")).toThrow(/sudah ada/);
    expect(checkChannelName(rows, "SHOPEE", "1")).toBe("SHOPEE");
    expect(() => checkChannelName(rows, "reseller tier 1")).toThrow(/Pulihkan/);
    expect(() => checkChannelName(rows, " ")).toThrow(/wajib/);
  });

  it("Up/Down swaps with the neighbour among active channels and renumbers", () => {
    const rows = [...channels.slice(0, 3), { ...byName("Lazada"), active: false }];
    expect(moveChannel(rows, "ch1", "up")).toEqual([{ id: "ch1", sortOrder: 10 }, { id: "ch0", sortOrder: 20 }]);
    expect(moveChannel(rows, "ch0", "up")).toEqual([]);
    expect(moveChannel(rows, "ch2", "down")).toEqual([]);
    expect(() => moveChannel(rows, "ch3", "up")).toThrow(/tidak ditemukan/);
    expect(nextSortOrder(rows)).toBe(50);
    expect(orderChannels([{ name: "B", sortOrder: 10 }, { name: "A", sortOrder: 10 }, { name: "C", sortOrder: 5 }]).map((row) => row.name)).toEqual(["C", "A", "B"]);
  });

  it("category fees follow the master channels with a platform fee", () => {
    const feeChannels = [...channels.slice(0, 7), { id: "new", name: "Zalora" }];
    const set = categoryFeeSet(fees, feeChannels);
    expect(set.complete).toBe(false);
    expect(set.missing).toEqual(["Zalora"]);
    // A row saved before 0038 (no channel id) still matches by name.
    expect(categoryFeeSet([{ channel: "shopee", adminPct: 5, paymentPct: 0, servicePct: 0, fixedPerOrder: 0 }], [byName("Shopee")]).fees[0]).toMatchObject({ adminPct: 5, channelId: "ch0" });
    const parsed = parseFeeSet(feeChannels.map((channel) => ({ channel: channel.name, adminPct: "1", paymentPct: "1", servicePct: "0", fixedPerOrder: "0" })), feeChannels);
    expect(parsed.ok && parsed.fees.map((row) => row.channelId)).toEqual([...channels.slice(0, 7).map((channel) => channel.id), "new"]);
    // Channels sent empty are "belum diisi" (not saved), and a channel missing from the list (Zalora) is left alone.
    const empty = parseFeeSet(channels.slice(0, 7).map((channel) => ({ channel: channel.name })), feeChannels);
    expect(empty).toEqual({ ok: true, fees: [], cleared: channels.slice(0, 7).map((channel) => channel.name) });
  });
});
