import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { parseCategoryPrices, type CategoryMarginProduct } from "@/lib/calculator/category-margin";
import { supabaseConfigured, supabaseServiceKey, supabaseUrl } from "@/lib/env";
import type { PriceListSettings } from "@/lib/pricelist/pricing";
import { loadPriceListState } from "@/lib/pricelist/service";

export type CategoryMarginData = {
  products: CategoryMarginProduct[];
  categories: { id: string; name: string }[];
  /** True when category_margin_prices() is not installed yet. Products without SRP then have no selling price. */
  pricesMissing: boolean;
  /** Price list discounts and rounding (Website and POS prices come from SRP). */
  settings: PriceListSettings;
  /** True when 0035 is not applied: no SRP yet. */
  srpMissing: boolean;
  /** True when 0036 is not applied: every category uses the default fees. */
  categoryFeesMissing: boolean;
};

function client(): SupabaseClient {
  return createClient(supabaseUrl(), supabaseServiceKey(), { auth: { persistSession: false, autoRefreshToken: false } });
}

async function readPrices(): Promise<{ prices: ReturnType<typeof parseCategoryPrices>; missing: boolean }> {
  if (!supabaseConfigured()) return { prices: new Map(), missing: true };
  const { data, error } = await client().rpc("category_margin_prices");
  if (error) {
    if (error.code === "PGRST202" || error.code === "42883" || /category_margin_prices|schema cache|does not exist/i.test(error.message ?? "")) {
      return { prices: new Map(), missing: true };
    }
    throw new Error(error.message || "Gagal membaca harga jual.");
  }
  return { prices: parseCategoryPrices(data), missing: false };
}

/**
 * Active products that already have a category. HPP from the product master, SRP from the price list
 * (history price when there is no SRP), fees from the category (or the defaults).
 */
export async function categoryMarginData(): Promise<CategoryMarginData> {
  const [state, price] = await Promise.all([loadPriceListState(), readPrices()]);
  const products: CategoryMarginProduct[] = [];
  const categories = new Map<string, string>();
  for (const row of state.products) {
    if (!row.categoryId) continue;
    const categoryName = row.categoryName ?? "";
    categories.set(row.categoryId, categoryName);
    const found = price.prices.get(row.sku);
    products.push({
      sku: row.sku,
      name: row.name,
      categoryId: row.categoryId,
      categoryName,
      hpp: row.hpp,
      price: found?.price ?? null,
      priceMonth: found?.month ?? null,
      srp: row.srp,
      fees: row.fees,
      feeSource: row.feeSource,
    });
  }
  return {
    products,
    categories: [...categories.entries()].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name, "id")),
    pricesMissing: price.missing,
    settings: state.settings,
    srpMissing: state.tablesMissing,
    categoryFeesMissing: state.categoryFeesMissing,
  };
}
