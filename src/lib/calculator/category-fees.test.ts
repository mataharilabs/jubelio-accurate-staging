import { describe, expect, it } from "vitest";
import {
  categoryFeeSet,
  clearedFeeError,
  feeStatusFor,
  groupCategoryFeeRows,
  isMissingCategoryFeeTable,
  missingFeeLabel,
  parseFeeSet,
} from "@/lib/calculator/category-fees";
import { normalizeChannelFees, type ChannelFeeRow } from "@/lib/calculator/channel-fees";
import { CALCULATOR_CHANNELS } from "@/lib/domain/profit-calculator";
import { defaultPriceListSettings, priceChannelForFee, priceListRow, type PriceListProduct } from "@/lib/pricelist/pricing";

const CAT = "0b6f0a52-6f6b-4f0e-9a43-2d7c1f2a9e11";

function fullRows(overrides: Partial<Record<string, Partial<ChannelFeeRow>>> = {}): ChannelFeeRow[] {
  return CALCULATOR_CHANNELS.map((channel) => ({ channel: channel as string, adminPct: 1, paymentPct: 1, servicePct: 1, fixedPerOrder: 100, ...overrides[channel] }));
}

describe("platform fees per category (no defaults)", () => {
  it("returns only the channels that have a row, in order, and lists the channels without one (never a zero row)", () => {
    const set = categoryFeeSet([{ channel: "shopee", adminPct: 5, paymentPct: 1, servicePct: 2, fixedPerOrder: 0 }]);
    expect(set.fees).toHaveLength(1);
    expect(set.fees[0]).toMatchObject({ channel: "Shopee", adminPct: 5, paymentPct: 1, servicePct: 2, fixedPerOrder: 0 });
    expect(set.complete).toBe(false);
    expect(set.missing).toEqual(CALCULATOR_CHANNELS.slice(1));
    const full = categoryFeeSet(fullRows());
    expect(full.complete).toBe(true);
    expect(full.fees.map((row) => row.channel)).toEqual([...CALCULATOR_CHANNELS]);
    expect(categoryFeeSet(undefined).fees).toEqual([]);
    expect(categoryFeeSet(undefined).missing).toHaveLength(7);
  });

  it("fee status: only a missing category is a problem; empty channels do not make a category incomplete", () => {
    const rows = new Map([[CAT, fullRows()], ["half", fullRows().slice(0, 3)]]);
    expect(feeStatusFor(null, rows)).toEqual({ status: "noCategory", set: null });
    expect(feeStatusFor("half", rows).status).toBe("ok");
    expect(feeStatusFor("half", rows).set?.missing).toEqual(CALCULATOR_CHANNELS.slice(3));
    expect(feeStatusFor("unknown", rows).status).toBe("ok");
    expect(feeStatusFor("unknown", rows).set?.fees).toEqual([]);
    expect(feeStatusFor(CAT, rows).status).toBe("ok");
  });

  it("missing label lists the channels that still need a fee", () => {
    expect(missingFeeLabel([], 7)).toBe("");
    expect(missingFeeLabel(["Blibli", "Lazada"], 7)).toBe("Belum diisi: Blibli, Lazada");
    expect(missingFeeLabel([...CALCULATOR_CHANNELS], 7)).toBe("Belum diisi: semua channel");
  });

  it("groups database rows by category and ignores broken rows", () => {
    const grouped = groupCategoryFeeRows([
      { category_id: CAT, channel: "Shopee", admin_pct: 5, payment_pct: 1, service_pct: 2, fixed_per_order: 1250 },
      { category_id: CAT, channel: "POS", admin_pct: 0, payment_pct: 0.7, service_pct: 0, fixed_per_order: 0 },
      { category_id: "", channel: "Shopee" },
    ]);
    expect(grouped.get(CAT)).toHaveLength(2);
    expect(grouped.size).toBe(1);
  });

  it("parseFeeSet: a channel left empty is not saved (never 0), an explicit 0 stays 0, validates numbers", () => {
    const raw = fullRows().map((row) => ({ ...row, adminPct: String(row.adminPct) }));
    const ok = parseFeeSet(raw);
    expect(ok.ok && ok.fees.map((row) => row.channel)).toEqual([...CALCULATOR_CHANNELS]);
    expect(ok.ok && ok.cleared).toEqual([]);
    const blank = parseFeeSet(CALCULATOR_CHANNELS.map((channel) => ({ channel, adminPct: "", paymentPct: "", servicePct: "  ", fixedPerOrder: null })));
    expect(blank).toEqual({ ok: true, fees: [], cleared: [...CALCULATOR_CHANNELS] });
    const mixed = parseFeeSet(CALCULATOR_CHANNELS.map((channel) => channel === "Blibli" || channel === "Lazada"
      ? { channel, adminPct: "", paymentPct: "", servicePct: "", fixedPerOrder: "" }
      : { channel, adminPct: "0", paymentPct: 0, servicePct: "0", fixedPerOrder: "0" }));
    expect(mixed.ok && mixed.cleared).toEqual(["Lazada", "Blibli"]);
    expect(mixed.ok && mixed.fees).toHaveLength(5);
    expect(mixed.ok && mixed.fees.every((row) => row.adminPct === 0 && row.paymentPct === 0 && row.fixedPerOrder === 0)).toBe(true);
    const comma = parseFeeSet(fullRows().map((row, index) => index === 0 ? { ...row, adminPct: "9,95" } : row));
    expect(comma.ok && comma.fees[0]?.adminPct).toBe(9.95);
    // A channel that is not in the list at all is untouched: neither saved nor cleared.
    const partialList = parseFeeSet(fullRows().slice(0, 6));
    expect(partialList.ok && partialList.fees).toHaveLength(6);
    expect(partialList.ok && partialList.cleared).toEqual([]);
    // Half-typed channel: refused, never completed with 0.
    const half = parseFeeSet(fullRows().map((row, index) => index === 0 ? { ...row, fixedPerOrder: "" } : row));
    expect(half.ok).toBe(false);
    expect(!half.ok && half.error).toMatch(/Shopee belum lengkap/);
    expect(parseFeeSet([...fullRows(), { channel: "Shopee" }])).toMatchObject({ ok: false });
    expect(parseFeeSet(fullRows().map((row, index) => index === 0 ? { ...row, adminPct: -1 } : row))).toMatchObject({ ok: false });
    expect(parseFeeSet(fullRows().map((row, index) => index === 0 ? { ...row, paymentPct: 101 } : row))).toMatchObject({ ok: false });
    expect(parseFeeSet(fullRows().map((row, index) => index === 0 ? { ...row, adminPct: "abc" } : row))).toMatchObject({ ok: false });
    expect(parseFeeSet(fullRows().map((row, index) => index === 0 ? { ...row, channel: "Bukalapak" } : row))).toMatchObject({ ok: false });
    expect(parseFeeSet("x")).toMatchObject({ ok: false });
  });

  it("only a missing category_channel_fees table counts as missing", () => {
    expect(isMissingCategoryFeeTable({ code: "42P01", message: 'relation "public.category_channel_fees" does not exist' })).toBe(true);
    expect(isMissingCategoryFeeTable({ code: "PGRST205", message: "Could not find the table 'public.category_channel_fees' in the schema cache" })).toBe(true);
    expect(isMissingCategoryFeeTable({ message: 'column "x" of relation "category_channel_fees" does not exist' })).toBe(false);
    expect(isMissingCategoryFeeTable(null)).toBe(false);
  });
});

