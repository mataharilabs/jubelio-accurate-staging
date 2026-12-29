import type { CleanLine } from "@/lib/cleanup/rapikan";
import type { GeoMapInput, GeoMapWriteResult } from "@/lib/db/geo-maps";
import type {
  AccurateCustomerCache,
  AccurateTokens,
  AppMeta,
  AppSettings,
  BundleComponent,
  BundleWeight,
  ChannelMapRow,
  CityMapRow,
  DashboardQuery,
  DashboardReport,
  FieldChange,
  FilterOptions,
  ImportResult,
  OrderDetail,
  OrderPage,
  OrderQuery,
  BundleAffectedOrders,
  BundlePlaceholder,
  GeoOrderCount,
  OrderVersion,
  ProvinceMapRow,
  ReviewItem,
  SyncBatch,
  SyncBatchItem,
  SyncReviewRow,
  SyncState,
} from "@/lib/db/types";

export type PreparedSync = {
  row: SyncReviewRow;
  state: SyncState | null;
};

export type SyncReviewQuery = {
  page: number;
  pageSize: number;
  q?: string;
  from?: string;
  to?: string;
  store?: string;
  channel?: string;
  reason?: string;
  action?: string;
  days?: string[];
  /** Canonical sync sort (`day`, `-revenue`, …). Empty keeps Tgl Pesanan newest first. */
  sort?: string;
};

export type SyncReviewPage = {
  rows: SyncReviewRow[];
  total: number;
  page: number;
  pageSize: number;
  facets: { stores: string[]; channels: string[] };
};

/** Note on a sync batch row while orders are still being pushed (or the function was cut off before it finished). */
export const SYNC_BATCH_RUNNING = "Berjalan";

export type SyncWrite = {
  noPesanan: string;
  versionId: string;
  category: SyncReviewRow["category"];
  action: "create" | "update" | "delete";
  status: "berhasil" | "gagal";
  accurateId: string | null;
  accurateNumber: string | null;
  error: string | null;
  /** Per-order outcome written to sync_log (who, when, what), for example "Tidak ada faktur di Accurate". */
  note?: string | null;
};

