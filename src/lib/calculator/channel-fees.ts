import {
  CALCULATOR_CHANNELS,
  channelKey,
  type ChannelFeeInput,
} from "@/lib/domain/profit-calculator";

/**
 * Shared "Biaya platform per channel". One list, read by Calculator (as the starting
 * values of a new simulation) and by Kategori (as the only fee source there).
 * Stored in public.channel_fee_defaults, one row per channel. A channel with no row is 0.
 */

export type ChannelFeeRow = ChannelFeeInput;

function nonneg(value: unknown): number {
  const parsed = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : 0;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

export function zeroChannelFees(): ChannelFeeRow[] {
  return CALCULATOR_CHANNELS.map((channel) => ({ channel, adminPct: 0, paymentPct: 0, servicePct: 0, fixedPerOrder: 0 }));
}

/**
 * Always returns every standard channel (Shopee ... Website) in the standard order,
 * with unknown or missing values as 0. Rows for other channel names are kept after them.
 * Rows are matched by channelKey, so "Jubelio POS" fills POS.
 */
export function normalizeChannelFees(raw: unknown): ChannelFeeRow[] {
  const list = Array.isArray(raw) ? raw : [];
  const byKey = new Map<string, ChannelFeeRow>();
  const extras: ChannelFeeRow[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const name = typeof row.channel === "string" ? row.channel.trim() : "";
    if (!name) continue;
    const key = channelKey(name);
    if (!key || byKey.has(key)) continue;
    const fee: ChannelFeeRow = {
      channel: name,
      adminPct: nonneg(row.adminPct),
      paymentPct: nonneg(row.paymentPct),
      servicePct: nonneg(row.servicePct),
      fixedPerOrder: nonneg(row.fixedPerOrder),
    };
    byKey.set(key, fee);
  }
  const out = zeroChannelFees().map((base) => {
    const key = channelKey(base.channel);
    const found = byKey.get(key);
    byKey.delete(key);
    return found ? { ...found, channel: base.channel } : base;
  });
  for (const rest of byKey.values()) extras.push(rest);
  return [...out, ...extras];
}

export function channelFeesAreZero(rows: readonly ChannelFeeRow[]): boolean {
  return rows.every((row) => !(row.adminPct > 0 || row.paymentPct > 0 || row.servicePct > 0 || row.fixedPerOrder > 0));
}

/** PUT body for shared fees. Null when the JSON is missing, not an object, or fees is not an array of objects. */
export function channelFeePayload(body: unknown): unknown[] | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const fees = (body as { fees?: unknown }).fees;
  if (!Array.isArray(fees)) return null;
  if (fees.some((row) => !row || typeof row !== "object" || Array.isArray(row))) return null;
  return fees;
}

/**
 * True only when channel_fee_defaults itself is missing (unapplied migration).
 * A missing column, check constraint, or another relation must not look like that.
 */
export function isMissingChannelFeeTable(error: { message?: string; code?: string } | null | undefined): boolean {
  if (!error) return false;
  const text = error.message ?? "";
  if (/column|constraint/i.test(text)) return false;
  if (/relation ["'](?:public\.)?channel_fee_defaults["'] does not exist/i.test(text)) return true;
  if (/could not find the table ['"](?:public\.)?channel_fee_defaults['"]/i.test(text)) return true;
  const code = error.code ?? "";
  if (code !== "42P01" && code !== "PGRST205") return false;
  if (!text) return true;
  return /channel_fee_defaults/i.test(text);
}

/** Database row (snake_case) to the shared fee shape. */
export function channelFeeFromDb(row: Record<string, unknown>): ChannelFeeRow | null {
  const name = typeof row.channel === "string" ? row.channel.trim() : "";
  if (!name) return null;
  return {
    channel: name,
    adminPct: nonneg(row.admin_pct),
    paymentPct: nonneg(row.payment_pct),
    servicePct: nonneg(row.service_pct),
    fixedPerOrder: nonneg(row.fixed_per_order),
  };
}
