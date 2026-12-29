import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { reviewsToInsert } from "@/lib/region/review-gate";
import type { CleanLine } from "@/lib/cleanup/rapikan";
import { sanitizeSettings } from "@/lib/db/defaults";
import { bucketLabel } from "@/lib/domain/aggregate";
import { presentLossAnalysis, type LossAnalysisFacts, type LossOrderFact, type LossSkuFact, type LossStoreChannelFact } from "@/lib/domain/loss-cause";
import { coveredByLegacyWeight, prepareAutoBundles } from "@/lib/domain/bundle-weight";
import { attachMarketing } from "@/lib/marketing/dashboard";
import { applyLineEdit, diffVersions, orderRevenue } from "@/lib/domain/orders";
import { buildReturnVersions, canSoftDeleteOrder, syncFailureForVersion, type SyncAttempt } from "@/lib/domain/phase3";
import { planCancels, planImport } from "@/lib/domain/plan";
import { reviewRow } from "@/lib/domain/review-rows";
import { SYNC_EXPORT_PAGE, SYNC_EXPORT_PARALLEL, syncExportPageSize, syncExportRestPages } from "@/lib/domain/sync-queue";
import { SYNC_BATCH_RUNNING, type DataStore, type PreparedSync, type SyncReviewPage, type SyncReviewQuery, type SyncWrite } from "@/lib/db/store";
import { escapeIlike, isCustomerLog, lastSyncFrom, type SyncLogRow } from "@/lib/domain/sync-log";
import type {
  AccurateCustomerCache,
  AccurateTokens,
  AppMeta,
  AppSettings,
  BundleAffectedOrders,
  BundleComponent,
  BundlePlaceholder,
  BundleWeight,
  GeoOrderCount,
  ChannelMapRow,
  CityMapRow,
  DashboardQuery,
  DashboardReport,
  FieldChange,
  FilterOptions,
  ImportRecord,
  ImportResult,
  OrderDetail,
  OrderDetailFee,
  OrderDetailLine,
  OrderDetailPayment,
  OrderDetailVersion,
  OrderLine,
  OrderPage,
  OrderPageRow,
  OrderQuery,
  OrderVersion,
  ProvinceMapRow,
  ReviewItem,
  SyncBatch,
  SyncBatchItem,
  SyncReviewRow,
  SyncState,
  VersionSource,
} from "@/lib/db/types";
import { writeGeoMaps } from "@/lib/db/geo-maps";
import { commitWithRollback, eachPage, mapInChunks, pickLatestRows, supabaseFetch, type RollbackStep } from "@/lib/db/supabase-paging";
import { shouldPersistImport } from "@/lib/jubelio/schedule";
import { accurateConfigured, supabaseServiceKey, supabaseUrl } from "@/lib/env";
import { AppError } from "@/lib/errors";

type Row = Record<string, unknown>;

let metaCountCache: { at: number; orderCount: number; lineCount: number; openReviews: number } | null = null;

/** sync_log text for a successful order when the executor gave no note of its own. */
const SYNC_ITEM_DONE = "Selesai";

function batchCounters(batch: SyncBatch): Row {
  return {
    success_count: batch.successCount,
    fail_count: batch.failCount,
    total_nilai: batch.totalNilai,
    revenue: batch.revenue,
    note: batch.note,
  };
}

function batchRow(batch: SyncBatch): Row {
  return { id: batch.id, created_at: batch.createdAt, created_by: batch.createdBy, order_count: batch.orderCount, ...batchCounters(batch) };
}

function num(value: unknown, fallback = 0): number {
  if (value == null || value === "") return fallback;
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function numOrNull(value: unknown): number | null {
  if (value == null || value === "") return null;
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function str(value: unknown): string {
  return value == null ? "" : String(value);
}

function strOrNull(value: unknown): string | null {
  if (value == null || value === "") return null;
  return String(value);
}

function syncLogFrom(row: Row): SyncLogRow {
  return {
    at: str(row.created_at),
    actor: strOrNull(row.actor),
    action: str(row.action),
    noPesanan: str(row.no_pesanan),
    note: str(row.note),
  };
}

function client(): SupabaseClient {
  const url = supabaseUrl();
  const key = supabaseServiceKey();
  if (!url || !key) throw new AppError("Supabase belum dikonfigurasi.");
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: supabaseFetch },
  });
}

function explainBundle(error: { message?: string; code?: string } | null, action: string): never {
  const text = error?.message ?? "";
  if (/ensure_auto_bundle_components|weight_source|weight_basis|needs_review/i.test(text)) {
    throw new AppError("Jalankan supabase/migrations/0023_auto_bundle_weights.sql di SQL Editor.");
  }
  const missing = error?.code === "42P01" || error?.code === "PGRST202" || error?.code === "PGRST205" || /bundle_components|ordered_skus|save_bundle_components|does not exist|schema cache/i.test(text);
  if (missing) throw new AppError("Jalankan supabase/migrations/0011_product_names_bundle_weights.sql di SQL Editor.");
  throw new AppError(text || `Gagal ${action}.`);
}

function explainCustomers(error: { message?: string; code?: string } | null, action: string): never {
  const missing = error?.code === "42P01" || error?.code === "PGRST205" || /accurate_customers|does not exist|schema cache/i.test(error?.message ?? "");
  if (missing) throw new AppError("Jalankan supabase/migrations/0012_accurate_customers.sql di SQL Editor.");
  throw new AppError(error?.message || `Gagal ${action}.`);
}

function explain(error: { message?: string; code?: string } | null, action: string): never {
  const missing = error?.code === "42P01" || error?.code === "PGRST205" || /does not exist|schema cache/i.test(error?.message ?? "");
  if (missing) {
    throw new AppError("Tabel baru belum ada di Supabase. Jalankan supabase/migrations/0002_ecommerce.sql di SQL Editor.");
  }
  throw new AppError(error?.message || `Gagal ${action}.`);
}

/** review_items.resolved_at / updated_at come from migration 0040, which may not be applied yet. */
export function missingReviewTimes(error: { message?: string; code?: string } | null): boolean {
  if (!error) return false;
  const text = error.message ?? "";
  if (!/resolved_at|updated_at/.test(text)) return false;
  return error.code === "42703" || error.code === "PGRST204" || /column/i.test(text);
}

function missingRpc(error: { message?: string; code?: string } | null, name: string): boolean {
  if (!error) return false;
  const code = error.code ?? "";
  if (code === "PGRST202" || code === "42883") return true;
  const message = error.message ?? "";
  return new RegExp(name, "i").test(message) && /does not exist|could not find|schema cache/i.test(message);
}

function dayText(value: unknown): string | null {
  if (value == null || value === "") return null;
  const text = value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : null;
}

function missingProdukRpc(error: { message?: string; code?: string }): boolean {
  const code = error.code ?? "";
  if (code === "PGRST202" || code === "42883") return true;
  const message = error.message ?? "";
  return /dashboard_produk/i.test(message) && /does not exist|could not find|schema cache/i.test(message);
}

async function must<T>(promise: PromiseLike<{ data: T; error: { message?: string; code?: string } | null }>, action: string): Promise<T> {
  const { data, error } = await promise;
  if (error) explain(error, action);
  return data;
}

/** Chunked `.in` filter. Chunks of 200 run up to 8 at a time so a long id list does not become one slow sequence. */
async function selectIn(sb: SupabaseClient, table: string, column: string, values: string[], action: string): Promise<Row[]> {
  return mapInChunks(values, async (slice) => {
    const { data, error } = await sb.from(table).select("*").in(column, slice);
    if (error) explain(error, action);
    return (data ?? []) as Row[];
  });
}

class MissingOrderSyncs extends Error {}

/** Pages past PostgREST's 1000-row cap. `id` keeps each page stable. */
async function selectInAll(sb: SupabaseClient, table: string, column: string, values: string[], action: string): Promise<Row[]> {
  return mapInChunks(values, async (slice) => eachPage(async (from, to) => {
    const { data, error } = await sb.from(table).select("*").in(column, slice).order("id").range(from, to);
    if (error) explain(error, action);
    return (data ?? []) as Row[];
  }));
}

/** Legacy order_syncs failures. Missing table is ignored; this app writes sync_batch_items. */
async function orderSyncRows(sb: SupabaseClient, nos: string[]): Promise<Row[]> {
  try {
    return await mapInChunks(nos, async (slice) => eachPage(async (from, to) => {
      const { data, error } = await sb.from("order_syncs").select("id,no_pesanan,status,error,updated_at,synced_at").in("no_pesanan", slice).order("id").range(from, to);
      if (error) {
        if (error.code === "42P01" || error.code === "PGRST205" || /order_syncs|does not exist|schema cache/i.test(error.message ?? "")) {
          throw new MissingOrderSyncs();
        }
        explain(error, "membaca order sync");
      }
      return (data ?? []) as Row[];
    }));
  } catch (error) {
    if (error instanceof MissingOrderSyncs) return [];
    throw error;
  }
}

function explainQueue(error: { message?: string; code?: string } | null, action: string): never {
  const missing = error?.code === "PGRST202" || error?.code === "42883" || /sync_queue|does not exist|schema cache/i.test(error?.message ?? "");
  if (missing) throw new AppError("Jalankan supabase/migrations/0015_sync_queue.sql di SQL Editor.");
  throw new AppError(error?.message || `Gagal ${action}.`);
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => String(item ?? "")).filter(Boolean);
}

function lineFrom(row: Row): OrderLine {
  return {
    id: str(row.id),
    sku: str(row.sku),
    productName: str(row.product_name),
    qty: num(row.qty),
    unitPrice: numOrNull(row.unit_price),
    subTotal: numOrNull(row.sub_total),
    unitDiskon: numOrNull(row.unit_diskon),
    revenuePerUnit: numOrNull(row.revenue_per_unit),
    missingWeight: Boolean(row.missing_weight),
    bundleKey: strOrNull(row.bundle_key),
    unitCogs: numOrNull(row.unit_cogs),
    flags: Array.isArray(row.flags) ? row.flags.map(String) : [],
  };
}

