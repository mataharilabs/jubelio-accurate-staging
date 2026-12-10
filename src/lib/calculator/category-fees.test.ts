import { describe, expect, it } from "vitest";
import {
  feesForCategory,
  groupCategoryFeeRows,
  isMissingCategoryFeeTable,
  parseCategoryFeeSave,
  resolveCategoryFees,
} from "@/lib/calculator/category-fees";
import { categoryMarginRow, type CategoryMarginProduct } from "@/lib/calculator/category-margin";
import { normalizeChannelFees } from "@/lib/calculator/channel-fees";
import { CALCULATOR_CHANNELS } from "@/lib/domain/profit-calculator";
import { defaultPriceListSettings, priceChannelForFee, priceListRow, type PriceListProduct } from "@/lib/pricelist/pricing";

const CAT = "0b6f0a52-6f6b-4f0e-9a43-2d7c1f2a9e11";
const defaults = normalizeChannelFees([
  { channel: "Shopee", adminPct: 9.95, paymentPct: 1.8, servicePct: 8.5, fixedPerOrder: 1250 },
  { channel: "TikTok Shop", adminPct: 7, paymentPct: 1.8, servicePct: 11.4, fixedPerOrder: 1250 },
  { channel: "POS", paymentPct: 0.7 },
  { channel: "Website", paymentPct: 3 },
]);

describe("platform fees per category", () => {
  it("uses the category row for overridden channels and the default for the rest", () => {
    const resolved = resolveCategoryFees(defaults, [{ channel: "shopee", adminPct: 5, paymentPct: 1, servicePct: 2, fixedPerOrder: 0 }]);
    expect(resolved.fees.map((row) => row.channel)).toEqual([...CALCULATOR_CHANNELS]);
    expect(resolved.fees[0]).toEqual({ channel: "Shopee", adminPct: 5, paymentPct: 1, servicePct: 2, fixedPerOrder: 0 });
    expect(resolved.fees[1]).toMatchObject({ channel: "TikTok Shop", adminPct: 7, servicePct: 11.4 });
    expect(resolved.sources).toMatchObject({ Shopee: "category", "TikTok Shop": "default", POS: "default" });
    expect(resolved.overridden).toBe(true);
  });

  it("falls back to the defaults for a product without a category or a category without overrides", () => {
    const overrides = groupCategoryFeeRows([{ category_id: CAT, channel: "POS", admin_pct: 0, payment_pct: "2", service_pct: 0, fixed_per_order: 0 }]);
    expect(feesForCategory(null, defaults, overrides)).toMatchObject({ overridden: false, fees: resolveCategoryFees(defaults).fees });
    expect(feesForCategory("other", defaults, overrides).overridden).toBe(false);
    const own = feesForCategory(CAT, defaults, overrides);
    expect(own.overridden).toBe(true);
    expect(own.fees.find((row) => row.channel === "POS")?.paymentPct).toBe(2);
  });

  it("an override of 0 is a real 0, not the default", () => {
    const resolved = resolveCategoryFees(defaults, [{ channel: "Shopee", adminPct: 0, paymentPct: 0, servicePct: 0, fixedPerOrder: 0 }]);
    expect(resolved.fees[0]).toMatchObject({ adminPct: 0, fixedPerOrder: 0 });
    expect(resolved.sources.Shopee).toBe("category");
  });

  it("reads the save body: overridden channels, channels back to default, and rejects bad input", () => {
    const parsed = parseCategoryFeeSave({
      categoryId: CAT,
      channels: [
        { channel: "Shopee", override: true, adminPct: "8", paymentPct: 2, servicePct: 0, fixedPerOrder: 1000 },
        { channel: "POS", override: false, adminPct: 99 },
        { channel: "Shopee", override: false },
      ],
    });
    expect(parsed).toEqual({ categoryId: CAT, fees: [{ channel: "Shopee", adminPct: 8, paymentPct: 2, servicePct: 0, fixedPerOrder: 1000 }], inherit: ["POS"] });
    expect(parseCategoryFeeSave({ categoryId: "x", channels: [] })).toEqual({ error: "Pilih kategori." });
    expect(parseCategoryFeeSave({ categoryId: CAT, channels: [{ channel: "Ebay", override: true }] })).toEqual({ error: "Channel tidak dikenal." });
    expect(parseCategoryFeeSave({ categoryId: CAT, channels: [{ channel: "Shopee", override: true, adminPct: -1 }] })).toHaveProperty("error");
    expect(parseCategoryFeeSave({ categoryId: CAT, channels: [{ channel: "Shopee", override: true, servicePct: 120 }] })).toHaveProperty("error");
    expect(parseCategoryFeeSave(null)).toHaveProperty("error");
  });

  it("treats only a missing category_channel_fees table as 'not applied'", () => {
    expect(isMissingCategoryFeeTable({ code: "42P01", message: 'relation "public.category_channel_fees" does not exist' })).toBe(true);
    expect(isMissingCategoryFeeTable({ code: "PGRST205", message: "Could not find the table 'public.category_channel_fees' in the schema cache" })).toBe(true);
    expect(isMissingCategoryFeeTable({ code: "42703", message: 'column "fixed_per_order" of relation "category_channel_fees" does not exist' })).toBe(false);
    expect(isMissingCategoryFeeTable({ code: "42P01", message: 'relation "public.products" does not exist' })).toBe(false);
    expect(isMissingCategoryFeeTable(null)).toBe(false);
  });
});

