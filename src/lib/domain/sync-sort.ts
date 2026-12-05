import { booksClosed } from "@/lib/domain/phase3";

/**
 * Sortable columns on the Sync Accurate queue.
 * First click is ascending for text and dates (Tgl Pesanan shows the earliest day first)
 * and descending for revenue. The second click flips. Default, with no sort param, stays day descending.
 * Checkbox and the Sync/Abaikan column are not in this list.
 */
export const SYNC_COLUMNS = [
  { id: "noPesanan", label: "No Pesanan", numeric: false },
  { id: "day", label: "Tgl Pesanan", numeric: false },
  { id: "store", label: "Toko", numeric: false },
  { id: "channel", label: "Channel", numeric: false },
  { id: "status", label: "Status", numeric: false },
  { id: "revenue", label: "Revenue Bersih", numeric: true },
  { id: "reason", label: "Alasan", numeric: false },
  { id: "closed", label: "Tutup buku", numeric: false },
  { id: "action", label: "Tindakan di Accurate", numeric: false },
  { id: "updatedAt", label: "Tgl Updated", numeric: false },
  { id: "syncedAt", label: "Tgl Synced", numeric: false },
] as const;

export type SyncSortField = (typeof SYNC_COLUMNS)[number]["id"];

const SORT_FIELDS = new Set<string>(SYNC_COLUMNS.map((column) => column.id));

export function isSyncSortField(field: string): field is SyncSortField {
  return SORT_FIELDS.has(field);
}

/** Unknown or empty values fall back to Tgl Pesanan, newest first. */
export function parseSyncSort(raw: string | null | undefined): { field: SyncSortField; desc: boolean } {
  const text = (raw ?? "").trim();
  if (!text) return { field: "day", desc: true };
  const desc = text.startsWith("-");
  const field = (desc ? text.slice(1) : text).split(",")[0];
  if (!isSyncSortField(field)) return { field: "day", desc: true };
  return { field, desc };
}

/** Empty string is the default: day descending. */
export function formatSyncSort(field: SyncSortField, desc: boolean): string {
  if (field === "day" && desc) return "";
  return desc ? `-${field}` : field;
}

export function normalizeSyncSort(raw: string | null | undefined): string {
  const parsed = parseSyncSort(raw);
  return formatSyncSort(parsed.field, parsed.desc);
}

export function toggleSyncSort(current: string, field: SyncSortField): string {
  const parsed = parseSyncSort(current);
  if (parsed.field === field) return formatSyncSort(field, !parsed.desc);
  const column = SYNC_COLUMNS.find((item) => item.id === field);
  return formatSyncSort(field, Boolean(column?.numeric));
}

/** Values the queue sorter and the SQL ORDER BY both understand. Blank text is null so it sorts last. */
export type SyncSortInput = {
  noPesanan: string;
  day: string;
  store: string;
  channel: string;
  status: string;
  revenue: number | null;
  reason: string;
  closed: boolean;
  action: string;
  updatedAt: string | null;
  syncedAt: string | null;
};

export function toSyncSortInput(row: {
  noPesanan: string;
  day: string;
  store: string;
  channel: string;
  status: string;
  revenue: number | null | undefined;
  reason: string;
  action: string;
  updatedAt?: string | null;
  syncedAt?: string | null;
}, ppnReportDate?: string | null): SyncSortInput {
  return {
    noPesanan: row.noPesanan,
    day: row.day,
    store: row.store,
    channel: row.channel,
    status: row.status,
    revenue: typeof row.revenue === "number" && Number.isFinite(row.revenue) ? row.revenue : null,
    reason: row.reason,
    closed: booksClosed(row.day, ppnReportDate),
    action: row.action,
    updatedAt: row.updatedAt ?? null,
    syncedAt: row.syncedAt ?? null,
  };
}

function textKey(value: string | null | undefined): string | null {
  const text = (value ?? "").trim();
  return text ? text : null;
}

/** Sort key for one column. Null means the value sorts last in both directions. */
export function syncSortKey(input: SyncSortInput, field: SyncSortField): string | number | boolean | null {
  switch (field) {
    case "noPesanan": return textKey(input.noPesanan);
    case "day": return textKey(input.day);
    case "store": return textKey(input.store);
    case "channel": return textKey(input.channel);
    case "status": return textKey(input.status);
    case "revenue": return input.revenue;
    case "reason": return textKey(input.reason);
    case "closed": return input.closed;
    case "action": return textKey(input.action);
    case "updatedAt": return textKey(input.updatedAt);
    case "syncedAt": return textKey(input.syncedAt);
    default: return null;
  }
}

function compareValues(av: string | number | boolean | null, bv: string | number | boolean | null, desc: boolean): number {
  if (av == null && bv == null) return 0;
  if (av == null) return 1;
  if (bv == null) return -1;
  const cmp = typeof av === "number" && typeof bv === "number"
    ? av - bv
    : typeof av === "boolean" && typeof bv === "boolean"
      ? Number(av) - Number(bv)
      : String(av).localeCompare(String(bv), "id");
  if (!cmp) return 0;
  return desc ? -cmp : cmp;
}

/** Nulls last on the chosen column, then noPesanan ascending. */
export function compareSyncInputs(a: SyncSortInput, b: SyncSortInput, field: SyncSortField, desc: boolean): number {
  const cmp = compareValues(syncSortKey(a, field), syncSortKey(b, field), desc);
  if (cmp) return cmp;
  return a.noPesanan.localeCompare(b.noPesanan, "id");
}
