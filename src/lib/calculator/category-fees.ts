import { channelFeeFromDb, type ChannelFeeRow } from "@/lib/calculator/channel-fees";
import { CALCULATOR_CHANNELS } from "@/lib/domain/profit-calculator";

/**
 * Biaya platform per kategori (AJ-32, AJ-33, AJ-34).
 * Fees live only on the category: one row per channel in category_channel_fees. Since AJ-34 the
 * channels come from the master channel penjualan (sales_channels): every active channel marked
 * "Ada biaya platform" needs a row. Before 0038 the list is the 7 standard channels.
 * There is no default template: a product without a category, or a category without a full set,
 * has no fees and no margin.
 */

/** A channel that carries a platform fee. id is the sales_channels id (null before 0038). */
export type FeeChannel = { id?: string | null; name: string };

export const STANDARD_FEE_CHANNELS: readonly FeeChannel[] = CALCULATOR_CHANNELS.map((name) => ({ id: null, name }));

/** A saved fee row, linked to its master channel when 0038 is applied. */
export type CategoryFeeRow = ChannelFeeRow & { channelId?: string | null };

export type CategoryFeeRows = Map<string, CategoryFeeRow[]>;

/** Why a product has (or has no) fees. */
export type FeeStatus = "ok" | "noCategory" | "incomplete";

export type CategoryFeeSet = {
  /** One row per fee channel, in channel order. A channel with no row is 0 here. */
  fees: CategoryFeeRow[];
  /** Fee channels that have no row. */
  missing: string[];
  complete: boolean;
};

function norm(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

/** The saved row of a channel: by channel id, else by name (rows saved before 0038). */
export function findCategoryFee(rows: readonly CategoryFeeRow[] | undefined, channel: FeeChannel): CategoryFeeRow | undefined {
  if (!rows?.length) return undefined;
  if (channel.id) {
    const byId = rows.find((row) => row.channelId === channel.id);
    if (byId) return byId;
  }
  const name = norm(channel.name);
  return rows.find((row) => norm(row.channel) === name && (!row.channelId || !channel.id || row.channelId === channel.id));
}

/** The category's rows as the fee channels, in order. Rows of other channels are dropped. */
export function categoryFeeSet(rows?: readonly CategoryFeeRow[], channels: readonly FeeChannel[] = STANDARD_FEE_CHANNELS): CategoryFeeSet {
  const missing: string[] = [];
  const fees = channels.map((channel): CategoryFeeRow => {
    const found = findCategoryFee(rows, channel);
    if (!found) {
      missing.push(channel.name);
      return { channel: channel.name, channelId: channel.id ?? null, adminPct: 0, paymentPct: 0, servicePct: 0, fixedPerOrder: 0 };
    }
    return { ...found, channel: channel.name, channelId: channel.id ?? found.channelId ?? null };
  });
  return { fees, missing, complete: missing.length === 0 };
}

/**
 * Saved rows that no current fee channel claims: the channel was deleted (or no longer marked
 * "Ada biaya platform") in the master channel penjualan. Deleting a channel only hides it from the
 * Price List and Calculator; the row stays in category_channel_fees and the Kategori menu still shows it.
 */
export function orphanCategoryFees(rows: readonly CategoryFeeRow[] | undefined, channels: readonly FeeChannel[] = STANDARD_FEE_CHANNELS): CategoryFeeRow[] {
  return (rows ?? []).filter((row) => !channels.some((channel) => findCategoryFee([row], channel)));
}

/** Fee status of a product from its category id and every category's rows. */
export function feeStatusFor(
  categoryId: string | null | undefined,
  rows: CategoryFeeRows,
  channels: readonly FeeChannel[] = STANDARD_FEE_CHANNELS,
): { status: FeeStatus; set: CategoryFeeSet | null } {
  if (!categoryId) return { status: "noCategory", set: null };
  const set = categoryFeeSet(rows.get(categoryId), channels);
  return { status: set.complete ? "ok" : "incomplete", set };
}

/** Database rows (snake_case) grouped by category_id. */
export function groupCategoryFeeRows(rows: readonly Record<string, unknown>[]): CategoryFeeRows {
  const out: CategoryFeeRows = new Map();
  for (const row of rows) {
    const categoryId = typeof row.category_id === "string" ? row.category_id : "";
    const fee = channelFeeFromDb(row);
    if (!categoryId || !fee) continue;
    const list = out.get(categoryId) ?? [];
    list.push({ ...fee, channelId: typeof row.channel_id === "string" && row.channel_id ? row.channel_id : null });
    out.set(categoryId, list);
  }
  return out;
}

function fieldValue(value: unknown): number | null {
  if (value == null || (typeof value === "string" && !value.trim())) return 0;
  const parsed = typeof value === "number" ? value : Number(String(value).trim().replace(",", "."));
  if (!Number.isFinite(parsed) || parsed < 0) return null;
  return parsed;
}

/**
 * The fee list of the category form: exactly the fee channels. A blank field is 0.
 * Returns an Indonesian error for a missing or unknown channel, a negative or non-numeric number,
 * or a percent over 100.
 */
export function parseFeeSet(raw: unknown, channels: readonly FeeChannel[] = STANDARD_FEE_CHANNELS): { ok: true; fees: CategoryFeeRow[] } | { ok: false; error: string } {
  if (!Array.isArray(raw)) return { ok: false, error: "Biaya platform harus diisi untuk " + channels.length + " channel." };
  const found = new Map<string, CategoryFeeRow>();
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return { ok: false, error: "Data biaya platform tidak valid." };
    const entry = item as Record<string, unknown>;
    const name = typeof entry.channel === "string" ? norm(entry.channel) : "";
    const channel = channels.find((option) => norm(option.name) === name);
    if (!channel) return { ok: false, error: "Channel biaya platform tidak dikenal." };
    if (found.has(channel.name)) return { ok: false, error: "Channel " + channel.name + " terisi dua kali." };
    const adminPct = fieldValue(entry.adminPct);
    const paymentPct = fieldValue(entry.paymentPct);
    const servicePct = fieldValue(entry.servicePct);
    const fixedPerOrder = fieldValue(entry.fixedPerOrder);
    if (adminPct == null || paymentPct == null || servicePct == null || fixedPerOrder == null) return { ok: false, error: "Biaya " + channel.name + " harus berupa angka 0 atau lebih." };
    if (adminPct > 100 || paymentPct > 100 || servicePct > 100) return { ok: false, error: "Persen biaya " + channel.name + " maksimal 100." };
    found.set(channel.name, { channel: channel.name, channelId: channel.id ?? null, adminPct, paymentPct, servicePct, fixedPerOrder });
  }
  const lacking = channels.filter((channel) => !found.has(channel.name)).map((channel) => channel.name);
  if (lacking.length) return { ok: false, error: "Biaya platform belum lengkap: " + lacking.join(", ") + "." };
  return { ok: true, fees: channels.map((channel) => found.get(channel.name) as CategoryFeeRow) };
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