describe("margin uses the product's category fees", () => {
  const settings = defaultPriceListSettings();
  const options = { excludePpn: false, targetMarginPct: 10 };
  const none = normalizeChannelFees([]);
  const soap = categoryFeeSet(fullRows({
    Shopee: { adminPct: 4, paymentPct: 1, servicePct: 0, fixedPerOrder: 0 },
    POS: { adminPct: 0, paymentPct: 0, servicePct: 0, fixedPerOrder: 0 },
    Website: { adminPct: 0, paymentPct: 3, servicePct: 0, fixedPerOrder: 0 },
  })).fees;
  const product: PriceListProduct = { sku: "S-1", name: "Sabun", brandId: null, brandName: null, categoryId: CAT, categoryName: "Sabun Mandi", hpp: 40_000, srp: 100_000, fees: soap, feeStatus: "ok" };

  it("Price List: margin = harga jual − HPP − the category's fee, per channel", () => {
    const row = priceListRow(product, { ...settings, marketplaceFee: "Shopee" }, none, options);
    const by = Object.fromEntries(row.cells.map((cell) => [cell.channel, cell]));
    expect(by.marketplace?.profit).toBe(100_000 - 40_000 - 5_000);
    expect(by.pos?.price).toBe(90_000);
    expect(by.pos?.profit).toBe(50_000);
    expect(by.website?.price).toBe(95_000);
    expect(by.website?.profit).toBe(95_000 - 40_000 - 2_850);
    expect(by.internal?.profit).toBe(88_000 - 40_000);
    expect(by.distributor?.profit).toBe(30_000);
  });

  it("a product without a category has prices but no margin", () => {
    for (const feeStatus of ["noCategory"] as const) {
      const row = priceListRow({ ...product, categoryId: null, fees: undefined, feeStatus }, { ...settings, marketplaceFee: "Shopee" }, none, options);
      expect(row.cells.length).toBeGreaterThan(0);
      for (const cell of row.cells) {
        expect(cell.price).toBeGreaterThan(0);
        expect(cell.profit).toBeNull();
        expect(cell.marginPct).toBeNull();
      }
    }
  });

  it("maps fee channels to price list channels", () => {
    expect(["Shopee", "TikTok Shop", "Tokopedia", "Lazada", "Blibli"].map(priceChannelForFee)).toEqual(Array(5).fill("marketplace"));
    expect(priceChannelForFee("POS")).toBe("pos");
    expect(priceChannelForFee("Jubelio POS")).toBe("pos");
    expect(priceChannelForFee("Website")).toBe("website");
    expect(priceChannelForFee("Internal")).toBeNull();
  });
});