function versionFrom(row: Row, lines: OrderLine[]): OrderVersion {
  const tanggal = row.tanggal ? new Date(String(row.tanggal)).toISOString().replace(".000Z", "") : "";
  return {
    id: str(row.id),
    noPesanan: str(row.no_pesanan),
    versionNo: num(row.version_no),
    importId: strOrNull(row.import_id),
    source: str(row.source) as VersionSource,
    createdAt: str(row.created_at),
    createdBy: strOrNull(row.created_by),
    isCurrent: Boolean(row.is_current),
    tanggal,
    day: row.order_day ? String(row.order_day).slice(0, 10) : tanggal.slice(0, 10),
    channel: str(row.channel),
    storeName: str(row.store_name),
    customerName: str(row.customer_name),
    customerCode: str(row.customer_code),
    province: str(row.province),
    city: str(row.city),
    kurir: str(row.kurir),
    status: str(row.status),
    lokasiGudang: strOrNull(row.lokasi_gudang),
    totalNilaiPesanan: numOrNull(row.total_nilai_pesanan),
    totalDiskon: num(row.total_diskon),
    qty: num(row.qty),
    revenue: numOrNull(row.revenue),
    lines,
    dataStatus: row.data_status === "deleted" ? "deleted" : "active",
    contentUpdatedAt: row.content_updated_at ? String(row.content_updated_at) : null,
    returnCase: row.return_case === 1 || row.return_case === 2 || row.return_case === 3 ? row.return_case : null,
    parentNoPesanan: strOrNull(row.parent_no_pesanan),
    lossSibling: Boolean(row.loss_sibling),
  };
}

function versionRow(version: OrderVersion): Row {
  return {
    id: version.id,
    no_pesanan: version.noPesanan,
    version_no: version.versionNo,
    import_id: version.importId,
    source: version.source,
    created_at: version.createdAt,
    created_by: version.createdBy,
    is_current: version.isCurrent,
    tanggal: version.tanggal ? new Date(version.tanggal.endsWith("Z") ? version.tanggal : `${version.tanggal}Z`).toISOString() : null,
    order_day: version.day || null,
    channel: version.channel,
    store_name: version.storeName,
    customer_name: version.customerName,
    customer_code: version.customerCode,
    province: version.province,
    city: version.city,
    kurir: version.kurir,
    status: version.status,
    lokasi_gudang: version.lokasiGudang,
    total_nilai_pesanan: version.totalNilaiPesanan,
    total_diskon: version.totalDiskon,
    qty: version.qty,
    revenue: version.revenue,
    data_status: version.dataStatus ?? "active",
    content_updated_at: version.contentUpdatedAt ?? version.createdAt,
    return_case: version.returnCase ?? null,
    parent_no_pesanan: version.parentNoPesanan ?? null,
    loss_sibling: Boolean(version.lossSibling),
  };
}

export class SupabaseStore implements DataStore {
  mode = "supabase" as const;
  ephemeral = false;
  private sb = client();

  async ensureSeeded(): Promise<void> {
    const weights = await this.listWeights().catch(() => null);
    if (weights && weights.length === 0) {
      const { seedReferenceData } = await import("@/lib/sample-data");
      await seedReferenceData(this);
    }
  }

  private async linesFor(versionIds: string[]): Promise<Map<string, OrderLine[]>> {
    const grouped = new Map<string, Row[]>();
    const data = await mapInChunks(versionIds, async (slice) => eachPage(async (from, to) => {
      const { data: page, error } = await this.sb.from("order_lines").select("*").in("version_id", slice).order("id").range(from, to);
      if (error) explain(error, "membaca baris");
      return (page ?? []) as Row[];
    }));
    for (const row of data) {
      const id = str(row.version_id);
      const list = grouped.get(id) ?? [];
      list.push(row);
      grouped.set(id, list);
    }
    const map = new Map<string, OrderLine[]>();
    for (const [id, rows] of grouped) {
      rows.sort((a, b) => num(a.line_no) - num(b.line_no));
      map.set(id, rows.map(lineFrom));
    }
    return map;
  }

  private async hydrate(rows: Row[]): Promise<OrderVersion[]> {
    const lines = await this.linesFor(rows.map((row) => str(row.id)));
    return rows.map((row) => versionFrom(row, lines.get(str(row.id)) ?? []));
  }

  async currentVersions(): Promise<OrderVersion[]> {
    const data = await eachPage(async (from, to) => {
      const { data: page, error } = await this.sb.from("order_versions").select("*").eq("is_current", true).order("id").range(from, to);
      if (error) explain(error, "membaca versi");
      return (page ?? []) as Row[];
    });
    return this.hydrate(data);
  }

  /** Latest version of each order, paging past PostgREST's 1000-row cap. Includes a non-current row when a failed import cleared is_current. */
  private async latestForOrders(orderNos: string[]): Promise<Map<string, OrderVersion>> {
    const headers = await mapInChunks(orderNos, async (slice) => eachPage(async (from, to) => {
      const { data, error } = await this.sb.from("order_versions").select("*").in("no_pesanan", slice).order("id").range(from, to);
      if (error) explain(error, "membaca versi pesanan");
      return (data ?? []) as Row[];
    }));
    const versions = await this.hydrate(pickLatestRows(headers));
    return new Map(versions.map((version) => [version.noPesanan, version]));
  }

  async meta(): Promise<AppMeta> {
    const cached = metaCountCache;
    const now = Date.now();
    const [imports, tokens] = await Promise.all([
      this.sb.from("imports").select("created_at").order("created_at", { ascending: false }).limit(1),
      this.getTokens(),
    ]);
    let orderCount = cached && now - cached.at < 60_000 ? cached.orderCount : null;
    let lineCount = cached && now - cached.at < 60_000 ? cached.lineCount : null;
    let openReviews = cached && now - cached.at < 60_000 ? cached.openReviews : null;
    if (orderCount == null || lineCount == null || openReviews == null) {
      const [active, reviews, lines] = await Promise.all([
        this.sb.from("order_versions").select("id", { count: "exact", head: true }).eq("is_current", true).neq("source", "cancel").neq("source", "manual_delete"),
        this.sb.from("review_items").select("id", { count: "exact", head: true }).eq("status", "open"),
        this.sb.from("v_sales_current").select("line_id", { count: "exact", head: true }),
      ]);
      if (active.error) explain(active.error, "menghitung pesanan");
      if (reviews.error) explain(reviews.error, "menghitung review");
      orderCount = active.count ?? 0;
      lineCount = lines.count ?? 0;
      openReviews = reviews.count ?? 0;
      metaCountCache = { at: now, orderCount, lineCount, openReviews };
    }
    if (imports.error) explain(imports.error, "membaca impor");
    return {
      mode: "supabase",
      ephemeral: false,
      lastImportAt: imports.data?.[0] ? str((imports.data[0] as Row).created_at) : null,
      orderCount: orderCount ?? 0,
      lineCount: lineCount ?? 0,
      openReviews: openReviews ?? 0,
      accurateConnected: Boolean(tokens?.accessToken),
      accurateConfigured: accurateConfigured(),
      accurateUser: tokens?.userEmail ?? null,
      ppnReportDate: (await this.getSettings()).ppnReportDate || null,
    };
  }

