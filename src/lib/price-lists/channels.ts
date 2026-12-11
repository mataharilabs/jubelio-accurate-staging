import { AppError } from "@/lib/errors";
import type { SalesChannel } from "@/lib/price-lists/model";

/** Master channel penjualan rules (AJ-34): unique names and the Up/Down order. Pure. */

export function cleanChannelName(name: string): string {
  return name.trim().replace(/\s+/g, " ");
}

/** Unique name ignoring case and spaces. A name held by a deleted channel points to Pulihkan. */
export function checkChannelName(rows: readonly Pick<SalesChannel, "id" | "name" | "active">[], name: string, selfId?: string | null): string {
  const clean = cleanChannelName(name);
  if (!clean) throw new AppError("Nama channel wajib diisi.");
  if (clean.length > 80) throw new AppError("Nama channel maksimal 80 karakter.");
  const other = rows.find((row) => row.id !== selfId && cleanChannelName(row.name).toLowerCase() === clean.toLowerCase());
  if (other) {
    throw new AppError(other.active
      ? "Channel \"" + clean + "\" sudah ada."
      : "Channel \"" + clean + "\" sudah ada tetapi dihapus. Pulihkan dari daftar channel yang dihapus.");
  }
  return clean;
}

/** Channels in display order: sort_order, then name. */
export function orderChannels<T extends Pick<SalesChannel, "sortOrder" | "name">>(rows: readonly T[]): T[] {
  return rows.slice().sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, "id"));
}

/**
 * Move one active channel up or down among the active channels. Returns the new sort_order of every
 * active channel whose order changed (10, 20, 30 ...). Empty when it cannot move.
 */
export function moveChannel(rows: readonly SalesChannel[], id: string, direction: "up" | "down"): { id: string; sortOrder: number }[] {
  const active = orderChannels(rows.filter((row) => row.active));
  const index = active.findIndex((row) => row.id === id);
  if (index < 0) throw new AppError("Channel tidak ditemukan atau sudah dihapus.", 404);
  const target = direction === "up" ? index - 1 : index + 1;
  if (target < 0 || target >= active.length) return [];
  const next = active.slice();
  [next[index], next[target]] = [next[target] as SalesChannel, next[index] as SalesChannel];
  return next
    .map((row, at) => ({ id: row.id, sortOrder: (at + 1) * 10, before: row.sortOrder }))
    .filter((row) => row.sortOrder !== row.before)
    .map(({ id: rowId, sortOrder }) => ({ id: rowId, sortOrder }));
}

/** sort_order for a new channel: after the last one. */
export function nextSortOrder(rows: readonly Pick<SalesChannel, "sortOrder">[]): number {
  return rows.reduce((max, row) => Math.max(max, row.sortOrder), 0) + 10;
}
