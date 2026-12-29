import { clampPageSize } from "@/lib/page-size";

export type SyncLogRow = { at: string; actor: string | null; action: string; noPesanan: string; note: string };

export type SyncLogQuery = {
  page: number;
  pageSize: number;
  q?: string;
  action?: string;
  from?: string;
  to?: string;
};

export type SyncLogPage = {
  log: SyncLogRow[];
  total: number;
  page: number;
  pageSize: number;
  lastSync: { at: string; actor: string | null } | null;
};

export const SYNC_LOG_PREVIEW = 5;
export const SYNC_LOG_ACTIONS = ["sync", "ignore", "blocked"] as const;

export function isCustomerLog(note: string): boolean {
  return note.startsWith("Pelanggan") || note.startsWith("Nama pembeli");
}

export function syncLogActionLabel(entry: Pick<SyncLogRow, "action" | "note">): string {
  if (isCustomerLog(entry.note)) return "Pelanggan";
  if (entry.action === "ignore") return "Abaikan Sync";
  if (entry.action === "sync") return "Sync ke Accurate";
  return "Ditahan";
}

export function lastSyncFrom(rows: SyncLogRow[]): { at: string; actor: string | null } | null {
  const last = rows.find((entry) => entry.action === "sync" && !isCustomerLog(entry.note));
  return last ? { at: last.at, actor: last.actor } : null;
}

export function parseSyncLogQuery(params: URLSearchParams): SyncLogQuery & { preview: boolean } {
  const preview = params.has("limit") && !params.has("page") && !params.has("pageSize");
  const rawLimit = Number(params.get("limit") ?? SYNC_LOG_PREVIEW) || SYNC_LOG_PREVIEW;
  const pageSize = preview ? Math.min(20, Math.max(1, rawLimit)) : clampPageSize(params.get("pageSize"), 25);
  const action = (params.get("action") ?? "").trim();
  return {
    preview,
    page: preview ? 0 : Math.max(0, Number(params.get("page") ?? 0) || 0),
    pageSize,
    q: (params.get("q") ?? "").trim(),
    action: (SYNC_LOG_ACTIONS as readonly string[]).includes(action) ? action : "",
    from: (params.get("from") ?? "").trim(),
    to: (params.get("to") ?? "").trim(),
  };
}

export function matchesSyncLog(row: SyncLogRow, query: Pick<SyncLogQuery, "q" | "action">): boolean {
  const q = (query.q ?? "").trim().toLowerCase();
  if (q && !row.noPesanan.toLowerCase().includes(q)) return false;
  if (query.action && row.action !== query.action) return false;
  return true;
}

/** In-memory page for the local store. Newest first, then slice. */
export function pageSyncLog(rows: SyncLogRow[], query: SyncLogQuery): Omit<SyncLogPage, "lastSync"> {
  const filtered = rows.filter((row) => matchesSyncLog(row, query));
  const pageSize = Math.max(1, query.pageSize);
  const page = Math.max(0, query.page);
  const start = page * pageSize;
  return {
    log: filtered.slice(start, start + pageSize),
    total: filtered.length,
    page,
    pageSize,
  };
}

export function ignoreConfirmTitle(nos: string[]): string {
  if (nos.length === 1) return `Abaikan pesanan ${nos[0]}?`;
  return `Abaikan ${nos.length} pesanan?`;
}

export function ignoreConfirmBody(): string {
  return "Pesanan keluar dari antrean Sinkron Accurate. Tgl Synced diisi dan tidak ada data yang dikirim ke Accurate. Jika data pesanan berubah lagi, pesanan dapat muncul kembali di antrean.";
}

export function ignoreConfirmNumbers(nos: string[], shown = 8): string {
  if (nos.length <= shown) return nos.join(", ");
  return `${nos.slice(0, shown).join(", ")} dan ${nos.length - shown} lainnya`;
}

export function escapeIlike(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_");
}