  async dashboard(query: DashboardQuery): Promise<DashboardReport> {
    const payload = {
      p: {
        from: query.from,
        to: query.to,
        granularity: query.granularity,
        channels: query.channels,
        stores: query.stores,
        provinces: query.provinces,
        cities: query.cities,
        statuses: query.statuses,
        couriers: query.couriers,
        skus: query.skus,
        brands: query.brands ?? [],
        categories: query.categories ?? [],
        includeReturns: Boolean(query.includeReturns),
        excludePpn: Boolean(query.excludePpn),
      },
    };
    let data: DashboardReport;
    if (query.scope === "produk") {
      const attempt = await this.sb.rpc("dashboard_produk", payload);
      if (attempt.error && missingProdukRpc(attempt.error)) {
        data = await must(this.sb.rpc("dashboard_report", payload), "menghitung dasbor");
      } else if (attempt.error) {
        explain(attempt.error, "menghitung dasbor produk");
      } else {
        data = attempt.data as DashboardReport;
      }
    } else {
      data = await must(this.sb.rpc("dashboard_report", payload), "menghitung dasbor");
    }
    const raw = data as DashboardReport;
    const net = Number(raw.kpis?.net ?? 0);
    const report: DashboardReport = {
      ...raw,
      kpis: {
        gross: Number(raw.kpis.gross),
        disc: Number(raw.kpis.disc),
        net,
        orders: Number(raw.kpis.orders),
        qty: Number(raw.kpis.qty),
        aov: Number(raw.kpis.aov),
        days: Number(raw.kpis.days),
        hpp: Number(raw.kpis.hpp ?? 0),
        fee: Number(raw.kpis.fee ?? 0),
        marketing: Number(raw.kpis.marketing ?? 0),
        profit: Number(raw.kpis.profit ?? raw.kpis.net ?? 0),
        missingSkus: Number(raw.kpis.missingSkus ?? 0),
        missingSkuSample: Array.isArray(raw.kpis.missingSkuSample) ? raw.kpis.missingSkuSample.map(String) : [],
        returnsOrders: raw.kpis.returnsOrders == null ? undefined : Number(raw.kpis.returnsOrders),
        returnsNet: raw.kpis.returnsNet == null ? undefined : Number(raw.kpis.returnsNet),
        returnsQty: raw.kpis.returnsQty == null ? undefined : Number(raw.kpis.returnsQty),
        mpNet: raw.kpis.mpNet == null ? undefined : Number(raw.kpis.mpNet),
        mpCovered: raw.kpis.mpCovered == null ? undefined : Number(raw.kpis.mpCovered),
      },
      trend: (raw.trend ?? []).map((row) => ({
        ...row,
        gross: Number(row.gross),
        net: Number(row.net),
        orders: Number(row.orders),
        hpp: Number(row.hpp ?? 0),
        fee: Number(row.fee ?? 0),
        profit: Number(row.profit ?? 0),
        label: bucketLabel(row.bucket, query.granularity),
      })),
      channels: (raw.channels ?? []).map(numberGroup),
      stores: (raw.stores ?? []).map(numberGroup),
      products: (raw.products ?? []).map((row) => ({
        ...numberGroup(row),
        sku: row.sku,
        name: row.name ?? "",
        share: net ? Number(row.net) / net : 0,
      })),
      provinces: (raw.provinces ?? []).map((row) => ({
        key: row.key,
        net: Number(row.net),
        gross: Number(row.gross ?? 0),
        hpp: Number(row.hpp ?? 0),
        fee: Number(row.fee ?? 0),
        profit: Number(row.profit ?? row.net ?? 0),
        qty: Number(row.qty),
        orders: Number(row.orders),
        share: net ? Number(row.net) / net : 0,
      })),
      cities: (raw.cities ?? []).map((row) => ({
        key: row.key,
        net: Number(row.net),
        gross: Number(row.gross ?? 0),
        hpp: Number(row.hpp ?? 0),
        fee: Number(row.fee ?? 0),
        profit: Number(row.profit ?? row.net ?? 0),
        qty: Number(row.qty),
        orders: Number(row.orders),
        share: net ? Number(row.net) / net : 0,
      })),
      brands: (raw.brands ?? []).map(numberGroup),
      categories: (raw.categories ?? []).map(numberGroup),
      lossStores: (raw.lossStores ?? []).map((row) => ({
        channel: String(row.channel ?? ""),
        storeName: String(row.storeName ?? ""),
        orders: Number(row.orders ?? 0),
        loss: Number(row.loss ?? 0),
      })),
      unpaidStores: (raw.unpaidStores ?? []).map((row) => ({
        channel: String(row.channel ?? ""),
        storeName: String(row.storeName ?? ""),
        orders: Number(row.orders ?? 0),
        net: Number(row.net ?? 0),
      })),
      topProfit: (raw.topProfit ?? []).map((row) => ({
        sku: String(row.sku ?? ""),
        name: String(row.name ?? ""),
        qty: Number(row.qty ?? 0),
        net: Number(row.net ?? 0),
        profit: Number(row.profit ?? 0),
        miss: Boolean(row.miss),
      })),
      topOrders: mapOrderRanks(raw.topOrders),
      worstOrders: mapOrderRanks(raw.worstOrders),
      unpaidOrders: raw.unpaidOrders == null ? undefined : raw.unpaidOrders.map(mapDashboardOrder),
      lossOrders: raw.lossOrders == null ? undefined : {
        orders: Number(raw.lossOrders.orders ?? 0),
        loss: Number(raw.lossOrders.loss ?? 0),
        rows: (raw.lossOrders.rows ?? []).map(mapDashboardOrder),
      },
      matrix: (raw.matrix ?? []).map((row) => ({
        store: String(row.store ?? ""),
        channel: String(row.channel ?? ""),
        gross: Number(row.gross ?? 0),
        net: Number(row.net ?? 0),
        hpp: Number(row.hpp ?? 0),
        fee: Number(row.fee ?? 0),
        qty: Number(row.qty ?? 0),
        orders: Number(row.orders ?? 0),
        profit: Number(row.profit ?? 0),
        mpNet: Number(row.mpNet ?? 0),
        mpCovered: Number(row.mpCovered ?? 0),
        miss: Boolean(row.miss),
      })),
      allocBase: (raw.allocBase ?? []).map((row) => ({
        store: String(row.store ?? ""),
        channel: String(row.channel ?? ""),
        net: Number(row.net ?? 0),
        hpp: Number(row.hpp ?? 0),
        fee: Number(row.fee ?? 0),
      })),
      productChannels: (raw.productChannels ?? []).map((row) => ({
        sku: String(row.sku ?? ""),
        name: String(row.name ?? ""),
        channel: String(row.channel ?? ""),
        qty: Number(row.qty ?? 0),
        net: Number(row.net ?? 0),
        hpp: Number(row.hpp ?? 0),
        fee: Number(row.fee ?? 0),
        profit: Number(row.profit ?? 0),
        orders: Number(row.orders ?? 0),
        miss: Boolean(row.miss),
      })),
    };
    // Marketing is the Master Marketing Spending total for the same store, channel,
    // and period. It is not written onto SKU, brand, or province rows.
    return attachMarketing(report, query);
  }

  async filterOptions(): Promise<FilterOptions> {
    const lite = await this.sb.rpc("dashboard_options_lite");
    const data = !lite.error && lite.data ? lite.data : await must(this.sb.rpc("dashboard_options"), "membaca pilihan filter");
    const raw = data as FilterOptions;
    return {
      channels: raw.channels ?? [],
      stores: raw.stores ?? [],
      provinces: raw.provinces ?? [],
      cities: raw.cities ?? [],
      statuses: raw.statuses ?? [],
      couriers: raw.couriers ?? [],
      skus: raw.skus ?? [],
      brands: raw.brands ?? [],
      places: (raw.places ?? []).map((place) => ({ province: String(place.province ?? ""), city: String(place.city ?? "") })),
      minDay: raw.minDay ?? null,
      maxDay: raw.maxDay ?? null,
    };
  }

  async listOrders(query: OrderQuery): Promise<OrderPage> {
    const payload = {
      day: query.day,
      from: query.from ?? null,
      to: query.to ?? null,
      statuses: query.statuses ?? [],
      q: query.q,
      page: query.page,
      pageSize: query.pageSize,
      dataStatus: query.dataStatus ?? "active",
      channels: query.channels ?? [],
      stores: query.stores ?? [],
      sync: query.sync ?? "",
      provinces: query.provinces ?? [],
      cities: query.cities ?? [],
      brands: query.brands ?? [],
      loss: Boolean(query.loss),
      unpaid: Boolean(query.unpaid),
      payment: query.payment ?? "",
      special: query.special ?? "",
      sort: query.sort ?? "",
      excludeReturns: query.excludeReturns ? "1" : "",
      excludeCancelled: query.excludeCancelled ? "1" : "",
      excludePpn: query.excludePpn ? "1" : "",
      skus: query.skus ?? [],
    };
    const { data, error } = await this.sb.rpc("orders_page", { p: payload });
    if (error) {
      const text = error.message ?? "";
      if (error.code === "PGRST202" || /orders_page|does not exist|schema cache/i.test(text)) {
        throw new AppError("Jalankan supabase/migrations/0019_orders_master.sql di SQL Editor.");
      }
      explain(error, "membaca pesanan");
    }
    const raw = (data ?? {}) as OrderPage & { contract?: string };
    if (raw.contract !== "0019") {
      throw new AppError("Jalankan supabase/migrations/0019_orders_master.sql di SQL Editor.");
    }
    const page: OrderPage = {
      total: Number(raw.total ?? 0),
      orders: Number(raw.orders ?? 0),
      ...(raw.lossOrders == null ? {} : { lossOrders: Number(raw.lossOrders), lossTotal: Number(raw.lossTotal ?? 0) }),
      page: Number(raw.page ?? 0),
      pages: Number(raw.pages ?? 1),
      rows: (raw.rows ?? []).map(mapOrderRow),
    };
    if ((query.special ?? "") === "loss" || query.loss) {
      const analysis = await this.sb.rpc("loss_analysis", { p: payload });
      if (analysis.error) {
        const text = analysis.error.message ?? "";
        const missing = analysis.error.code === "PGRST202" || (/loss_analysis/i.test(text) && /does not exist|schema cache/i.test(text));
        if (!missing) explain(analysis.error, "menghitung analisis rugi");
      } else if (analysis.data) {
        page.lossAnalysis = presentLossAnalysis(mapLossFacts(analysis.data as Row));
      }
    }
    return page;
  }

  async orderDetail(noPesanan: string): Promise<OrderDetail> {
    const { data, error } = await this.sb.rpc("order_detail", { p: { noPesanan } });
    if (error) {
      const text = error.message ?? "";
      if (error.code === "PGRST202" || /order_detail|does not exist|schema cache/i.test(text)) {
        throw new AppError("Jalankan supabase/migrations/0019_orders_master.sql di SQL Editor.");
      }
      explain(error, "membaca detail pesanan");
    }
    const raw = (data ?? {}) as Partial<OrderDetail> & { found?: boolean };
    if (!raw.found) throw new AppError("Pesanan tidak ditemukan.", 404);
    return {
      found: true,
      noPesanan: String(raw.noPesanan ?? noPesanan),
      day: String(raw.day ?? ""),
      tanggal: String(raw.tanggal ?? ""),
      channel: String(raw.channel ?? ""),
      storeName: String(raw.storeName ?? ""),
      status: String(raw.status ?? ""),
      customerName: String(raw.customerName ?? ""),
      customerCode: String(raw.customerCode ?? ""),
      province: String(raw.province ?? ""),
      city: String(raw.city ?? ""),
      kurir: String(raw.kurir ?? ""),
      dataStatus: raw.dataStatus === "deleted" ? "deleted" : "active",
      contentUpdatedAt: raw.contentUpdatedAt ?? null,
      returnCase: raw.returnCase === 1 || raw.returnCase === 2 || raw.returnCase === 3 ? raw.returnCase : null,
      lossSibling: Boolean(raw.lossSibling),
      revenue: num(raw.revenue),
      hpp: num(raw.hpp),
      fee: num(raw.fee),
      profit: num(raw.profit),
      paymentStatus: raw.paymentStatus === "paid" || raw.paymentStatus === "unpaid" || raw.paymentStatus === "paid_selisih" ? raw.paymentStatus : null,
      paidVia: raw.paidVia === "manual" || raw.paidVia === "settlement" ? raw.paidVia : null,
      paidAt: raw.paidAt ?? null,
      paidAtSource: raw.paidAtSource === "payment" || raw.paidAtSource === "settlement" ? raw.paidAtSource : null,
      syncedAt: raw.syncedAt ?? null,
      synced: Boolean(raw.synced),
      accurateId: raw.accurateId ?? null,
      accurateNumber: raw.accurateNumber ?? null,
      lines: (raw.lines ?? []).map(mapDetailLine),
      fees: (raw.fees ?? []).map(mapDetailFee),
      payments: (raw.payments ?? []).map(mapDetailPayment),
      versions: (raw.versions ?? []).map(mapDetailVersion),
    };
  }

