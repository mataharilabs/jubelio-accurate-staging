import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  groupCategoryFeeRows,
  isMissingCategoryFeeTable,
  type CategoryFeeRows,
} from "@/lib/calculator/category-fees";
import type { ChannelFeeRow } from "@/lib/calculator/channel-fees";
import { AppError } from "@/lib/errors";
import { supabaseConfigured, supabaseServiceKey, supabaseUrl } from "@/lib/env";

const MIGRATION = "supabase/migrations/0036_aj32_category_fees.sql";

function client(): SupabaseClient {
  if (!supabaseConfigured()) throw new AppError("Supabase belum dikonfigurasi.");
  return createClient(supabaseUrl(), supabaseServiceKey(), { auth: { persistSession: false, autoRefreshToken: false } });
}

/** Every category's fee rows. Missing is true until 0036 is applied; no category has fees then. */
export async function readCategoryFees(): Promise<{ rows: CategoryFeeRows; missing: boolean }> {
  if (!supabaseConfigured()) return { rows: new Map(), missing: true };
  const { data, error } = await client()
    .from("category_channel_fees")
    .select("category_id, channel, admin_pct, payment_pct, service_pct, fixed_per_order")
    .order("category_id");
  if (error) {
    if (isMissingCategoryFeeTable(error)) return { rows: new Map(), missing: true };
    throw new AppError(error.message || "Gagal membaca biaya kategori.");
  }
  return { rows: groupCategoryFeeRows((data ?? []) as Record<string, unknown>[]), missing: false };
}

/** Save the full fee set (7 channels) of one category. */
export async function writeCategoryFeeSet(categoryId: string, fees: readonly ChannelFeeRow[], actor: string): Promise<void> {
  const stamp = new Date().toISOString();
  const { error } = await client().from("category_channel_fees").upsert(
    fees.map((fee) => ({
      category_id: categoryId,
      channel: fee.channel,
      admin_pct: fee.adminPct,
      payment_pct: fee.paymentPct,
      service_pct: fee.servicePct,
      fixed_per_order: fee.fixedPerOrder,
      updated_by: actor,
      updated_at: stamp,
    })),
    { onConflict: "category_id,channel" },
  );
  if (error) {
    if (isMissingCategoryFeeTable(error)) throw new AppError("Jalankan " + MIGRATION + " di SQL Editor.");
    throw new AppError(error.message || "Gagal menyimpan biaya kategori.");
  }
}
