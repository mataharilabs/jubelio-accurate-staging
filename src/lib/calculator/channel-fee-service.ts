import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { channelFeeFromDb, isMissingChannelFeeTable, normalizeChannelFees, type ChannelFeeRow } from "@/lib/calculator/channel-fees";
import { CALCULATOR_CHANNELS } from "@/lib/domain/profit-calculator";
import { AppError } from "@/lib/errors";
import { supabaseConfigured, supabaseServiceKey, supabaseUrl } from "@/lib/env";

const MIGRATION = "supabase/migrations/0034_aj30_channel_fees_category_margin.sql";

function client(): SupabaseClient {
  if (!supabaseConfigured()) throw new AppError("Supabase belum dikonfigurasi.");
  return createClient(supabaseUrl(), supabaseServiceKey(), { auth: { persistSession: false, autoRefreshToken: false } });
}

export type SharedChannelFees = { fees: ChannelFeeRow[]; /** True when the migration has not been applied yet. Fees are 0. */ missing: boolean };

export async function readSharedChannelFees(): Promise<SharedChannelFees> {
  const { data, error } = await client().from("channel_fee_defaults").select("channel, admin_pct, payment_pct, service_pct, fixed_per_order");
  if (error) {
    if (isMissingChannelFeeTable(error)) return { fees: normalizeChannelFees([]), missing: true };
    throw new AppError(error.message || "Gagal membaca biaya platform.");
  }
  const rows = (data ?? []).flatMap((row) => {
    const fee = channelFeeFromDb(row as Record<string, unknown>);
    return fee ? [fee] : [];
  });
  return { fees: normalizeChannelFees(rows), missing: false };
}

export async function writeSharedChannelFees(input: unknown, actor: string): Promise<ChannelFeeRow[]> {
  // Only the standard channels are platform fees (AJ-32: Internal and Offline rows are Calculator-only).
  const fees = normalizeChannelFees(input).slice(0, CALCULATOR_CHANNELS.length);
  const stamp = new Date().toISOString();
  const { error } = await client().from("channel_fee_defaults").upsert(
    fees.map((fee) => ({
      channel: fee.channel,
      admin_pct: fee.adminPct,
      payment_pct: fee.paymentPct,
      service_pct: fee.servicePct,
      fixed_per_order: fee.fixedPerOrder,
      updated_by: actor,
      updated_at: stamp,
    })),
    { onConflict: "channel" },
  );
  if (error) {
    if (isMissingChannelFeeTable(error)) throw new AppError("Jalankan " + MIGRATION + " di SQL Editor.");
    throw new AppError(error.message || "Gagal menyimpan biaya platform.");
  }
  return fees;
}