describe("emptying a channel that already has a saved row (no deleted_at, no migration)", () => {
  const saved = fullRows();
  it("is refused with a clear message instead of keeping old numbers or writing 0", () => {
    expect(clearedFeeError(saved, ["Blibli"])).toMatch(/Blibli sudah tersimpan dan belum bisa dikosongkan/);
    expect(clearedFeeError(saved, ["Blibli", "Lazada"])).toMatch(/Blibli, Lazada/);
  });
  it("is fine for a channel that has no row, or when nothing is cleared", () => {
    expect(clearedFeeError(saved.slice(0, 3), ["Blibli"])).toBeNull();
    expect(clearedFeeError(undefined, ["Blibli"])).toBeNull();
    expect(clearedFeeError(saved, [])).toBeNull();
  });
});

describe("Price List (lama): margin per channel when the category misses some channels", () => {
  const settings = defaultPriceListSettings();
  const options = { excludePpn: false, targetMarginPct: 10 };
  const none = normalizeChannelFees([]);
  const rows = [
    { channel: "Shopee", channelId: null, adminPct: 4, paymentPct: 1, servicePct: 0, fixedPerOrder: 0 },
    { channel: "POS", channelId: null, adminPct: 0, paymentPct: 0.7, servicePct: 0, fixedPerOrder: 0 },
  ];
  const partial = categoryFeeSet(rows);
  const product: PriceListProduct = { sku: "S-1", name: "Sabun", brandId: null, brandName: null, categoryId: CAT, categoryName: "Sabun Mandi", hpp: 40_000, srp: 100_000, fees: partial.fees, feeStatus: feeStatusFor(CAT, new Map([[CAT, rows]])).status };

  it("channels with a fee row get a margin, channels without one say so and have none", () => {
    expect(product.feeStatus).toBe("ok");
    const row = priceListRow(product, { ...settings, marketplaceFee: "Shopee" }, none, options);
    const by = Object.fromEntries(row.cells.map((cell) => [cell.channel, cell]));
    expect(by.marketplace).toMatchObject({ feeMissing: false, profit: 100_000 - 40_000 - 5_000 });
    expect(by.pos).toMatchObject({ feeMissing: false, price: 90_000 });
    expect(by.pos?.profit).toBeCloseTo(90_000 - 40_000 - 630, 5);
    expect(by.website).toMatchObject({ feeMissing: true, profit: null, marginPct: null, feasible: null });
    expect(by.website?.price).toBe(95_000);
    expect(by.internal).toMatchObject({ feeMissing: false, profit: 88_000 - 40_000 });
  });

  it("the marketplace has no margin only when none of the chosen marketplaces has a row; an explicit 0 row counts as filled", () => {
    const lazada = priceListRow(product, { ...settings, marketplaceFee: "Lazada" }, none, options).cells[0]!;
    expect(lazada).toMatchObject({ feeMissing: true, profit: null });
    const highest = priceListRow(product, { ...settings, marketplaceFee: "highest" }, none, options).cells[0]!;
    expect(highest.feeMissing).toBe(false);
    const noMarketplace = priceListRow({ ...product, fees: partial.fees.filter((fee) => fee.channel === "POS") }, { ...settings, marketplaceFee: "highest" }, none, options).cells[0]!;
    expect(noMarketplace).toMatchObject({ feeMissing: true, profit: null });
    const zeroRow = priceListRow({ ...product, fees: [{ channel: "Shopee", adminPct: 0, paymentPct: 0, servicePct: 0, fixedPerOrder: 0 }] }, { ...settings, marketplaceFee: "highest" }, none, options).cells[0]!;
    expect(zeroRow).toMatchObject({ feeMissing: false, profit: 60_000 });
  });

  it("a category with no rows at all: every platform channel is 'belum diisi', channels without a platform still have a margin", () => {
    const empty = priceListRow({ ...product, fees: categoryFeeSet(undefined).fees }, settings, none, options);
    const by = Object.fromEntries(empty.cells.map((cell) => [cell.channel, cell]));
    expect(by.marketplace?.feeMissing).toBe(true);
    expect(by.pos?.feeMissing).toBe(true);
    expect(by.website?.feeMissing).toBe(true);
    expect(by.tier1).toMatchObject({ feeMissing: false });
    expect(by.tier1?.profit).not.toBeNull();
  });
});

