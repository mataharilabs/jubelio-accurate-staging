import { channelFeeFromDb, type ChannelFeeRow } from "@/lib/calculator/channel-fees";
import { CALCULATOR_CHANNELS } from "@/lib/domain/profit-calculator";

/**
 * Biaya platform per kategori (AJ-32, AJ-33, AJ-34, AJ-39).
 * Fees live only on the category: one row per channel in category_channel_fees. Since AJ-34 the
 * channels come from the master channel penjualan (sales_channels): every active channel marked
 * "Ada biaya platform" can have a row. Before 0038 the list is the 7 standard channels.
 * There is no default template and (AJ-39) no zero fallback: a channel without a row is "Biaya platform
 * belum diisi" and has no margin, while the channels that do have a row still get one. Only a product
 * without a category has no fees at all.
 */

/** A channel that carries a platform fee. id is the sales_channels id (null before 0038). */
export type FeeChannel = { id?: string | null; name: string };

export const STANDARD_FEE_CHANNELS: readonly FeeChannel[] = CALCULATOR_CHANNELS.map((name) => ({ id: null, name }));

/** A saved fee row, linked to its master channel when 0038 is applied. */
export type CategoryFeeRow = ChannelFeeRow & { channelId?: string | null };

export type CategoryFeeRows = Map<string, CategoryFeeRow[]>;

/** Why a product has (or has no) fees. A category with some empty channels is still "ok": see CategoryFeeSet.missing. */
export type FeeStatus = "ok" | "noCategory";