  private async writePlan(plan: ReturnType<typeof planImport>, record: ImportRecord | null) {
    const steps: RollbackStep[] = [];
    for (let i = 0; i < plan.retireIds.length; i += 200) {
      const ids = plan.retireIds.slice(i, i + 200);
      steps.push({
        run: async () => {
          const { error } = await this.sb.from("order_versions").update({ is_current: false }).in("id", ids);
          if (error) explain(error, "menutup versi lama");
        },
        undo: async () => {
          const { error } = await this.sb.from("order_versions").update({ is_current: true }).in("id", ids);
          if (error) explain(error, "memulihkan versi lama");
        },
      });
    }
    if (record) {
      steps.push({
        run: async () => {
          const { error } = await this.sb.from("imports").insert({
            id: record.id,
            filename: record.filename,
            source: record.source,
            created_at: record.createdAt,
            created_by: record.createdBy,
            order_count: record.orderCount,
            line_count: record.lineCount,
            new_versions: record.newVersions,
            unchanged: record.unchanged,
            from_day: record.fromDay,
            to_day: record.toDay,
          });
          if (error) explain(error, "menyimpan impor");
        },
        undo: async () => {
          const { error } = await this.sb.from("imports").delete().eq("id", record.id);
          if (error) explain(error, "membatalkan catatan impor");
        },
      });
    }
    for (let i = 0; i < plan.versions.length; i += 100) {
      const slice = plan.versions.slice(i, i + 100);
      const ids = slice.map((version) => version.id);
      steps.push({
        run: async () => {
          const { error } = await this.sb.from("order_versions").insert(slice.map(versionRow));
          if (error) explain(error, "menyimpan versi");
        },
        undo: async () => {
          const { error } = await this.sb.from("order_versions").delete().in("id", ids);
          if (error) explain(error, "membatalkan versi baru");
        },
      });
      const lineRows = slice.flatMap((version) => version.lines.map((line, index) => ({
        id: line.id,
        version_id: version.id,
        line_no: index,
        sku: line.sku,
        product_name: line.productName,
        qty: line.qty,
        unit_price: line.unitPrice,
        sub_total: line.subTotal,
        unit_diskon: line.unitDiskon,
        revenue_per_unit: line.revenuePerUnit,
        missing_weight: line.missingWeight,
        bundle_key: line.bundleKey,
        unit_cogs: line.unitCogs,
        flags: line.flags,
      })));
      if (lineRows.length) {
        steps.push({
          run: async () => {
            const inserted = await this.sb.from("order_lines").insert(lineRows);
            if (inserted.error) explain(inserted.error, "menyimpan baris");
          },
          undo: async () => {},
        });
      }
    }
    if (plan.changes.length) {
      const ids = plan.changes.map((change) => change.id);
      steps.push({
        run: async () => {
          const { error } = await this.sb.from("order_changes").insert(plan.changes.map((change) => ({
            id: change.id,
            no_pesanan: change.noPesanan,
            from_version_id: change.fromVersionId,
            to_version_id: change.toVersionId,
            field: change.field,
            kind: change.kind,
            old_value: change.oldValue,
            new_value: change.newValue,
          })));
          if (error) explain(error, "menyimpan riwayat perubahan");
        },
        undo: async () => {
          const { error } = await this.sb.from("order_changes").delete().in("id", ids);
          if (error) explain(error, "membatalkan riwayat perubahan");
        },
      });
    }
    if (plan.reviews.length) {
      steps.push({
        run: async () => {
          // Insert only: a resolved review stays resolved, and an already approved map opens nothing.
          const [existing, provinces, cities] = await Promise.all([this.listReviews(), this.listProvinceMaps(), this.listCityMaps()]);
          const fresh = reviewsToInsert(plan.reviews, existing, provinces, cities);
          if (!fresh.length) return;
          const { error } = await this.sb.from("review_items").upsert(fresh.map((review) => ({
            kind: review.kind,
            raw_key: review.rawKey,
            detail: review.detail,
            status: "open",
          })), { onConflict: "kind,raw_key", ignoreDuplicates: true });
          if (error) explain(error, "menyimpan antrean review");
        },
        undo: async () => {},
      });
    }
    await commitWithRollback(steps);
  }

  async importCleanLines(lines: CleanLine[], filename: string, source: "clean" | "sample", by: string | null, duplicate: "overwrite" | "skip" = "overwrite"): Promise<ImportResult> {
    return this.importLines(lines, [], filename, source, by, { from: null, to: null }, duplicate);
  }

  async importRawLines(lines: CleanLine[], cancels: { noPesanan: string; status: string; day: string | null; tanggal: string | null }[], filename: string, by: string | null, range: { from: string | null; to: string | null }, source: "raw" | "api" = "raw", duplicate: "overwrite" | "skip" = "overwrite"): Promise<ImportResult> {
    return this.importLines(lines, cancels, filename, source, by, range, duplicate);
  }

  private async importLines(
    lines: CleanLine[],
    cancels: { noPesanan: string; status: string; day: string | null; tanggal: string | null }[],
    filename: string,
    source: ImportRecord["source"],
    by: string | null,
    range: { from: string | null; to: string | null },
    duplicate: "overwrite" | "skip" = "overwrite",
  ): Promise<ImportResult> {
    const current = await this.latestForOrders([
      ...lines.map((line) => line.noPesanan),
      ...cancels.map((cancel) => cancel.noPesanan),
    ]);
    const createdAt = new Date().toISOString();
    const importId = crypto.randomUUID();
    const plan = planImport(current, lines, { importId, source: source === "clean" || source === "sample" ? "import_clean" : "import_raw", createdAt, createdBy: by, duplicate, protectManual: source === "api" });
    const keptCancels = source === "api" ? cancels.filter((cancel) => current.get(cancel.noPesanan)?.source !== "manual") : cancels;
    const cancelPlan = planCancels(current, keptCancels, { importId, createdAt, createdBy: by });
    const merged = {
      versions: [...plan.versions, ...cancelPlan.versions],
      changes: [...plan.changes, ...cancelPlan.changes],
      retireIds: [...plan.retireIds, ...cancelPlan.retireIds],
      reviews: [...plan.reviews, ...cancelPlan.reviews],
      unchanged: plan.unchanged,
    };
    const record: ImportRecord = {
      id: importId,
      filename,
      source,
      createdAt,
      createdBy: by,
      orderCount: new Set(lines.map((line) => line.noPesanan)).size,
      lineCount: lines.length,
      newVersions: merged.versions.length,
      unchanged: plan.unchanged,
      fromDay: range.from,
      toDay: range.to,
    };
    await this.writePlan(merged, shouldPersistImport(merged.versions.length) ? record : null);
    return {
      importId,
      orders: record.orderCount,
      lines: lines.length,
      newVersions: merged.versions.length,
      unchanged: plan.unchanged,
      dropped: cancels.length,
      reviews: plan.reviews.length,
    };
  }

  private async oneCurrent(noPesanan: string): Promise<OrderVersion> {
    const data = await must(this.sb.from("order_versions").select("*").eq("no_pesanan", noPesanan).eq("is_current", true).maybeSingle(), "membaca pesanan");
    if (!data) throw new AppError("Pesanan tidak ditemukan.");
    const [version] = await this.hydrate([data as Row]);
    return version;
  }

  private async saveReplacement(previous: OrderVersion, next: OrderVersion) {
    await this.writePlan({
      versions: [next],
      changes: diffVersions(previous, next),
      retireIds: [previous.id],
      reviews: [],
      unchanged: 0,
    }, null);
    const { error } = await this.sb.from("sync_states").update({ decision: null, decision_version_id: null, updated_at: next.createdAt }).eq("no_pesanan", next.noPesanan).eq("decision_version_id", previous.id);
    if (error) explain(error, "mengosongkan konfirmasi sync");
  }

  async editLine(noPesanan: string, lineId: string, patch: { sku?: string; qty?: number; unitPrice?: number; city?: string }, by: string): Promise<void> {
    const previous = await this.oneCurrent(noPesanan);
    if (!previous.lines.some((line) => line.id === lineId)) throw new AppError("Baris tidak ditemukan.");
    const lines = applyLineEdit(previous, lineId, patch);
    const next: OrderVersion = {
      ...previous,
      id: crypto.randomUUID(),
      versionNo: previous.versionNo + 1,
      importId: null,
      source: "manual_edit",
      createdAt: new Date().toISOString(),
      createdBy: by,
      isCurrent: true,
      city: patch.city != null ? patch.city : previous.city,
      lines,
      qty: lines.reduce((sum, line) => sum + line.qty, 0),
      revenue: orderRevenue(lines),
      totalNilaiPesanan: lines.reduce((sum, line) => sum + (line.subTotal ?? 0), 0),
      totalDiskon: previous.totalDiskon,
      contentUpdatedAt: new Date().toISOString(),
    };
    if (!diffVersions(previous, next).length) throw new AppError("Tidak ada perubahan.");
    await this.saveReplacement(previous, next);
  }

  async deleteLine(noPesanan: string, lineId: string, by: string): Promise<void> {
    const previous = await this.oneCurrent(noPesanan);
    const kept = previous.lines.filter((line) => line.id !== lineId);
    if (kept.length === previous.lines.length) throw new AppError("Baris tidak ditemukan.");
    const lines = kept.length ? applyLineEdit({ ...previous, lines: kept }, kept[0].id, {}) : [];
    const next: OrderVersion = {
      ...previous,
      id: crypto.randomUUID(),
      versionNo: previous.versionNo + 1,
      importId: null,
      source: lines.length ? "manual_edit" : "manual_delete",
      createdAt: new Date().toISOString(),
      createdBy: by,
      isCurrent: true,
      lines,
      qty: lines.reduce((sum, line) => sum + line.qty, 0),
      revenue: orderRevenue(lines),
      totalNilaiPesanan: lines.reduce((sum, line) => sum + (line.subTotal ?? 0), 0),
      totalDiskon: previous.totalDiskon,
    };
    await this.saveReplacement(previous, next);
  }

  async syncReview(days: string[]): Promise<SyncReviewRow[]> {
    const ppnReportDate = (await this.getSettings()).ppnReportDate || "";
    const first = await this.queueHeaders({ page: 0, pageSize: SYNC_EXPORT_PAGE, days }, ppnReportDate);
    const pageSize = syncExportPageSize(first.pageSize);
    const headers = [...first.headers];
    const rest = syncExportRestPages(first.total, pageSize);
    for (let index = 0; index < rest.length; index += SYNC_EXPORT_PARALLEL) {
      const group = rest.slice(index, index + SYNC_EXPORT_PARALLEL);
      const loaded = await Promise.all(group.map((page) => this.queueHeaders({ page, pageSize, days }, ppnReportDate)));
      for (const item of loaded) headers.push(...item.headers);
    }
    if (!headers.length) return [];
    return (await this.assembleReview(headers)).rows;
  }

  async syncReviewPage(query: SyncReviewQuery): Promise<SyncReviewPage> {
    const ppnReportDate = (await this.getSettings()).ppnReportDate || "";
    const payload = await this.queueHeaders(query, ppnReportDate);
    const assembled = await this.assembleReview(payload.headers);
    return {
      rows: assembled.rows,
      total: payload.total,
      page: payload.page,
      pageSize: payload.pageSize,
      facets: payload.facets,
    };
  }

