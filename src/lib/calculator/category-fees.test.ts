import { describe, expect, it } from "vitest";
import {
  categoryFeeSet,
  feeStatusFor,
  groupCategoryFeeRows,
  isMissingCategoryFeeTable,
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
  it("returns the 7 standard channels in order and reports channels without a row", () => {
    const set = categoryFeeSet([{ channel: "shopee", adminPct: 5, paymentPct: 1, servicePct: 2, fixedPerOrder: 0 }]);
    expect(set.fees.map((row) => row.channel)).toEqual([...CALCULATOR_CHANNELS]);
    expect(set.fees[0]).toMatchObject({ channel: "Shopee", adminPct: 5, paymentPct: 1, servicePct: 2, fixedPerOrder: 0 });
    expect(set.fees[1]).toMatchObject({ channel: "TikTok Shop", adminPct: 0, paymentPct: 0, servicePct: 0, fixedPerOrder: 0 });
    expect(set.complete).toBe(false);
    expect(set.missing).toEqual(CALCULATOR_CHANNELS.slice(1));
    expect(categoryFeeSet(fullRows()).complete).toBe(true);
    expect(categoryFeeSet(undefined).missing).toHaveLength(7);
  });

  it("fee status: no category, incomplete category, ok", () => {
    const rows = new Map([[CAT, fullRows()], ["half", fullRows().slice(0, 3)]]);
    expect(feeStatusFor(null, rows)).toEqual({ status: "noCategory", set: null });
    expect(feeStatusFor("half", rows).status).toBe("incomplete");
    expect(feeStatusFor("unknown", rows).status).toBe("incomplete");
    expect(feeStatusFor(CAT, rows).status).toBe("ok");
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

  it("parseFeeSet: needs all 7 channels, blank is 0, validates numbers", () => {
    const raw = fullRows().map((row) => ({ ...row, adminPct: String(row.adminPct) }));
    const ok = parseFeeSet(raw);
    expect(ok.ok && ok.fees.map((row) => row.channel)).toEqual([...CALCULATOR_CHANNELS]);
    const blank = parseFeeSet(CALCULATOR_CHANNELS.map((channel) => ({ channel, adminPct: "", paymentPct: "", servicePct: "", fixedPerOrder: "" })));
    expect(blank.ok && blank.fees.every((row) => row.adminPct === 0 && row.fixedPerOrder === 0)).toBe(true);
    const comma = parseFeeSet(fullRows().map((row, index) => index === 0 ? { ...row, adminPct: "9,95" } : row));
    expect(comma.ok && comma.fees[0]?.adminPct).toBe(9.95);
    expect(parseFeeSet(fullRows().slice(0, 6))).toMatchObject({ ok: false });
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

  it("a product without a category, or with an incomplete category, has prices but no margin", () => {
    for (const feeStatus of ["noCategory", "incomplete"] as const) {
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