export type CategoryFeeSet = {
  /** The saved rows of the fee channels, in channel order. A channel with no row is absent (never a zero row). */
  fees: CategoryFeeRow[];
  /** Fee channels that have no row ("Belum diisi"). */
  missing: string[];
  /** True when no fee channel is missing. Informational only: nothing treats an incomplete set as broken. */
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

/** The category's saved rows as the fee channels, in order, plus the channels without a row. Rows of other channels are dropped. */
export function categoryFeeSet(rows?: readonly CategoryFeeRow[], channels: readonly FeeChannel[] = STANDARD_FEE_CHANNELS): CategoryFeeSet {
  const missing: string[] = [];
  const fees: CategoryFeeRow[] = [];
  for (const channel of channels) {
    const found = findCategoryFee(rows, channel);
    if (!found) {
      missing.push(channel.name);
      continue;
    }
    fees.push({ ...found, channel: channel.name, channelId: channel.id ?? found.channelId ?? null });
  }
  return { fees, missing, complete: missing.length === 0 };
}

/** "Belum diisi: Blibli, Lazada" for the Kategori screens. Empty when every channel has a fee. */
export function missingFeeLabel(missing: readonly string[], total: number): string {
  if (!missing.length) return "";
  if (total > 0 && missing.length >= total) return "Belum diisi: semua channel";
  return "Belum diisi: " + missing.join(", ");
}

/**
 * Saved rows that no current fee channel claims: the channel was deleted (or no longer marked
 * "Ada biaya platform") in the master channel penjualan. Deleting a channel only hides it from the
 * Price List and Calculator; the row stays in category_channel_fees and the Kategori menu still shows it.
 */
export function orphanCategoryFees(rows: readonly CategoryFeeRow[] | undefined, channels: readonly FeeChannel[] = STANDARD_FEE_CHANNELS): CategoryFeeRow[] {
  return (rows ?? []).filter((row) => !channels.some((channel) => findCategoryFee([row], channel)));
}

/** Fee status of a product from its category id and every category's rows. Empty channels do not make a category "incomplete". */
export function feeStatusFor(
  categoryId: string | null | undefined,
  rows: CategoryFeeRows,
  channels: readonly FeeChannel[] = STANDARD_FEE_CHANNELS,
): { status: FeeStatus; set: CategoryFeeSet | null } {
  if (!categoryId) return { status: "noCategory", set: null };
  return { status: "ok", set: categoryFeeSet(rows.get(categoryId), channels) };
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

/** "blank" for an empty field (null, undefined, empty text), "invalid" for a negative or non-numeric one. A typed 0 is 0. */
function readField(value: unknown): number | "blank" | "invalid" {
  if (value == null || (typeof value === "string" && !value.trim())) return "blank";
  const parsed = typeof value === "number" ? value : Number(String(value).trim().replace(",", "."));
  if (!Number.isFinite(parsed) || parsed < 0) return "invalid";
  return parsed;
}

export type ParsedFeeSet = {
  ok: true;
  /** Channels with all four fields filled, to be saved. */
  fees: CategoryFeeRow[];
  /** Channels sent with all four fields empty: "Belum diisi". Nothing is saved for them (never a 0 row). */
  cleared: string[];
};

/**
 * The fee list of the category form. Per channel:
 *   - all four fields filled (0 counts as filled): saved as typed;
 *   - all four fields empty: "belum diisi", no row is written (empty is never saved as 0);
 *   - some filled, some empty: an Indonesian error, so a half-typed fee is never completed with 0.
 * A channel that is not in the list at all is left as it is. Returns an Indonesian error for an unknown
 * or duplicate channel, a negative or non-numeric number, or a percent over 100.
 */
export function parseFeeSet(raw: unknown, channels: readonly FeeChannel[] = STANDARD_FEE_CHANNELS): ParsedFeeSet | { ok: false; error: string } {
  if (!Array.isArray(raw)) return { ok: false, error: "Data biaya platform tidak valid." };
  const found = new Map<string, CategoryFeeRow>();
  const cleared: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return { ok: false, error: "Data biaya platform tidak valid." };
    const entry = item as Record<string, unknown>;
    const name = typeof entry.channel === "string" ? norm(entry.channel) : "";
    const channel = channels.find((option) => norm(option.name) === name);
    if (!channel) return { ok: false, error: "Channel biaya platform tidak dikenal." };
    if (seen.has(channel.name)) return { ok: false, error: "Channel " + channel.name + " terisi dua kali." };
    seen.add(channel.name);
    const values = [readField(entry.adminPct), readField(entry.paymentPct), readField(entry.servicePct), readField(entry.fixedPerOrder)];
    if (values.every((value) => value === "blank")) {
      cleared.push(channel.name);
      continue;
    }
    if (values.some((value) => value === "invalid")) return { ok: false, error: "Biaya " + channel.name + " harus berupa angka 0 atau lebih." };
    if (values.some((value) => value === "blank")) return { ok: false, error: "Biaya " + channel.name + " belum lengkap: isi semua kolom (isi 0 jika memang tanpa biaya) atau kosongkan semua kolomnya." };
    const [adminPct, paymentPct, servicePct, fixedPerOrder] = values as number[];
    if ((adminPct as number) > 100 || (paymentPct as number) > 100 || (servicePct as number) > 100) return { ok: false, error: "Persen biaya " + channel.name + " maksimal 100." };
    found.set(channel.name, { channel: channel.name, channelId: channel.id ?? null, adminPct: adminPct as number, paymentPct: paymentPct as number, servicePct: servicePct as number, fixedPerOrder: fixedPerOrder as number });
  }
  return { ok: true, fees: channels.filter((channel) => found.has(channel.name)).map((channel) => found.get(channel.name) as CategoryFeeRow), cleared };
}

/**
 * Emptying a channel that already has a saved row cannot be done without deleting that row, and
 * category_channel_fees has no deleted_at (no migration in AJ-39). The save is refused instead of silently
 * keeping the old numbers or turning them into 0. Null when nothing is blocked.
 */
export function clearedFeeError(existing: readonly CategoryFeeRow[] | undefined, cleared: readonly string[], channels: readonly FeeChannel[] = STANDARD_FEE_CHANNELS): string | null {
  const blocked = cleared.filter((name) => {
    const channel = channels.find((option) => norm(option.name) === norm(name));
    return channel ? findCategoryFee(existing, channel) != null : false;
  });
  if (!blocked.length) return null;
  return "Biaya " + blocked.join(", ") + " sudah tersimpan dan belum bisa dikosongkan lagi. Isi angkanya (0 jika memang tanpa biaya) atau kembalikan nilai sebelumnya.";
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