  /** Header page from sync_queue. Does not load order lines. */
  private async queueHeaders(query: SyncReviewQuery, ppnReportDate: string): Promise<{
    headers: Row[];
    total: number;
    page: number;
    pageSize: number;
    facets: { stores: string[]; channels: string[] };
  }> {
    const { data, error } = await this.sb.rpc("sync_queue", {
      p: {
        page: query.page,
        pageSize: query.pageSize,
        q: query.q ?? "",
        from: query.from ?? "",
        to: query.to ?? "",
        store: query.store ?? "",
        channel: query.channel ?? "",
        reason: query.reason ?? "",
        action: query.action ?? "",
        days: query.days ?? [],
        ppnReportDate,
        sort: query.sort ?? "",
      },
    });
    if (error) explainQueue(error, "membaca antrian sync");
    const payload = (data ?? {}) as { rows?: unknown; total?: unknown; page?: unknown; pageSize?: unknown; facets?: { stores?: unknown; channels?: unknown } };
    return {
      headers: Array.isArray(payload.rows) ? payload.rows as Row[] : [],
      total: num(payload.total),
      page: num(payload.page),
      pageSize: num(payload.pageSize, query.pageSize),
      facets: {
        stores: stringList(payload.facets?.stores),
        channels: stringList(payload.facets?.channels),
      },
    };
  }

  async countSyncQueue(): Promise<number> {
    const { data, error } = await this.sb.rpc("sync_queue_count");
    if (error) explainQueue(error, "menghitung antrian sync");
    return num(data);
  }

  /** Lines, baselines, and failure rows are loaded only for these headers. */
  private async assembleReview(headers: Row[]): Promise<{ rows: SyncReviewRow[]; states: Map<string, SyncState> }> {
    if (!headers.length) return { rows: [], states: new Map() };
    const embedded = headers.every((header) => "has_sync_state" in header);
    const stateByNo = new Map<string, SyncState>();
    if (embedded) {
      for (const header of headers) {
        if (header.has_sync_state === true) stateByNo.set(str(header.no_pesanan), stateFrom(header));
      }
    } else {
      const loaded = await selectIn(this.sb, "sync_states", "no_pesanan", headers.map((header) => str(header.no_pesanan)), "membaca status sync");
      for (const row of loaded) stateByNo.set(str(row.no_pesanan), stateFrom(row));
    }
    const have = new Set(headers.map((header) => str(header.id)));
    const missingSynced = [...new Set([...stateByNo.values()]
      .map((state) => state.lastSyncedVersionId)
      .filter((id): id is string => Boolean(id))
      .filter((id) => !have.has(id)))];
    const extra = missingSynced.length
      ? await selectIn(this.sb, "order_versions", "id", missingSynced, "membaca versi tersinkron")
      : [];
    const versions = await this.hydrate([...headers, ...extra]);
    const byId = new Map(versions.map((version) => [version.id, version]));
    const versionIds = headers.map((header) => str(header.id));
    const nos = headers.map((header) => str(header.no_pesanan));
    const [batchRows, legacyRows] = await Promise.all([
      selectInAll(this.sb, "sync_batch_items", "version_id", versionIds, "membaca kegagalan sync"),
      orderSyncRows(this.sb, nos),
    ]);
    const batchByVersion = new Map<string, SyncAttempt[]>();
    for (const item of batchRows) {
      const versionId = strOrNull(item.version_id);
      if (!versionId) continue;
      const list = batchByVersion.get(versionId) ?? [];
      list.push({ at: str(item.created_at), status: str(item.status), error: strOrNull(item.error), versionId });
      batchByVersion.set(versionId, list);
    }
    const legacyByOrder = new Map<string, SyncAttempt[]>();
    for (const item of legacyRows) {
      const noPesanan = str(item.no_pesanan);
      const list = legacyByOrder.get(noPesanan) ?? [];
      list.push({ at: str(item.updated_at || item.synced_at), status: str(item.status), error: strOrNull(item.error) });
      legacyByOrder.set(noPesanan, list);
    }
    const rows: SyncReviewRow[] = [];
    for (const header of headers) {
      const version = byId.get(str(header.id));
      if (!version) continue;
      const state = stateByNo.get(version.noPesanan) ?? null;
      const synced = state?.lastSyncedVersionId ? byId.get(state.lastSyncedVersionId) ?? null : null;
      const row = reviewRow(version, synced, state);
      if (!row) continue;
      row.lastSyncError = syncFailureForVersion({
        versionId: version.id,
        versionCreatedAt: version.createdAt,
        batchItems: batchByVersion.get(version.id) ?? [],
        orderSyncs: legacyByOrder.get(version.noPesanan) ?? [],
      });
      rows.push(row);
    }
    return { rows, states: stateByNo };
  }

  async prepareSync(nos: string[]): Promise<PreparedSync[]> {
    const wanted = [...new Set(nos.filter(Boolean))];
    if (!wanted.length) return [];
    const headers = await mapInChunks(wanted, async (slice) => {
      const { data, error } = await this.sb.from("order_versions").select("*").in("no_pesanan", slice).eq("is_current", true);
      if (error) explain(error, "membaca pesanan sync");
      return (data ?? []) as Row[];
    });
    const { rows, states } = await this.assembleReview(headers);
    const byNo = new Map(rows.map((row) => [row.noPesanan, row]));
    const prepared: PreparedSync[] = [];
    for (const no of wanted) {
      const row = byNo.get(no);
      if (!row) continue;
      prepared.push({ row, state: states.get(no) ?? null });
    }
    return prepared;
  }

  async setDecision(noPesanan: string, decision: "confirmed" | "ignored", by: string): Promise<void> {
    void by;
    const version = await this.oneCurrent(noPesanan);
    const now = new Date().toISOString();
    const payload: Row = {
      no_pesanan: noPesanan,
      decision,
      decision_version_id: version.id,
      updated_at: now,
    };
    if (decision === "ignored") payload.synced_at = now;
    const { error } = await this.sb.from("sync_states").upsert(payload);
    if (error) explain(error, "menyimpan konfirmasi");
    if (decision === "ignored") await this.logSync({ actor: by, action: "ignore", noPesanan, note: "Abaikan sync" });
  }

  async beginSyncBatch(by: string, orderCount: number): Promise<SyncBatch> {
    const batch: SyncBatch = {
      id: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
      createdBy: by,
      orderCount,
      successCount: 0,
      failCount: 0,
      totalNilai: 0,
      revenue: 0,
      note: SYNC_BATCH_RUNNING,
    };
    const inserted = await this.sb.from("sync_batches").insert(batchRow(batch));
    if (inserted.error) explain(inserted.error, "menyimpan batch sync");
    return batch;
  }

  /**
   * One order's outcome, saved immediately after its Accurate call. sync_states goes first because it is what
   * takes the order out of the queue; the batch item and the counters follow. Idempotent on retry: the upsert
   * is keyed on no_pesanan and the item insert is only reached once the state is saved.
   */
  async recordSyncItem(batch: SyncBatch, by: string, item: SyncWrite): Promise<void> {
    const at = new Date().toISOString();
    if (item.status === "berhasil") {
      const { error } = await this.sb.from("sync_states").upsert({
        no_pesanan: item.noPesanan,
        last_synced_version_id: item.versionId,
        accurate_id: item.action === "delete" ? null : item.accurateId,
        accurate_number: item.action === "delete" ? null : item.accurateNumber,
        last_sync_status: item.action === "delete" ? "void" : "tersinkron",
        decision: null,
        decision_version_id: null,
        updated_at: at,
        synced_at: at,
      });
      if (error) explain(error, "menyimpan status sync");
    }
    const rows = await this.sb.from("sync_batch_items").insert({
      batch_id: batch.id,
      no_pesanan: item.noPesanan,
      version_id: item.versionId,
      category: item.category,
      action: item.action,
      status: item.status,
      accurate_id: item.accurateId,
      accurate_number: item.accurateNumber,
      error: item.error,
      created_at: at,
    });
    if (rows.error) explain(rows.error, "menyimpan detail sync");
    if (item.status === "berhasil") {
      batch.successCount += 1;
      const { data } = await this.sb.from("order_versions").select("total_nilai_pesanan,revenue").eq("id", item.versionId).maybeSingle();
      batch.totalNilai += num((data as Row | null)?.total_nilai_pesanan);
      batch.revenue += num((data as Row | null)?.revenue);
    } else {
      batch.failCount += 1;
    }
    // Counters and log lines are best effort: the order itself is already saved above.
    await this.sb.from("sync_batches").update(batchCounters(batch)).eq("id", batch.id);
    if (item.status === "berhasil") await this.logSync({ actor: by, action: "sync", noPesanan: item.noPesanan, note: item.note || SYNC_ITEM_DONE });
    else if (item.note) await this.logSync({ actor: by, action: "sync", noPesanan: item.noPesanan, note: item.note });
  }

  async loadSyncBatch(id: string): Promise<SyncBatch | null> {
    const { data, error } = await this.sb.from("sync_batches").select("*").eq("id", id).maybeSingle();
    if (error) explain(error, "membaca batch sync");
    if (!data) return null;
    const row = data as Row;
    return {
      id: str(row.id),
      createdAt: str(row.created_at),
      createdBy: strOrNull(row.created_by),
      orderCount: num(row.order_count),
      successCount: num(row.success_count),
      failCount: num(row.fail_count),
      totalNilai: num(row.total_nilai),
      revenue: num(row.revenue),
      note: str(row.note),
    };
  }

  async finishSyncBatch(batch: SyncBatch, note: string): Promise<SyncBatch> {
    batch.note = note;
    batch.orderCount = Math.max(batch.orderCount, batch.successCount + batch.failCount);
    const { error } = await this.sb.from("sync_batches").update({ ...batchCounters(batch), order_count: batch.orderCount }).eq("id", batch.id);
    if (error) explain(error, "menyimpan batch sync");
    return batch;
  }

  async currentStatuses(nos: string[]): Promise<Map<string, string>> {
    const wanted = [...new Set(nos.filter(Boolean))];
    const out = new Map<string, string>();
    if (!wanted.length) return out;
    const rows = await mapInChunks(wanted, async (slice) => {
      const { data, error } = await this.sb.from("order_versions").select("no_pesanan,status").in("no_pesanan", slice).eq("is_current", true);
      if (error) explain(error, "membaca status pesanan");
      return (data ?? []) as Row[];
    });
    for (const row of rows) out.set(str(row.no_pesanan), str(row.status));
    return out;
  }

