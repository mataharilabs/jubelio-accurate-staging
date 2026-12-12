import type { OrderVersion } from "@/lib/db/types";

/** Accurate HPP is DPP. Dashboards use HPP including PPN. */
export const HPP_PPN_FACTOR = 1.11;

export type DataStatus = "active" | "deleted";
export type ReturnCase = 1 | 2 | 3;

export function hppInclusive(dpp: number | null | undefined): number {
  if (dpp == null || !Number.isFinite(dpp)) return 0;
  return Math.round(dpp * HPP_PPN_FACTOR);
}

export function hppIsPending(unitCost: number | null | undefined): boolean {
  return unitCost == null || !Number.isFinite(unitCost);
}

export function wibDate(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

export function shiftDay(day: string, delta: number): string {
  const stamp = new Date(`${day}T00:00:00Z`);
  stamp.setUTCDate(stamp.getUTCDate() + delta);
  return stamp.toISOString().slice(0, 10);
}

export function yesterdayWib(now = new Date()): string {
  return shiftDay(wibDate(now), -1);
}

/** Default dashboard window: the 1st of the current WIB month through today. */
export function currentMonthRange(today = wibDate()): { from: string; to: string } {
  return { from: `${today.slice(0, 7)}-01`, to: today };
}

export function previousMonthRange(today = wibDate()): { from: string; to: string } {
  const [year, month] = today.split("-").map(Number);
  const start = new Date(Date.UTC(year, month - 2, 1));
  const end = new Date(Date.UTC(year, month - 1, 0));
  const iso = (stamp: Date) => stamp.toISOString().slice(0, 10);
  return { from: iso(start), to: iso(end) };
}

/** Same-length window immediately before the chosen period. */
export function previousEqualWindow(from: string, to: string): { from: string; to: string } {
  const start = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`);
  const days = Math.max(1, Math.round((end - start) / 86400000) + 1);
  const prevEnd = start - 86400000;
  const prevStart = prevEnd - (days - 1) * 86400000;
  const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  return { from: iso(prevStart), to: iso(prevEnd) };
}

export function lastNDays(days: number, today = wibDate()): { from: string; to: string } {
  return { from: shiftDay(today, -(days - 1)), to: today };
}

/** Status-only changes keep Tgl Updated. Returned/Canceled and any other change refresh it. */
export function shouldRefreshContentUpdated(changes: { field: string }[], nextStatus: string): boolean {
  if (!changes.length) return false;
  const statusOnly = changes.every((change) => change.field === "header.status");
  if (!statusOnly) return true;
  const status = nextStatus.trim().toUpperCase();
  return status === "RETURNED" || status === "CANCELED" || status === "CANCELLED" || status === "CANCEL";
}

export function lossParentNo(noPesanan: string): string | null {
  return /-R$/i.test(noPesanan) ? noPesanan.replace(/-R$/i, "") : null;
}

export function isLossSiblingOrder(input: { noPesanan: string; channel: string; storeName: string }): boolean {
  return Boolean(lossParentNo(input.noPesanan)) && /internal/i.test(input.channel) && /barang hilang/i.test(input.storeName);
}

export function carryOrderMeta(previous: OrderVersion | null, next: OrderVersion, changes: { field: string }[]): void {
  const loss = isLossSiblingOrder(next);
  next.lossSibling = loss;
  next.parentNoPesanan = previous?.parentNoPesanan || lossParentNo(next.noPesanan);
  next.dataStatus = previous?.dataStatus ?? "active";
  const returned = next.status.trim().toUpperCase() === "RETURNED";
  next.returnCase = returned ? (previous?.returnCase ?? next.returnCase ?? null) : null;
  if (!previous) {
    next.contentUpdatedAt = next.createdAt;
    return;
  }
  next.contentUpdatedAt = shouldRefreshContentUpdated(changes, next.status)
    ? next.createdAt
    : (previous.contentUpdatedAt || previous.createdAt);
}

export function booksClosed(orderDay: string, ppnReportDate: string | null | undefined): boolean {
  if (!ppnReportDate || !orderDay) return false;
  return orderDay.slice(0, 10) <= ppnReportDate.slice(0, 10);
}

export function canSoftDeleteOrder(input: { synced: boolean }): { ok: boolean; reason?: string } {
  if (input.synced) {
    return {
      ok: false,
      reason: "Pesanan yang sudah sync ke Accurate tidak bisa dihapus. Ubah status ke CANCELED atau RETURNED, lalu sync.",
    };
  }
  return { ok: true };
}

export type AccurateIntentLabel =
  | "Buat penjualan"
  | "Buat penjualan (Barang Hilang)"
  | "Ubah penjualan"
  | "Hapus penjualan"
  | "Buat Retur penjualan"
  | "Tidak diproses otomatis"
  | "Tidak dikirim (cancel sebelum sync)"
  | "Tidak dikirim (retur sebelum sync)";

/**
 * What Sync does in Accurate for one queue row.
 * Cancel: before tutup buku delete the invoice; after tutup buku only Abaikan (block).
 * Retur: before tutup buku delete the invoice; after tutup buku create a Sales Return.
 * Cancel/retur ignore everSynced: whether the invoice exists is checked in Accurate at sync time.
 * The "Tidak dikirim" labels stay in the type for old rows but are no longer produced.
 */
export function accurateIntent(input: {
  status: string;
  everSynced: boolean;
  orderDay: string;
  ppnReportDate?: string | null;
  lossSibling?: boolean;
}): { label: AccurateIntentLabel; send: boolean; block: boolean } {
  const status = input.status.trim().toUpperCase();
  const closed = booksClosed(input.orderDay, input.ppnReportDate);
  const cancel = status === "CANCELED" || status === "CANCELLED" || status === "CANCEL";
  const returned = status === "RETURNED";
  // AJ-35: cancel/retur no longer depend on everSynced. Invoices are also created outside the app
  // (Finance, manual mark Okt-Nov), so the executor looks the invoice up in Accurate first and marks
  // "Tidak ada faktur di Accurate" when it is missing.
  if (cancel && closed) return { label: "Tidak diproses otomatis", send: false, block: true };
  if (cancel) return { label: "Hapus penjualan", send: false, block: false };
  if (returned && closed) return { label: "Buat Retur penjualan", send: false, block: false };
  if (returned) return { label: "Hapus penjualan", send: false, block: false };
  if (!input.everSynced && input.lossSibling) return { label: "Buat penjualan (Barang Hilang)", send: true, block: false };
  if (!input.everSynced) return { label: "Buat penjualan", send: true, block: false };
  return { label: "Ubah penjualan", send: true, block: false };
}

/** Active orders whose content is newer than the last sync stamp, including never-synced orders. */
export function needsAccurateSync(input: {
  dataStatus?: string | null;
  contentUpdatedAt?: string | null;
  syncedAt?: string | null;
}): boolean {
  if (input.dataStatus === "deleted") return false;
  if (!input.syncedAt) return true;
  if (!input.contentUpdatedAt) return false;
  return input.contentUpdatedAt > input.syncedAt;
}

export const SYNC_FAILED_REASON = "Gagal sync";

const SYNC_SUCCESS = new Set(["berhasil", "tersinkron"]);
const SYNC_FAILURE = new Set(["gagal"]);

export type SyncAttempt = {
  at: string;
  status: string;
  error?: string | null;
  versionId?: string | null;
};

function attemptTime(value: string): number {
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * Latest failed attempt for this version, until a later success.
 * sync_batch_items are matched on version id. order_syncs has no version, so only
 * attempts at or after this version was created are counted.
 */
export function syncFailureForVersion(input: {
  versionId: string;
  versionCreatedAt?: string | null;
  batchItems: SyncAttempt[];
  orderSyncs?: SyncAttempt[];
}): string | null {
  const createdAt = attemptTime(input.versionCreatedAt ?? "");
  const fromBatch = input.batchItems.filter((item) => item.versionId === input.versionId);
  const fromLegacy = (input.orderSyncs ?? []).filter((item) => !createdAt || attemptTime(item.at) >= createdAt);
  const attempts = [...fromBatch, ...fromLegacy]
    .filter((item) => SYNC_SUCCESS.has(item.status) || SYNC_FAILURE.has(item.status))
    .sort((a, b) => attemptTime(b.at) - attemptTime(a.at));
  const latest = attempts[0];
  if (!latest || !SYNC_FAILURE.has(latest.status)) return null;
  return latest.error?.trim() || "Sync gagal.";
}

export function syncReason(category: string, everSynced: boolean, failed = false): string {
  if (failed) return SYNC_FAILED_REASON;
  if (!everSynced || category === "Baru") return "Belum pernah sync";
  if (category === "Returned") return "Status jadi RETURNED";
  if (category === "Batal") return "Status jadi CANCELED";
  if (category === "Berubah") return "Data berubah";
  return category;
}

export function inSyncQueue(input: {
  dataStatus?: string | null;
  category: string;
  contentUpdatedAt?: string | null;
  syncedAt?: string | null;
  ignored?: boolean;
}): boolean {
  if (input.dataStatus === "deleted") return false;
  if (input.ignored) return false;
  if (input.category === "Status saja" || input.category === "Sama") return false;
  if (input.contentUpdatedAt && input.syncedAt && input.contentUpdatedAt <= input.syncedAt) return false;
  return input.category === "Baru" || input.category === "Berubah" || input.category === "Returned" || input.category === "Batal";
}

export function isMappingPending(row: { mappedAt?: string | null; needsReview?: boolean; official?: string; channel?: string; store?: string }): boolean {
  if (typeof row.mappedAt === "string" && row.mappedAt) return false;
  if (row.mappedAt === null) return true;
  if (row.needsReview) return true;
  if ("official" in row) return !String(row.official ?? "").trim();
  return !String(row.channel ?? "").trim() || !String(row.store ?? "").trim();
}

/** A weight saved before the column existed counts as decided. An explicit empty date is pending. */
export function isBundlePending(row: { confirmedAt?: string | null }): boolean {
  if (typeof row.confirmedAt === "string" && row.confirmedAt) return false;
  return row.confirmedAt === null;
}

export const RETURN_CASE_LABELS: Record<ReturnCase, string> = {
  1: "Case 1 · semua barang kembali",
  2: "Case 2 · sebagian barang tidak kembali",
  3: "Case 3 · tidak ada barang yang kembali",
};

export const RETURN_CASE_REQUIRED = "Retur Case belum dipilih. Pilih Case 1, 2, atau 3 di kolom Status, lalu sync lagi.";

export function isReturnedStatus(status: string | null | undefined): boolean {
  return (status ?? "").trim().toUpperCase() === "RETURNED";
}

export function isCancelStatus(status: string | null | undefined): boolean {
  const value = (status ?? "").trim().toUpperCase();
  return value === "CANCELED" || value === "CANCELLED" || value === "CANCEL";
}

/** A RETURNED order must have Case 1, 2, or 3 before it can be synced. */
export function returnCaseMissing(input: { status: string | null | undefined; returnCase?: number | null }): boolean {
  if (!isReturnedStatus(input.status)) return false;
  return input.returnCase !== 1 && input.returnCase !== 2 && input.returnCase !== 3;
}

export function salesPushEnabled(value = process.env.ACCURATE_SALES_PUSH): boolean {
  return value === "enabled";
}

export const PAGE_SIZE = 25;

export const LOSS_CHANNEL = "Internal";
export const LOSS_STORE = "Barang Hilang";

export function buildReturnVersions(
  previous: OrderVersion,
  sibling: OrderVersion | null,
  input: { status: string; returnCase: ReturnCase | null; lost: { sku: string; qty: number }[]; by: string | null; now: string },
): { versions: OrderVersion[]; error?: string } {
  const status = input.status.trim().toUpperCase();
  if (status !== "RETURNED" && status !== "CANCELED" && status !== "CANCELLED") {
    return { versions: [], error: "Pilih status RETURNED atau CANCELED." };
  }
  if (status === "RETURNED" && (input.returnCase !== 1 && input.returnCase !== 2 && input.returnCase !== 3)) {
    return { versions: [], error: "Retur wajib memilih Case 1, 2, atau 3." };
  }
  // AJ-35: the app never creates the "<no>-R" order. The Jubelio admin creates it (Internal / Barang Hilang,
  // price 0) and it arrives through the Jubelio pull as a normal order. sibling and lost are ignored.
  void sibling;
  void input.lost;
  const original: OrderVersion = {
    ...previous,
    id: crypto.randomUUID(),
    versionNo: previous.versionNo + 1,
    importId: null,
    source: "manual_edit",
    createdAt: input.now,
    createdBy: input.by,
    isCurrent: true,
    status: status === "RETURNED" ? "RETURNED" : "CANCELED",
    contentUpdatedAt: input.now,
    returnCase: status === "RETURNED" ? input.returnCase : null,
    lines: previous.lines.map((line) => ({ ...line, id: crypto.randomUUID() })),
  };
  return { versions: [original] };
}