export interface DataStore {
  mode: "local" | "supabase";
  ephemeral: boolean;
  ensureSeeded(): Promise<void>;
  meta(): Promise<AppMeta>;
  dashboard(query: DashboardQuery): Promise<DashboardReport>;
  filterOptions(): Promise<FilterOptions>;
  listOrders(query: OrderQuery): Promise<OrderPage>;
  orderDetail(noPesanan: string): Promise<OrderDetail>;
  editLine(noPesanan: string, lineId: string, patch: { sku?: string; qty?: number; unitPrice?: number; city?: string }, by: string): Promise<void>;
  deleteLine(noPesanan: string, lineId: string, by: string): Promise<void>;
  setDataStatus(noPesanan: string, dataStatus: "active" | "deleted"): Promise<void>;
  applyReturn(noPesanan: string, input: { status: string; returnCase: 1 | 2 | 3 | null; lost: { sku: string; qty: number }[] }, by: string): Promise<void>;
  logSync(entry: { actor: string | null; action: "sync" | "ignore" | "blocked"; noPesanan: string; note?: string }): Promise<void>;
  listSyncLog(): Promise<{ at: string; actor: string | null; action: string; noPesanan: string; note: string }[]>;
  listSyncLogPage(query: { page: number; pageSize: number; q?: string; action?: string; from?: string; to?: string }): Promise<{ log: { at: string; actor: string | null; action: string; noPesanan: string; note: string }[]; total: number; page: number; pageSize: number; lastSync: { at: string; actor: string | null } | null }>;
  importCleanLines(lines: CleanLine[], filename: string, source: "clean" | "sample", by: string | null, duplicate?: "overwrite" | "skip"): Promise<ImportResult>;
  importRawLines(lines: CleanLine[], cancels: { noPesanan: string; status: string; day: string | null; tanggal: string | null }[], filename: string, by: string | null, range: { from: string | null; to: string | null }, source?: "raw" | "api", duplicate?: "overwrite" | "skip"): Promise<ImportResult>;
  syncReview(days: string[]): Promise<SyncReviewRow[]>;
  syncReviewPage(query: SyncReviewQuery): Promise<SyncReviewPage>;
  countSyncQueue(): Promise<number>;
  prepareSync(nos: string[]): Promise<PreparedSync[]>;
  setDecision(noPesanan: string, decision: "confirmed" | "ignored", by: string): Promise<void>;
  /**
   * AJ-43: a sync batch is written incrementally so a function timeout can never lose results.
   * beginSyncBatch inserts the batch row BEFORE any Accurate call (note = SYNC_BATCH_RUNNING),
   * recordSyncItem saves ONE order's outcome (batch item + sync_states + sync_log) right after that order,
   * finishSyncBatch writes the final counts and note. recordSyncItem mutates the batch counters in place.
   */
  beginSyncBatch(by: string, orderCount: number): Promise<SyncBatch>;
  recordSyncItem(batch: SyncBatch, by: string, item: SyncWrite): Promise<void>;
  finishSyncBatch(batch: SyncBatch, note: string): Promise<SyncBatch>;
  /** AJ-43: a background job resumes its own batch in a later invocation. Null when the row is gone. */
  loadSyncBatch(id: string): Promise<SyncBatch | null>;
  /** Current status per order number (no_pesanan). Missing orders are left out. Read only. */
  currentStatuses(nos: string[]): Promise<Map<string, string>>;
  syncHistory(): Promise<{ batches: SyncBatch[]; items: SyncBatchItem[] }>;
  orderHistory(noPesanan: string): Promise<{ versions: OrderVersion[]; changes: FieldChange[]; items: SyncBatchItem[] }>;
  listChannelMaps(): Promise<ChannelMapRow[]>;
  saveChannelMap(row: Omit<ChannelMapRow, "id"> & { id?: string }): Promise<void>;
  deleteChannelMap(id: string): Promise<void>;
  listProvinceMaps(): Promise<ProvinceMapRow[]>;
  saveProvinceMap(row: Omit<ProvinceMapRow, "id"> & { id?: string }): Promise<void>;
  listCityMaps(): Promise<CityMapRow[]>;
  saveCityMap(row: Omit<CityMapRow, "id"> & { id?: string }): Promise<void>;
  saveGeoMaps(rows: GeoMapInput[]): Promise<GeoMapWriteResult>;
  listWeights(): Promise<BundleWeight[]>;
  upsertWeights(rows: { bundleKey: string; bobot: number }[], replace: boolean): Promise<number>;
  updateWeight(id: string, patch: { bundleKey?: string; bobot?: number }): Promise<BundleWeight>;
  deleteWeight(id: string): Promise<void>;
  listBundleComponents(): Promise<BundleComponent[]>;
  saveBundle(bundleSku: string, components: { sku: string; qty: number; weightPct: number }[]): Promise<void>;
  /** Insert paket that have no rows yet. Existing rows, including admin edits, stay as they are. */
  ensureAutoBundles(bundles: { bundleSku: string; basis: "price" | "equal"; components: { sku: string; qty: number; weightPct: number }[] }[]): Promise<string[]>;
  deleteBundle(bundleSku: string): Promise<void>;
  clearBundleComponents(): Promise<void>;
  listOrderedSkus(): Promise<string[]>;
  listReviews(): Promise<ReviewItem[]>;
  resolveReview(id: string): Promise<void>;
  /**
   * Current active orders grouped by the province and city stored on the version.
   * Null when the lookup is unavailable (the function is not installed yet).
   */
  geoOrderCounts(range?: { from?: string | null; to?: string | null }): Promise<GeoOrderCount[] | null>;
  /** Paket on current lines with missing_weight that have no bundle_components row yet. */
  listBundlePlaceholders(range?: { from?: string | null; to?: string | null }): Promise<BundlePlaceholder[]>;
  /** Current orders whose bundle_key starts with one of the paket SKUs. */
  bundleAffectedOrders(bundleSkus: string[]): Promise<BundleAffectedOrders>;
  getSettings(): Promise<AppSettings>;
  saveSettings(settings: AppSettings): Promise<AppSettings>;
  getTokens(): Promise<AccurateTokens | null>;
  saveTokens(tokens: AccurateTokens | null): Promise<void>;
  findAccurateCustomer(nameKey: string): Promise<AccurateCustomerCache | null>;
  saveAccurateCustomer(row: AccurateCustomerCache): Promise<void>;
  currentVersions(): Promise<OrderVersion[]>;
  createManualOrder(version: OrderVersion): Promise<void>;
}