  async logSync(entry: { actor: string | null; action: "sync" | "ignore" | "blocked"; noPesanan: string; note?: string }): Promise<void> {
    const { error } = await this.sb.from("sync_log").insert({
      actor: entry.actor,
      action: entry.action,
      no_pesanan: entry.noPesanan,
      note: entry.note ?? "",
    });
    if (error && /sync_log|schema cache|does not exist/i.test(error.message ?? "")) return;
    if (error) explain(error, "mencatat log sync");
  }

  async listSyncLog(): Promise<{ at: string; actor: string | null; action: string; noPesanan: string; note: string }[]> {
    const { data, error } = await this.sb.from("sync_log").select("*").order("created_at", { ascending: false }).limit(200);
    if (error) return [];
    return ((data ?? []) as Row[]).map(syncLogFrom);
  }

  async listSyncLogPage(query: { page: number; pageSize: number; q?: string; action?: string; from?: string; to?: string }) {
    const page = Math.max(0, query.page);
    const pageSize = Math.max(1, query.pageSize);
    const from = page * pageSize;
    let request = this.sb.from("sync_log").select("*", { count: "exact" }).order("created_at", { ascending: false }).order("id", { ascending: false });
    const q = (query.q ?? "").trim();
    if (q) request = request.ilike("no_pesanan", `%${escapeIlike(q)}%`);
    if (query.action) request = request.eq("action", query.action);
    if (query.from) request = request.gte("created_at", `${query.from}T00:00:00+07:00`);
    if (query.to) request = request.lte("created_at", `${query.to}T23:59:59+07:00`);
    const { data, error, count } = await request.range(from, from + pageSize - 1);
    if (error) return { log: [], total: 0, page, pageSize, lastSync: null };
    const recentSync = await this.sb.from("sync_log").select("*").eq("action", "sync").order("created_at", { ascending: false }).limit(20);
    const lastSync = lastSyncFrom(((recentSync.data ?? []) as Row[]).map(syncLogFrom).filter((row) => !isCustomerLog(row.note)));
    return {
      log: ((data ?? []) as Row[]).map(syncLogFrom),
      total: count ?? 0,
      page,
      pageSize,
      lastSync,
    };
  }

  async setDataStatus(noPesanan: string, dataStatus: "active" | "deleted"): Promise<void> {
    const current = await this.oneCurrent(noPesanan);
    if (dataStatus === "deleted") {
      const state = await must(this.sb.from("sync_states").select("*").eq("no_pesanan", noPesanan).maybeSingle(), "membaca status sync");
      const row = state as Row | null;
      const synced = Boolean(row && (row.last_sync_status === "tersinkron" || str(row.accurate_id)));
      const gate = canSoftDeleteOrder({ synced });
      if (!gate.ok) throw new AppError(gate.reason ?? "Tidak bisa dihapus.");
    }
    const { error } = await this.sb.from("order_versions").update({ data_status: dataStatus }).eq("id", current.id);
    if (error) explain(error, "mengubah status data");
  }

  async applyReturn(noPesanan: string, input: { status: string; returnCase: 1 | 2 | 3 | null; lost: { sku: string; qty: number }[] }, by: string): Promise<void> {
    const previous = await this.oneCurrent(noPesanan);
    const siblingNo = `${previous.noPesanan}-R`;
    const siblingRow = await this.sb.from("order_versions").select("*").eq("no_pesanan", siblingNo).eq("is_current", true).maybeSingle();
    const sibling = siblingRow.data ? (await this.hydrate([siblingRow.data as Row]))[0] : null;
    const built = buildReturnVersions(previous, sibling, { ...input, by, now: new Date().toISOString() });
    if (built.error) throw new AppError(built.error);
    const [original, nextSibling] = built.versions;
    await this.saveReplacement(previous, original);
    if (nextSibling && sibling) await this.saveReplacement(sibling, nextSibling);
    else if (nextSibling) {
      await this.writePlan({ versions: [nextSibling], changes: [], retireIds: [], reviews: [], unchanged: 0 }, null);
    }
  }

  async syncHistory() {
    const batches = await must(this.sb.from("sync_batches").select("*").order("created_at", { ascending: false }), "membaca riwayat");
    const items = await must(this.sb.from("sync_batch_items").select("*").order("created_at", { ascending: false }).limit(2000), "membaca item sync");
    return {
      batches: ((batches ?? []) as Row[]).map(batchFrom),
      items: ((items ?? []) as Row[]).map(itemFrom),
    };
  }

  async orderHistory(noPesanan: string) {
    const versions = await this.hydrate((await must(this.sb.from("order_versions").select("*").eq("no_pesanan", noPesanan).order("version_no"), "membaca riwayat pesanan") ?? []) as Row[]);
    const changes = await must(this.sb.from("order_changes").select("*").eq("no_pesanan", noPesanan), "membaca perubahan");
    const items = await must(this.sb.from("sync_batch_items").select("*").eq("no_pesanan", noPesanan), "membaca sync pesanan");
    return {
      versions,
      changes: ((changes ?? []) as Row[]).map(changeFrom),
      items: ((items ?? []) as Row[]).map(itemFrom),
    };
  }

