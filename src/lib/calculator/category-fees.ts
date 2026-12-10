import { channelFeeFromDb, normalizeChannelFees, type ChannelFeeRow } from "@/lib/calculator/channel-fees";
import { CALCULATOR_CHANNELS, channelKey } from "@/lib/domain/profit-calculator";

/**
 * Biaya platform per kategori (AJ-32).
 * channel_fee_defaults is the template. A category can override any channel; a channel the category
 * does not override uses the default row. Products without a category use the defaults.
 */

export type FeeSource = "category" | "default";

export type CategoryFeeOverrides = Map<string, ChannelFeeRow[]>;

export type ResolvedFees = {
  fees: ChannelFeeRow[];
  /** Per standard channel name: where the numbers come from. */
  sources: Record<string, FeeSource>;
  /** True when at least one channel uses a category override. */
  overridden: boolean;
};

/** Override rows for one category, by channelKey. Unknown channel names are dropped. */
function overrideByKey(overrides: readonly ChannelFeeRow[] | undefined): Map<string, ChannelFeeRow> {
  const out = new Map<string, ChannelFeeRow>();
  for (const row of overrides ?? []) {
    const key = channelKey(row.channel);
    if (!key || out.has(key)) continue;
    out.set(key, row);
  }
  return out;
}

/** Every standard channel, in the standard order: the category row when there is one, else the default. */
export function resolveCategoryFees(defaults: readonly ChannelFeeRow[], overrides?: readonly ChannelFeeRow[]): ResolvedFees {
  const base = normalizeChannelFees(defaults).slice(0, CALCULATOR_CHANNELS.length);
  const byKey = overrideByKey(overrides);
  const sources: Record<string, FeeSource> = {};
  let overridden = false;
  const fees = base.map((row) => {
    const found = byKey.get(channelKey(row.channel));
    sources[row.channel] = found ? "category" : "default";
    if (!found) return row;
    overridden = true;
    return { ...found, channel: row.channel };
  });
  return { fees, sources, overridden };
}

/** Fees for one product: its category's overrides on top of the defaults, or the defaults alone. */
export function feesForCategory(categoryId: string | null | undefined, defaults: readonly ChannelFeeRow[], overrides: CategoryFeeOverrides): ResolvedFees {
  if (!categoryId) return resolveCategoryFees(defaults);
  return resolveCategoryFees(defaults, overrides.get(categoryId));
}

/** Database rows (snake_case) grouped by category_id. */
export function groupCategoryFeeRows(rows: readonly Record<string, unknown>[]): CategoryFeeOverrides {
  const out: CategoryFeeOverrides = new Map();
  for (const row of rows) {
    const categoryId = typeof row.category_id === "string" ? row.category_id : "";
    const fee = channelFeeFromDb(row);
    if (!categoryId || !fee) continue;
    const list = out.get(categoryId) ?? [];
    list.push(fee);
    out.set(categoryId, list);
  }
  return out;
}

export type CategoryFeeSave = {
  categoryId: string;
  /** Channels saved as category overrides. */
  fees: ChannelFeeRow[];
  /** Standard channels that follow the default again (override removed). */
  inherit: string[];
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function pct(value: unknown): number | null {
  if (value == null || value === "") return 0;
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) return null;
  return parsed;
}

/**
 * PUT body: { categoryId, channels: [{ channel, override: boolean, adminPct, paymentPct, servicePct, fixedPerOrder }] }.
 * Only the 7 standard channels. A channel with override false goes to inherit.
 * Returns an error message for anything invalid (negative numbers, percent over 100, unknown channel).
 */
export function parseCategoryFeeSave(body: unknown): CategoryFeeSave | { error: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { error: "Data biaya kategori tidak valid." };
  const row = body as Record<string, unknown>;
  const categoryId = typeof row.categoryId === "string" ? row.categoryId.trim() : "";
  if (!UUID.test(categoryId)) return { error: "Pilih kategori." };
  if (!Array.isArray(row.channels)) return { error: "Data biaya kategori tidak valid." };
  const standard = new Map(CALCULATOR_CHANNELS.map((name) => [channelKey(name), name as string]));
  const fees: ChannelFeeRow[] = [];
  const inherit: string[] = [];
  const seen = new Set<string>();
  for (const item of row.channels) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return { error: "Data biaya kategori tidak valid." };
    const entry = item as Record<string, unknown>;
    const name = standard.get(channelKey(typeof entry.channel === "string" ? entry.channel : ""));
    if (!name) return { error: "Channel tidak dikenal." };
    if (seen.has(name)) continue;
    seen.add(name);
    if (entry.override !== true) {
      inherit.push(name);
      continue;
    }
    const adminPct = pct(entry.adminPct);
    const paymentPct = pct(entry.paymentPct);
    const servicePct = pct(entry.servicePct);
    const fixedPerOrder = pct(entry.fixedPerOrder);
    if (adminPct == null || paymentPct == null || servicePct == null || fixedPerOrder == null) return { error: "Biaya " + name + " tidak boleh negatif." };
    if (adminPct > 100 || paymentPct > 100 || servicePct > 100) return { error: "Persen biaya " + name + " maksimal 100." };
    fees.push({ channel: name, adminPct, paymentPct, servicePct, fixedPerOrder });
  }
  return { categoryId, fees, inherit };
}

/**
 * True only when category_channel_fees itself is missing (0036 not applied).
 * A missing column or a check constraint must not look like that.
 */
export function isMissingCategoryFeeTable(error: { message?: string; code?: string } | null | undefined): boolean {
  if (!error) return false;
  const text = error.message ?? "";
  if (/column|constraint/i.test(text)) return false;
  if (/category_channel_fees/i.test(text) && /does not exist|could not find|schema cache/i.test(text)) return true;
  const code = error.code ?? "";
  if (code !== "42P01" && code !== "PGRST205") return false;
  return !text || /category_channel_fees/i.test(text);
}
