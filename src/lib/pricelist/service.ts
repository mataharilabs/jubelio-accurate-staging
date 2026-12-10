import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { feesForCategory } from "@/lib/calculator/category-fees";
import { readCategoryFees } from "@/lib/calculator/category-fee-service";
import { normalizeChannelFees } from "@/lib/calculator/channel-fees";
import { readSharedChannelFees } from "@/lib/calculator/channel-fee-service";
import { hppInclusive } from "@/lib/domain/phase3";
import type { ChannelFeeInput } from "@/lib/domain/profit-calculator";
import { AppError } from "@/lib/errors";
import { supabaseConfigured, supabaseServiceKey, supabaseUrl } from "@/lib/env";
import {
  defaultPriceListSettings,
  normalizePriceListSettings,
  type PriceListProduct,
  type PriceListSettings,
} from "@/lib/pricelist/pricing";
import { listCatalog, listProducts } from "@/lib/products/service";

const MIGRATION = "supabase/migrations/0035_aj31_price_list.sql";

function client(): SupabaseClient {
  if (!supabaseConfigured()) throw new AppError("Supabase belum dikonfigurasi.");
  return createClient(supabaseUrl(), supabaseServiceKey(), { auth: { persistSession: false, autoRefreshToken: false } });
}

function missingTable(error: { message?: string; code?: string } | null): boolean {
  const text = error?.message ?? "";
  return error?.code === "42P01" || error?.code === "PGRST205" || error?.code === "PGRST202" || error?.code === "42883"
    || /product_price_list|price_list_settings|price_list_order_prices|does not exist|schema cache/i.test(text);
}

export type PriceListState = {
  products: PriceListProduct[];
  brands: { id: string; name: string }[];
  categories: { id: string; name: string }[];
  settings: PriceListSettings;
  /** Default platform fees (channel_fee_defaults). Products carry their own resolved fees. */
  fees: ChannelFeeInput[];
  /** True when 0036 has not been applied: every product uses the default fees. */
  categoryFeesMissing: boolean;
  /** True when 0035 has not been applied: SRP and settings cannot be read or saved yet. */
  tablesMissing: boolean;
  /** True when 0034 has not been applied: margin fees are 0. */
  feesMissing: boolean;
};

async function readSrp(): Promise<{ map: Map<string, number>; missing: boolean }> {
  const map = new Map<string, number>();
  const pageSize = 1000;
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await client().from("product_price_list").select("sku, srp").order("sku").range(from, from + pageSize - 1);
    if (error) {
      if (missingTable(error)) return { map: new Map(), missing: true };
      throw new AppError(error.message || "Gagal membaca SRP.");
    }
    for (const row of data ?? []) {
      const srp = Number(row.srp);
      if (row.srp != null && Number.isFinite(srp) && srp > 0) map.set(String(row.sku), srp);
    }
    if ((data ?? []).length < pageSize) break;
  }
  return { map, missing: false };
}

/** Saved discounts and rounding, or the defaults. Read only. */
export async function loadPriceListSettings(): Promise<{ settings: PriceListSettings; missing: boolean }> {
  if (!supabaseConfigured()) return { settings: defaultPriceListSettings(), missing: true };
  return readSettings();
}

async function readSettings(): Promise<{ settings: PriceListSettings; missing: boolean }> {
  const { data, error } = await client().from("price_list_settings").select("discounts, rounding_step, rounding_mode, marketplace_fee").eq("id", 1).maybeSingle();
  if (error) {
    if (missingTable(error)) return { settings: defaultPriceListSettings(), missing: true };
    throw new AppError(error.message || "Gagal membaca pengaturan price list.");
  }
  if (!data) return { settings: defaultPriceListSettings(), missing: false };
  return {
    settings: normalizePriceListSettings({
      discounts: data.discounts,
      roundingStep: data.rounding_step,
      roundingMode: data.rounding_mode,
      marketplaceFee: data.marketplace_fee,
    }),
    missing: false,
  };
}