describe("margin uses the product's category fees", () => {
  const settings = defaultPriceListSettings();
  const options = { excludePpn: false, targetMarginPct: 10 };
  const soap = resolveCategoryFees(defaults, [{ channel: "Shopee", adminPct: 4, paymentPct: 1, servicePct: 0, fixedPerOrder: 0 }, { channel: "POS", adminPct: 0, paymentPct: 0, servicePct: 0, fixedPerOrder: 0 }]).fees;

  it("Price List: margin = harga jual − HPP − the category's fee, per channel", () => {
    const product: PriceListProduct = { sku: "S-1", name: "Sabun", brandId: null, brandName: null, categoryId: CAT, categoryName: "Sabun Mandi", hpp: 40_000, srp: 100_000, fees: soap, feeSource: "category" };
    const row = priceListRow(product, { ...settings, marketplaceFee: "Shopee" }, defaults, options);
    const by = Object.fromEntries(row.cells.map((cell) => [cell.channel, cell]));
    expect(by.marketplace?.profit).toBe(100_000 - 40_000 - 5_000);
    expect(by.pos?.price).toBe(90_000);
    expect(by.pos?.profit).toBe(50_000);
    expect(by.website?.price).toBe(95_000);
    expect(by.website?.profit).toBe(95_000 - 40_000 - 2_850);
    expect(by.internal?.profit).toBe(88_000 - 40_000);
    expect(by.distributor?.profit).toBe(30_000);
    // Without its own fees the product uses the list-wide (default) fees.
    const plain = priceListRow({ ...product, fees: undefined }, { ...settings, marketplaceFee: "Shopee" }, defaults, options);
    expect(plain.cells[0]?.profit).toBe(100_000 - 40_000 - 20_250 - 1_250);
  });

  it("Kategori: SRP for marketplaces, SRP minus the discount for Website and POS, category fees", () => {
    const product: CategoryMarginProduct = { sku: "S-1", name: "Sabun", categoryId: CAT, categoryName: "Sabun Mandi", hpp: 40_000, price: 80_000, priceMonth: "2026-10-01", srp: 100_000, fees: soap };
    const row = categoryMarginRow(product, defaults, { ...options, settings });
    expect(row.priceBasis).toBe("srp");
    const by = Object.fromEntries(row.cells.map((cell) => [cell.channel, cell]));
    expect(by.Shopee).toMatchObject({ price: 100_000, profit: 55_000 });
    expect(by["TikTok Shop"]?.price).toBe(100_000);
    expect(by.POS).toMatchObject({ price: 90_000, profit: 50_000 });
    expect(by.Website?.price).toBe(95_000);
  });

  it("Kategori: without SRP the history price stands in, and the row says so", () => {
    const product: CategoryMarginProduct = { sku: "S-2", name: "Sabun 2", categoryId: CAT, categoryName: "Sabun Mandi", hpp: 40_000, price: 80_000, priceMonth: "2026-10-01", srp: null, fees: soap };
    const row = categoryMarginRow(product, defaults, { ...options, settings });
    expect(row.status).toBe("ok");
    expect(row.priceBasis).toBe("history");
    expect(row.cells.find((cell) => cell.channel === "Shopee")?.price).toBe(80_000);
    expect(row.cells.find((cell) => cell.channel === "POS")?.price).toBe(72_000);
    const none = categoryMarginRow({ ...product, price: null }, defaults, { ...options, settings });
    expect(none.status).toBe("noPrice");
    expect(none.priceBasis).toBeNull();
  });

  it("maps fee channels to price list channels", () => {
    expect(["Shopee", "TikTok Shop", "Tokopedia", "Lazada", "Blibli"].map(priceChannelForFee)).toEqual(Array(5).fill("marketplace"));
    expect(priceChannelForFee("POS")).toBe("pos");
    expect(priceChannelForFee("Jubelio POS")).toBe("pos");
    expect(priceChannelForFee("Website")).toBe("website");
    expect(priceChannelForFee("Internal")).toBeNull();
  });
});