  async listChannelMaps(): Promise<ChannelMapRow[]> {
    const data = await must(this.sb.from("channel_store_map").select("*").order("channel_raw"), "membaca mapping channel");
    return ((data ?? []) as Row[]).map((row) => ({
      id: str(row.id), channelRaw: str(row.channel_raw), storeRaw: str(row.store_raw),
      channel: str(row.channel), store: str(row.store_name), needsReview: Boolean(row.needs_review),
      mappedAt: optionalTime(row, "mapped_at"),
    }));
  }
  async saveChannelMap(row: Omit<ChannelMapRow, "id"> & { id?: string }) {
    const { error } = await this.sb.from("channel_store_map").upsert({
      id: row.id, channel_raw: row.channelRaw, store_raw: row.storeRaw, channel: row.channel, store_name: row.store, needs_review: row.needsReview,
      mapped_at: row.channel.trim() && row.store.trim() && !row.needsReview ? new Date().toISOString() : null,
    });
    if (error) explain(error, "menyimpan mapping channel");
  }
  async deleteChannelMap(id: string) {
    const { error } = await this.sb.from("channel_store_map").delete().eq("id", id);
    if (error) explain(error, "menghapus mapping channel");
  }
  async listProvinceMaps(): Promise<ProvinceMapRow[]> {
    const data = await must(this.sb.from("province_map").select("*").order("raw"), "membaca mapping provinsi");
    return ((data ?? []) as Row[]).map((row) => ({ id: str(row.id), raw: str(row.raw), official: str(row.official), needsReview: Boolean(row.needs_review), mappedAt: optionalTime(row, "mapped_at") }));
  }
  async saveProvinceMap(row: Omit<ProvinceMapRow, "id"> & { id?: string }) {
    const payload = { raw: row.raw, official: row.official, needs_review: row.needsReview, mapped_at: row.official.trim() && !row.needsReview ? new Date().toISOString() : null };
    const query = row.id
      ? this.sb.from("province_map").upsert({ ...payload, id: row.id })
      : this.sb.from("province_map").upsert(payload, { onConflict: "raw" });
    const { error } = await query;
    if (error) explain(error, "menyimpan mapping provinsi");
  }
  async listCityMaps(): Promise<CityMapRow[]> {
    const data = await must(this.sb.from("city_map").select("*").order("province_raw"), "membaca mapping kota");
    return ((data ?? []) as Row[]).map((row) => ({
      id: str(row.id), provinceRaw: str(row.province_raw), cityRaw: str(row.city_raw), official: str(row.official), needsReview: Boolean(row.needs_review), mappedAt: optionalTime(row, "mapped_at"),
    }));
  }
  async saveCityMap(row: Omit<CityMapRow, "id"> & { id?: string }) {
    const payload = { province_raw: row.provinceRaw, city_raw: row.cityRaw, official: row.official, needs_review: row.needsReview, mapped_at: row.official.trim() && !row.needsReview ? new Date().toISOString() : null };
    const query = row.id
      ? this.sb.from("city_map").upsert({ ...payload, id: row.id })
      : this.sb.from("city_map").upsert(payload, { onConflict: "province_raw,city_raw" });
    const { error } = await query;
    if (error) explain(error, "menyimpan mapping kota");
  }
  async saveGeoMaps(rows: { provinceRaw: string; cityRaw: string; provinceOfficial: string; cityOfficial: string }[]) {
    return writeGeoMaps(this, rows);
  }
  async listWeights(): Promise<BundleWeight[]> {
    const data = await must(this.sb.from("bundle_weights").select("*").order("bundle_key"), "membaca bobot");
    return ((data ?? []) as Row[]).map((row) => ({ id: str(row.id), bundleKey: str(row.bundle_key), bobot: num(row.bobot), updatedAt: str(row.updated_at), confirmedAt: optionalTime(row, "confirmed_at") }));
  }
  async upsertWeights(rows: { bundleKey: string; bobot: number }[], replace: boolean) {
    if (replace) {
      const { error } = await this.sb.from("bundle_weights").delete().neq("id", "00000000-0000-0000-0000-000000000000");
      if (error) explain(error, "mengosongkan bobot");
    }
    if (!rows.length) return 0;
    const now = new Date().toISOString();
    const { error } = await this.sb.from("bundle_weights").upsert(rows.map((row) => ({ bundle_key: row.bundleKey.trim(), bobot: row.bobot, updated_at: now, confirmed_at: now })), { onConflict: "bundle_key" });
    if (error) explain(error, "menyimpan bobot");
    return rows.length;
  }
  async updateWeight(id: string, patch: { bundleKey?: string; bobot?: number }) {
    const now = new Date().toISOString();
    const update: Row = { updated_at: now, confirmed_at: now };
    if (patch.bundleKey) update.bundle_key = patch.bundleKey.trim();
    if (patch.bobot != null) update.bobot = patch.bobot;
    const data = await must(this.sb.from("bundle_weights").update(update).eq("id", id).select("*").single(), "mengubah bobot");
    const row = data as Row;
    return { id: str(row.id), bundleKey: str(row.bundle_key), bobot: num(row.bobot), updatedAt: str(row.updated_at), confirmedAt: optionalTime(row, "confirmed_at") ?? now };
  }
  async deleteWeight(id: string) {
    const { error } = await this.sb.from("bundle_weights").delete().eq("id", id);
    if (error) explain(error, "menghapus bobot");
  }
  async listBundleComponents(): Promise<BundleComponent[]> {
    const { data, error } = await this.sb.from("bundle_components").select("*").order("bundle_sku").order("position");
    if (error) explainBundle(error, "membaca komponen paket");
    return ((data ?? []) as Row[]).map((row) => ({
      id: str(row.id),
      bundleSku: str(row.bundle_sku),
      sku: str(row.component_sku),
      qty: num(row.qty),
      weightPct: num(row.weight_pct),
      position: num(row.position),
      legacyKey: strOrNull(row.legacy_key),
      updatedAt: str(row.updated_at),
      confirmedAt: optionalTime(row, "confirmed_at"),
      needsReview: Boolean(row.needs_review),
      weightSource: row.weight_source === "auto" || row.weight_source === "import" ? row.weight_source : "manual",
      weightBasis: row.weight_basis === "price" || row.weight_basis === "equal" ? row.weight_basis : null,
    }));
  }
  async ensureAutoBundles(bundles: { bundleSku: string; basis: "price" | "equal"; components: { sku: string; qty: number; weightPct: number }[] }[]) {
    const prepared = prepareAutoBundles(bundles);
    const keys = (await this.listWeights()).map((row) => row.bundleKey);
    const ready = prepared.filter((bundle) => !coveredByLegacyWeight(bundle.bundleSku, bundle.components.map((row) => row.sku), keys));
    if (!ready.length) return [];
    const { data, error } = await this.sb.rpc("ensure_auto_bundle_components", {
      p: {
        bundles: ready.map((bundle) => ({
          bundleSku: bundle.bundleSku,
          basis: bundle.basis,
          components: bundle.components,
        })),
      },
    });
    if (error) explainBundle(error, "membuat bobot paket baru");
    const payload = typeof data === "string" ? JSON.parse(data) as { created?: unknown } : (data && typeof data === "object" ? data as { created?: unknown } : {});
    return Array.isArray(payload.created) ? payload.created.map((sku) => String(sku)).filter(Boolean) : [];
  }
  async saveBundle(bundleSku: string, components: { sku: string; qty: number; weightPct: number }[]) {
    const { error } = await this.sb.rpc("save_bundle_components", { p: { bundleSku: bundleSku.trim(), components } });
    if (error) explainBundle(error, "menyimpan komponen paket");
  }
  async deleteBundle(bundleSku: string) {
    const sku = bundleSku.trim();
    const existing = (await this.listBundleComponents()).filter((row) => row.bundleSku === sku);
    const keys = [sku, ...existing.flatMap((row) => [row.legacyKey, `${sku}-${row.sku}`].filter((key): key is string => Boolean(key)))];
    const { error } = await this.sb.from("bundle_components").delete().eq("bundle_sku", sku);
    if (error) explainBundle(error, "menghapus paket");
    const { error: weights } = await this.sb.from("bundle_weights").delete().in("bundle_key", [...new Set(keys)]);
    if (weights) explain(weights, "menghapus bobot lama");
  }
  async clearBundleComponents() {
    const { error } = await this.sb.from("bundle_components").delete().neq("id", "00000000-0000-0000-0000-000000000000");
    if (error) explainBundle(error, "mengosongkan komponen paket");
  }
  async listOrderedSkus() {
    const { data, error } = await this.sb.rpc("ordered_skus");
    if (error) explainBundle(error, "membaca SKU pesanan");
    if (!Array.isArray(data)) return [];
    return data.flatMap((row) => {
      if (typeof row === "string") return row ? [row] : [];
      if (row && typeof row === "object" && "sku" in row) {
        const sku = String((row as { sku?: unknown }).sku ?? "");
        return sku ? [sku] : [];
      }
      return [];
    });
  }
  async listReviews(): Promise<ReviewItem[]> {
    const data = await must(this.sb.from("review_items").select("*").order("created_at", { ascending: false }), "membaca review");
    return ((data ?? []) as Row[]).map((row) => ({
      id: str(row.id),
      kind: str(row.kind) as ReviewItem["kind"],
      rawKey: str(row.raw_key),
      detail: (row.detail && typeof row.detail === "object" ? row.detail : {}) as Record<string, string>,
      status: str(row.status) === "resolved" ? "resolved" : "open",
    }));
  }
  async resolveReview(id: string) {
    const now = new Date().toISOString();
    const { error } = await this.sb.from("review_items").update({ status: "resolved", resolved_at: now, updated_at: now }).eq("id", id);
    if (error && missingReviewTimes(error)) {
      // Migration 0040 not applied yet: close the review without the timestamps.
      const retry = await this.sb.from("review_items").update({ status: "resolved" }).eq("id", id);
      if (retry.error) explain(retry.error, "menutup review");
      return;
    }
    if (error) explain(error, "menutup review");
  }
  async geoOrderCounts(range?: { from?: string | null; to?: string | null }): Promise<GeoOrderCount[] | null> {
    const period = await this.sb.rpc("geo_order_counts_period", { p_from: range?.from || null, p_to: range?.to || null });
    const fallback = period.error && missingRpc(period.error, "geo_order_counts_period")
      ? await this.sb.rpc("geo_order_counts")
      : period;
    const { data, error } = fallback;
    if (error) {
      if (missingRpc(error, "geo_order_counts")) return null;
      explain(error, "menghitung pesanan per wilayah");
    }
    if (!Array.isArray(data)) return [];
    return data.map((row) => {
      const item = row as Row;
      return { province: str(item.province), city: str(item.city), orders: num(item.orders) };
    });
  }
  async listBundlePlaceholders(range?: { from?: string | null; to?: string | null }): Promise<BundlePlaceholder[]> {
    const period = await this.sb.rpc("bundle_missing_summary_period", { p_from: range?.from || null, p_to: range?.to || null });
    const fallback = period.error && missingRpc(period.error, "bundle_missing_summary_period")
      ? await this.sb.rpc("bundle_missing_summary")
      : period;
    const { data, error } = fallback;
    if (error) {
      if (missingRpc(error, "bundle_missing_summary")) return [];
      explainBundle(error, "membaca paket tanpa bobot");
    }
    if (!Array.isArray(data)) return [];
    return data
      .map((row) => {
        const item = row as Row;
        const skus = Array.isArray(item.component_skus) ? item.component_skus.map((sku) => String(sku).trim()).filter(Boolean) : [];
        return {
          bundleSku: str(item.bundle_sku).trim(),
          componentSkus: skus.sort((a, b) => a.localeCompare(b, "id")),
          orders: num(item.orders),
          firstDay: dayText(item.first_day),
          lastDay: dayText(item.last_day),
        };
      })
      .filter((row) => row.bundleSku)
      .sort((a, b) => a.bundleSku.localeCompare(b.bundleSku, "id"));
  }
  async bundleAffectedOrders(bundleSkus: string[]): Promise<BundleAffectedOrders> {
    const bundles = [...new Set(bundleSkus.map((sku) => sku.trim()).filter(Boolean))];
    if (!bundles.length) return { orders: 0, firstDay: null, lastDay: null };
    const { data, error } = await this.sb.rpc("bundle_affected_orders", { p_bundles: bundles });
    if (error) {
      if (missingRpc(error, "bundle_affected_orders")) return { orders: 0, firstDay: null, lastDay: null };
      explainBundle(error, "menghitung pesanan terdampak");
    }
    const row = (Array.isArray(data) ? data[0] : data) as Row | null | undefined;
    if (!row) return { orders: 0, firstDay: null, lastDay: null };
    return { orders: num(row.orders), firstDay: dayText(row.first_day), lastDay: dayText(row.last_day) };
  }
  async getSettings(): Promise<AppSettings> {
    const data = await must(this.sb.from("app_settings").select("data").eq("id", 1).maybeSingle(), "membaca pengaturan");
    return sanitizeSettings((data as Row | null)?.data ?? null);
  }
  async saveSettings(settings: AppSettings) {
    const clean = sanitizeSettings(settings);
    const { error } = await this.sb.from("app_settings").upsert({ id: 1, data: clean, updated_at: new Date().toISOString() });
    if (error) explain(error, "menyimpan pengaturan");
    return clean;
  }
  async getTokens(): Promise<AccurateTokens | null> {
    const data = await must(this.sb.from("accurate_tokens").select("*").eq("id", 1).maybeSingle(), "membaca token");
    const row = data as Row | null;
    if (!row?.access_token) return null;
    return {
      accessToken: str(row.access_token),
      refreshToken: strOrNull(row.refresh_token),
      expiresAt: strOrNull(row.expires_at),
      scope: strOrNull(row.scope),
      userEmail: strOrNull(row.user_email),
      updatedAt: str(row.updated_at),
    };
  }
  async saveTokens(tokens: AccurateTokens | null) {
    if (!tokens) {
      const { error } = await this.sb.from("accurate_tokens").delete().eq("id", 1);
      if (error) explain(error, "memutus Accurate");
      return;
    }
    const { error } = await this.sb.from("accurate_tokens").upsert({
      id: 1,
      access_token: tokens.accessToken,
      refresh_token: tokens.refreshToken,
      expires_at: tokens.expiresAt,
      scope: tokens.scope,
      user_email: tokens.userEmail,
      updated_at: tokens.updatedAt,
    });
    if (error) explain(error, "menyimpan token Accurate");
  }

  async findAccurateCustomer(nameKey: string): Promise<AccurateCustomerCache | null> {
    const { data, error } = await this.sb.from("accurate_customers").select("*").eq("name_key", nameKey).maybeSingle();
    if (error) explainCustomers(error, "membaca pelanggan Accurate");
    const row = data as Row | null;
    if (!row) return null;
    return {
      nameKey: str(row.name_key),
      name: str(row.name),
      customerNo: str(row.customer_no),
      accurateId: row.accurate_id == null || row.accurate_id === "" ? null : String(row.accurate_id),
      createdAt: str(row.created_at),
    };
  }

  async saveAccurateCustomer(row: AccurateCustomerCache): Promise<void> {
    const { error } = await this.sb.from("accurate_customers").upsert({
      name_key: row.nameKey,
      name: row.name,
      customer_no: row.customerNo,
      accurate_id: row.accurateId,
      created_at: row.createdAt,
    });
    if (error) explainCustomers(error, "menyimpan pelanggan Accurate");
  }