/** Every active product. HPP inkl. PPN from the product master, SRP from product_price_list. */
export async function loadPriceListState(): Promise<PriceListState> {
  const [rows, srp, settings, fees, categoryFees, brands, categories] = await Promise.all([
    listProducts({}),
    readSrp(),
    readSettings(),
    readSharedChannelFees().catch(() => ({ fees: normalizeChannelFees([]), missing: true })),
    readCategoryFees().catch(() => ({ overrides: new Map(), missing: true })),
    listCatalog("brands"),
    listCatalog("categories"),
  ]);
  const products: PriceListProduct[] = rows
    .filter((row) => row.active)
    .map((row) => {
      const resolved = feesForCategory(row.categoryId, fees.fees, categoryFees.overrides);
      return {
        sku: row.sku,
        name: row.name,
        brandId: row.brandId,
        brandName: row.brandName,
        categoryId: row.categoryId,
        categoryName: row.categoryName,
        hpp: row.hpp == null ? null : hppInclusive(row.hpp),
        srp: srp.map.get(row.sku) ?? null,
        fees: resolved.fees,
        feeSource: resolved.overridden ? "category" as const : "default" as const,
      };
    });
  return {
    products,
    brands: brands.filter((item) => item.active).map((item) => ({ id: item.id, name: item.name })),
    categories: categories.filter((item) => item.active).map((item) => ({ id: item.id, name: item.name })),
    settings: settings.settings,
    fees: fees.fees,
    tablesMissing: srp.missing || settings.missing,
    feesMissing: fees.missing,
    categoryFeesMissing: categoryFees.missing,
  };
}

export type SrpChange = { sku: string; srp: number | null };

export async function saveSrp(changes: readonly SrpChange[], actor: string): Promise<number> {
  const unique = new Map<string, number | null>();
  for (const change of changes) {
    const sku = change.sku.trim();
    if (!sku) continue;
    const srp = change.srp == null ? null : Number(change.srp);
    if (srp != null && (!Number.isFinite(srp) || srp < 0)) throw new AppError("SRP " + sku + " tidak valid.");
    unique.set(sku, srp == null || srp === 0 ? null : Math.round(srp * 100) / 100);
  }
  if (!unique.size) return 0;
  const stamp = new Date().toISOString();
  const rows = [...unique.entries()].map(([sku, srp]) => ({ sku, srp, updated_by: actor, updated_at: stamp }));
  for (let index = 0; index < rows.length; index += 500) {
    const { error } = await client().from("product_price_list").upsert(rows.slice(index, index + 500), { onConflict: "sku" });
    if (error) {
      if (missingTable(error)) throw new AppError("Jalankan " + MIGRATION + " di SQL Editor.");
      if (error.code === "23503") throw new AppError("Ada SKU yang tidak ada di master produk.");
      throw new AppError(error.message || "Gagal menyimpan SRP.");
    }
  }
  return rows.length;
}

export async function savePriceListSettings(input: unknown, actor: string): Promise<PriceListSettings> {
  const settings = normalizePriceListSettings(input);
  const { error } = await client().from("price_list_settings").upsert({
    id: 1,
    discounts: settings.discounts,
    rounding_step: settings.roundingStep,
    rounding_mode: settings.roundingMode,
    marketplace_fee: settings.marketplaceFee,
    updated_by: actor,
    updated_at: new Date().toISOString(),
  }, { onConflict: "id" });
  if (error) {
    if (missingTable(error)) throw new AppError("Jalankan " + MIGRATION + " di SQL Editor.");
    throw new AppError(error.message || "Gagal menyimpan pengaturan price list.");
  }
  return settings;
}

export type SrpSuggestion = { sku: string; price: number; month: string | null };

/** Suggested SRP from order history. Read only; the caller shows it, the user decides to save. */
export async function readSrpSuggestions(): Promise<{ suggestions: SrpSuggestion[]; missing: boolean }> {
  const { data, error } = await client().rpc("price_list_order_prices");
  if (error) {
    if (missingTable(error)) return { suggestions: [], missing: true };
    throw new AppError(error.message || "Gagal membaca harga dari riwayat.");
  }
  const suggestions: SrpSuggestion[] = [];
  for (const item of Array.isArray(data) ? data : []) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const price = Number(row.price);
    const sku = typeof row.sku === "string" ? row.sku : "";
    if (!sku || !Number.isFinite(price) || price <= 0) continue;
    suggestions.push({ sku, price, month: typeof row.month === "string" ? row.month.slice(0, 10) : null });
  }
  return { suggestions, missing: false };
}
