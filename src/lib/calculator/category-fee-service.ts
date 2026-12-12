import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  groupCategoryFeeRows,
  isMissingCategoryFeeTable,
  type CategoryFeeRow,
  type CategoryFeeRows,
} from "@/lib/calculator/category-fees";
import { AppError } from "@/lib/errors";
import { supabaseConfigured, supabaseServiceKey, supabaseUrl } from "@/lib/env";

const MIGRATION = "supabase/migrations/0036_aj32_category_fees.sql";

function client(): SupabaseClient {
  if (!supabaseConfigured()) throw new AppError("Supabase belum dikonfigurasi.");
  return createClient(supabaseUrl(), supabaseServiceKey(), { auth: { persistSession: false, autoRefreshToken: false } });
}

function isMissingColumn(error: { message?: string } | null | undefined): boolean {
  return /channel_id/i.test(error?.message ?? "") && /column|schema cache/i.test(error?.message ?? "");
}

/** Every category's fee rows. Missing is true until 0036 is applied; no category has fees then. */
export async function readCategoryFees(): Promise<{ rows: CategoryFeeRows; missing: boolean }> {
  if (!supabaseConfigured()) return { rows: new Map(), missing: true };
  const read = (columns: string) => client().from("category_channel_fees").select(columns).order("category_id");
  let { data, error } = await read("category_id, channel, channel_id, admin_pct, payment_pct, service_pct, fixed_per_order");
  // channel_id comes with 0038.
  if (error && isMissingColumn(error)) ({ data, error } = await read("category_id, channel, admin_pct, payment_pct, service_pct, fixed_per_order"));
  if (error) {
    if (isMissingCategoryFeeTable(error)) return { rows: new Map(), missing: true };
    throw new AppError(error.message || "Gagal membaca biaya kategori.");
  }
  return { rows: groupCategoryFeeRows((data ?? []) as unknown as Record<string, unknown>[]), missing: false };
}

/**
 * Save the filled fee rows of one category (AJ-39). Upsert only: a channel that is not in `fees` (left empty,
 * or not touched by the form) keeps whatever row it has and never gets a 0 row.
 */
export async function writeCategoryFeeSet(categoryId: string, fees: readonly CategoryFeeRow[], actor: string): Promise<void> {
  if (!fees.length) return;
  const stamp = new Date().toISOString();
  const rows = fees.map((fee) => ({
    category_id: categoryId,
    channel: fee.channel,
    ...(fee.channelId ? { channel_id: fee.channelId } : {}),
    admin_pct: fee.adminPct,
    payment_pct: fee.paymentPct,
    service_pct: fee.servicePct,
    fixed_per_order: fee.fixedPerOrder,
    updated_by: actor,
    updated_at: stamp,
  }));
  let { error } = await client().from("category_channel_fees").upsert(rows, { onConflict: "category_id,channel" });
  if (error && isMissingColumn(error)) {
    ({ error } = await client().from("category_channel_fees").upsert(rows.map(({ category_id, channel, admin_pct, payment_pct, service_pct, fixed_per_order, updated_by, updated_at }) => ({ category_id, channel, admin_pct, payment_pct, service_pct, fixed_per_order, updated_by, updated_at })), { onConflict: "category_id,channel" }));
  }
  if (error) {
    if (isMissingCategoryFeeTable(error)) throw new AppError("Jalankan " + MIGRATION + " di SQL Editor.");
    throw new AppError(error.message || "Gagal menyimpan biaya kategori.");
  }
}