  async createManualOrder(version: OrderVersion): Promise<void> {
    const data = await must(this.sb.from("order_versions").select("id, version_no, is_current").eq("no_pesanan", version.noPesanan), "memeriksa nomor pesanan");
    const rows = (data ?? []) as Row[];
    if (rows.some((row) => Boolean(row.is_current))) throw new AppError("Nomor pesanan sudah ada.");
    const versionNo = rows.reduce((max, row) => Math.max(max, Number(row.version_no) || 0), 0) + 1;
    try {
      await this.writePlan({ versions: [{ ...version, versionNo }], changes: [], retireIds: [], reviews: [], unchanged: 0 }, null);
    } catch (error) {
      if (error instanceof AppError && /source_check|check constraint|violates check/i.test(error.message)) {
        throw new AppError("Jalankan supabase/migrations/0010_manual_master.sql di SQL Editor sebelum menambah pesanan manual.");
      }
      throw error;
    }
  }
}

function mapDashboardOrder(row: DashboardReport["unpaidOrders"] extends (infer T)[] | undefined ? T : never): NonNullable<DashboardReport["unpaidOrders"]>[number] {
  return {
    noPesanan: String(row.noPesanan ?? ""),
    day: String(row.day ?? ""),
    channel: String(row.channel ?? ""),
    storeName: String(row.storeName ?? ""),
    gross: Number(row.gross ?? 0),
    net: Number(row.net ?? 0),
    profit: Number(row.profit ?? 0),
    hpp: Number(row.hpp ?? 0),
    fee: Number(row.fee ?? 0),
    qty: Number(row.qty ?? 0),
    miss: Boolean(row.miss),
  };
}

function mapLossFacts(raw: Row): LossAnalysisFacts {
  const list = (value: unknown): Row[] => Array.isArray(value) ? value as Row[] : [];
  return {
    allOrders: num(raw.allOrders),
    orders: list(raw.orders).map((order): LossOrderFact => ({
      gross: num(order.gross),
      revenue: num(order.net),
      hpp: num(order.hpp),
      fee: num(order.fee),
      hppMissing: Boolean(order.hppMissing),
      profit: num(order.profit),
    })),
    byStoreChannel: list(raw.byStoreChannel).map((row): LossStoreChannelFact => ({
      store: str(row.store),
      channel: str(row.channel),
      lossOrders: num(row.lossOrders),
      allOrders: num(row.allOrders),
      loss: num(row.loss),
    })),
    bySku: list(raw.bySku).map((row): LossSkuFact => ({
      sku: str(row.sku),
      name: str(row.name),
      lossOrders: num(row.lossOrders),
      allOrders: num(row.allOrders),
      loss: num(row.loss),
      unitHpp: numOrNull(row.unitHpp),
      hppMissing: Boolean(row.hppMissing),
      channel: str(row.channel),
      feeRatio: numOrNull(row.feeRatio),
    })),
  };
}

function mapOrderRanks(raw: DashboardReport["topOrders"]): DashboardReport["topOrders"] {
  if (raw == null) return undefined;
  return {
    gross: (raw.gross ?? []).map(mapDashboardOrder),
    net: (raw.net ?? []).map(mapDashboardOrder),
    profit: (raw.profit ?? []).map(mapDashboardOrder),
  };
}

function numberGroup<T extends { gross: number; net: number; qty: number; orders: number; hpp?: number; fee?: number; profit?: number; mpNet?: number; mpCovered?: number; returnQty?: number; returnNet?: number; returnOrders?: number }>(row: T): T {
  return {
    ...row,
    gross: Number(row.gross),
    net: Number(row.net),
    qty: Number(row.qty),
    orders: Number(row.orders),
    hpp: Number(row.hpp ?? 0),
    fee: Number(row.fee ?? 0),
    profit: Number(row.profit ?? row.net ?? 0),
    mpNet: row.mpNet == null ? undefined : Number(row.mpNet),
    mpCovered: row.mpCovered == null ? undefined : Number(row.mpCovered),
    returnQty: row.returnQty == null ? undefined : Number(row.returnQty),
    returnNet: row.returnNet == null ? undefined : Number(row.returnNet),
    returnOrders: row.returnOrders == null ? undefined : Number(row.returnOrders),
  };
}

function mapOrderRow(row: OrderPageRow): OrderPageRow {
  const revenue = num(row.revenue ?? (row.revenuePerUnit ?? 0) * (row.qty ?? 0));
  const hppAmount = num(row.hppAmount ?? 0);
  const feeProduk = num(row.feeProduk ?? 0);
  const orderFee = num(row.orderFee ?? row.fee ?? 0);
  const profitProduk = num(row.profitProduk ?? row.grossProfit ?? revenue - hppAmount - feeProduk);
  const profit = num(row.profit ?? row.orderProfit ?? 0);
  return {
    ...row,
    flags: row.flags ?? [],
    qty: num(row.qty),
    revenue,
    hpp: row.hpp == null ? null : num(row.hpp),
    hppAmount,
    hppMissing: Boolean(row.hppMissing),
    feeProduk,
    orderFee,
    fee: orderFee,
    profitProduk,
    grossProfit: profitProduk,
    profit,
    orderProfit: profit,
    ...(row.classGross == null ? {} : { classGross: num(row.classGross) }),
    ...(row.classNet == null ? {} : { classNet: num(row.classNet) }),
    ...(row.classHpp == null ? {} : { classHpp: num(row.classHpp) }),
    ...(row.classFee == null ? {} : { classFee: num(row.classFee) }),
    ...(row.classHppMissing == null ? {} : { classHppMissing: Boolean(row.classHppMissing) }),
    pctHpp: numOrNull(row.pctHpp),
    pctFeeProduk: numOrNull(row.pctFeeProduk),
    pctFee: numOrNull(row.pctFee),
    pctProfit: numOrNull(row.pctProfit),
    paymentStatus: row.paymentStatus === "paid" || row.paymentStatus === "unpaid" || row.paymentStatus === "paid_selisih" ? row.paymentStatus : null,
    paidVia: row.paidVia === "manual" || row.paidVia === "settlement" ? row.paidVia : null,
    paidAt: row.paidAt || null,
    paidAtSource: row.paidAtSource === "payment" || row.paidAtSource === "settlement" ? row.paidAtSource : null,
  };
}

function mapDetailLine(row: OrderDetailLine): OrderDetailLine {
  return {
    lineId: String(row.lineId ?? ""),
    sku: String(row.sku ?? ""),
    productName: String(row.productName ?? ""),
    qty: num(row.qty),
    unitPrice: numOrNull(row.unitPrice),
    revenue: num(row.revenue),
    hpp: num(row.hpp),
    hppMissing: Boolean(row.hppMissing),
    feeShare: num(row.feeShare),
    profitProduk: num(row.profitProduk),
    pctHpp: numOrNull(row.pctHpp),
    pctFee: numOrNull(row.pctFee),
    pctProfit: numOrNull(row.pctProfit),
  };
}

function mapDetailFee(row: OrderDetailFee): OrderDetailFee {
  return {
    id: String(row.id ?? ""),
    sku: row.sku == null || row.sku === "" ? null : String(row.sku),
    feeGroup: String(row.feeGroup ?? ""),
    feeName: String(row.feeName ?? ""),
    amount: num(row.amount),
    reducesProfit: Boolean(row.reducesProfit),
    countsInProfit: Boolean(row.countsInProfit),
  };
}

function mapDetailPayment(row: OrderDetailPayment): OrderDetailPayment {
  return {
    id: String(row.id ?? ""),
    amount: num(row.amount),
    paidAt: String(row.paidAt ?? ""),
    method: String(row.method ?? ""),
    note: String(row.note ?? ""),
  };
}

function mapDetailVersion(row: OrderDetailVersion): OrderDetailVersion {
  return {
    id: String(row.id ?? ""),
    versionNo: num(row.versionNo),
    source: String(row.source ?? ""),
    createdAt: String(row.createdAt ?? ""),
    status: String(row.status ?? ""),
  };
}

function stateFrom(row: Row): SyncState {
  const decision = strOrNull(row.decision);
  return {
    noPesanan: str(row.no_pesanan),
    lastSyncedVersionId: strOrNull(row.last_synced_version_id),
    accurateId: strOrNull(row.accurate_id),
    accurateNumber: strOrNull(row.accurate_number),
    lastSyncStatus: (strOrNull(row.last_sync_status) as SyncState["lastSyncStatus"]) ?? null,
    decision: decision === "confirmed" || decision === "ignored" ? decision : null,
    decisionVersionId: strOrNull(row.decision_version_id),
    updatedAt: str(row.updated_at),
    syncedAt: optionalTime(row, "synced_at") ?? null,
  };
}

function optionalTime(row: Row, key: string): string | null | undefined {
  if (!(key in row)) return undefined;
  const value = row[key];
  return value ? String(value) : null;
}

function batchFrom(row: Row): SyncBatch {
  return {
    id: str(row.id),
    createdAt: str(row.created_at),
    createdBy: strOrNull(row.created_by),
    orderCount: num(row.order_count),
    successCount: num(row.success_count),
    failCount: num(row.fail_count),
    totalNilai: num(row.total_nilai),
    revenue: num(row.revenue),
    note: str(row.note),
  };
}

function itemFrom(row: Row): SyncBatchItem {
  return {
    id: str(row.id),
    batchId: str(row.batch_id),
    noPesanan: str(row.no_pesanan),
    versionId: str(row.version_id),
    category: str(row.category) as SyncBatchItem["category"],
    action: str(row.action) as SyncBatchItem["action"],
    status: str(row.status) === "gagal" ? "gagal" : "berhasil",
    accurateId: strOrNull(row.accurate_id),
    accurateNumber: strOrNull(row.accurate_number),
    error: strOrNull(row.error),
    createdAt: str(row.created_at),
  };
}

function changeFrom(row: Row): FieldChange {
  return {
    id: str(row.id),
    noPesanan: str(row.no_pesanan),
    fromVersionId: strOrNull(row.from_version_id),
    toVersionId: str(row.to_version_id),
    field: str(row.field),
    kind: str(row.kind) as FieldChange["kind"],
    oldValue: strOrNull(row.old_value),
    newValue: strOrNull(row.new_value),
  };
}

