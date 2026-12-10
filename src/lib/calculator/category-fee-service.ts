import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  groupCategoryFeeRows,
  isMissingCategoryFeeTable,
  type CategoryFeeOverrides,
  type CategoryFeeSave,
} from "@/lib/calculator/category-fees";
import { AppError } from "@/lib/errors";
import { supabaseConfigured, supabaseServiceKey, supabaseUrl } from "@/lib/env";

const MIGRATION = "supabase/migrations/0036_aj32_category_fees.sql";

function client(): SupabaseClient {
  if (!supabaseConfigured()) throw new AppError("Supabase belum dikonfigurasi.");
  return createClient(supabaseUrl(), supabaseServiceKey(), { auth: { persistSession: false, autoRefreshToken: false } });
}

/** Every category override. Missing is true until 0036 is applied; every category then uses the defaults. */
export async function readCategoryFees(): Promise<{ overrides: CategoryFeeOverrides; missing: boolean }> {
  if (!supabaseConfigured()) return { overrides: new Map(), missing: true };
  const { data, error } = await client()
    .from("category_channel_fees")
    .select("category_id, channel, admin_pct, payment_pct, service_pct, fixed_per_order")
    .order("category_id");
  if (error) {
    if (isMissingCategoryFeeTable(error)) return { overrides: new Map(), missing: true };
    throw new AppError(error.message || "Gagal membaca biaya kategori.");
  }
  return { overrides: groupCategoryFeeRows((data ?? []) as Record<string, unknown>[]), missing: false };
}

export async function writeCategoryFees(save: CategoryFeeSave, actor: string): Promise<void> {
  const db = client();
  const { data: category, error: categoryError } = await db.from("categories").select("id").eq("id", save.categoryId).maybeSingle();
  if (categoryError) throw new AppError(categoryError.message || "Gagal membaca kategori.");
  if (!category) throw new AppError("Kategori tidak ditemukan.");
  const stamp = new Date().toISOString();
  if (save.fees.length) {
    const { error } = await db.from("category_channel_fees").upsert(
      save.fees.map((fee) => ({
        category_id: save.categoryId,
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
  if (save.inherit.length) {
    const { error } = await db.from("category_channel_fees").delete().eq("category_id", save.categoryId).in("channel", save.inherit);
    if (error) {
      if (isMissingCategoryFeeTable(error)) throw new AppError("Jalankan " + MIGRATION + " di SQL Editor.");
      throw new AppError(error.message || "Gagal mengembalikan biaya ke default.");
    }
  }
}
