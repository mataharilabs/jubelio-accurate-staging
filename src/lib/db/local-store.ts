import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { reviewsToInsert } from "@/lib/region/review-gate";
import path from "node:path";
import type { CleanLine } from "@/lib/cleanup/rapikan";
import { sanitizeSettings } from "@/lib/db/defaults";
import { affectedBundleOrders, summarizeMissingBundles } from "@/lib/domain/bundle-missing";
import { coveredByLegacyWeight, prepareAutoBundles } from "@/lib/domain/bundle-weight";
import { planCancels, planImport } from "@/lib/domain/plan";
import { shouldPersistImport } from "@/lib/jubelio/schedule";
import { pageOrderLines, type ListLine, type OrderMoneyFact } from "@/lib/domain/order-list";
import { applyLineEdit, diffVersions, orderRevenue } from "@/lib/domain/orders";
import { buildReturnVersions, canSoftDeleteOrder, needsAccurateSync, syncFailureForVersion } from "@/lib/domain/phase3";
import { pageSyncReview } from "@/lib/domain/sync-queue";
import { lastSyncFrom, pageSyncLog, type SyncLogRow } from "@/lib/domain/sync-log";
import { reportOf } from "@/lib/domain/aggregate";
import { extendedHpp } from "@/lib/fees/money";
import { attachMarketing } from "@/lib/marketing/dashboard";
import { reviewRow } from "@/lib/domain/review-rows";
import { SYNC_BATCH_RUNNING, type DataStore, type PreparedSync, type SyncReviewPage, type SyncReviewQuery, type SyncWrite } from "@/lib/db/store";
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
  OrderPage,
  OrderQuery,
  OrderVersion,
  ProvinceMapRow,
  ReviewItem,
  SyncBatch,
  SyncBatchItem,
  SyncReviewRow,
  SyncState,
} from "@/lib/db/types";
import { writeGeoMaps } from "@/lib/db/geo-maps";
import { accurateConfigured } from "@/lib/env";
import { AppError } from "@/lib/errors";

type LocalDB = {
  version: 2;
  imports: ImportRecord[];
  versions: OrderVersion[];
  changes: FieldChange[];
  syncStates: SyncState[];
  syncBatches: SyncBatch[];
  syncItems: SyncBatchItem[];
  weights: BundleWeight[];
  bundleComponents?: BundleComponent[];
  channels: ChannelMapRow[];
  provinces: ProvinceMapRow[];
  cities: CityMapRow[];
  reviews: ReviewItem[];
  settings: AppSettings;
  tokens: AccurateTokens | null;
  syncLogs?: { at: string; actor: string | null; action: "sync" | "ignore" | "blocked"; noPesanan: string; note: string }[];
  accurateCustomers?: AccurateCustomerCache[];
};

const FILE = path.join(process.cwd(), "data", "store-v2.json");

function emptyDb(): LocalDB {
  return {
    version: 2,
    imports: [],
    versions: [],
    changes: [],
    syncStates: [],
    syncBatches: [],
    syncItems: [],
    weights: [],
    channels: [],
    provinces: [],
    cities: [],
    reviews: [],
    settings: sanitizeSettings(null),
    tokens: null,
  };
}

function load(): LocalDB {
  try {
    const parsed = JSON.parse(readFileSync(FILE, "utf8")) as LocalDB;
    if (parsed.version !== 2) return emptyDb();
    parsed.settings = sanitizeSettings(parsed.settings);
    parsed.syncLogs = parsed.syncLogs ?? [];
    parsed.syncItems = parsed.syncItems ?? [];
    parsed.bundleComponents = parsed.bundleComponents ?? [];
    parsed.accurateCustomers = parsed.accurateCustomers ?? [];
    return parsed;
  } catch {
    return emptyDb();
  }
}

function save(db: LocalDB) {
  mkdirSync(path.dirname(FILE), { recursive: true });
  writeFileSync(FILE, JSON.stringify(db));
}

function currentMap(db: LocalDB): Map<string, OrderVersion> {
  const map = new Map<string, OrderVersion>();
  for (const version of db.versions) if (version.isCurrent) map.set(version.noPesanan, version);
  return map;
}

/** Insert only: an existing review (open or resolved) is left as is, and an approved map opens nothing. */
export function addReviews(db: Pick<LocalDB, "reviews" | "provinces" | "cities">, items: Omit<ReviewItem, "id" | "status">[]) {
  for (const item of reviewsToInsert(items, db.reviews, db.provinces, db.cities)) {
    db.reviews.push({ ...item, id: crypto.randomUUID(), status: "open" });
  }
}

export class LocalStore implements DataStore {
  mode = "local" as const;
  ephemeral = false;
  private db: LocalDB;

  constructor() {
    this.db = load();
  }

  private persist() {
    save(this.db);
  }

  async ensureSeeded(): Promise<void> {
    const { seedReferenceData, seedSampleSales } = await import("@/lib/sample-data");
    if (!this.db.weights.length || !this.db.channels.length) await seedReferenceData(this);
    if (!this.db.versions.length) await seedSampleSales(this);
  }

  async meta(): Promise<AppMeta> {
    const current = this.db.versions.filter((version) => version.isCurrent && version.source !== "cancel" && version.source !== "manual_delete");
    const last = [...this.db.imports].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    return {
      mode: this.mode,
      ephemeral: false,
      lastImportAt: last?.createdAt ?? null,
      orderCount: current.length,
      lineCount: current.reduce((sum, version) => sum + version.lines.length, 0),
      openReviews: this.db.reviews.filter((row) => row.status === "open").length,
      accurateConnected: Boolean(this.db.tokens?.accessToken),
      accurateConfigured: accurateConfigured(),
      accurateUser: this.db.tokens?.userEmail ?? null,
      ppnReportDate: this.db.settings.ppnReportDate || null,
    };
  }

  async dashboard(query: DashboardQuery): Promise<DashboardReport> {
    let names = new Map<string, string>();
    try {
      const { listProducts } = await import("@/lib/products/service");
      const products = await listProducts({ active: "all" });
      names = new Map(products.map((row) => [row.sku, row.name]));
    } catch {
      names = new Map();
    }
    const report = reportOf(this.db.versions, query, names);
    // Marketing is the Master Marketing Spending total for the same store, channel,
    // and period. It is not written onto SKU, brand, or province rows.
    return attachMarketing(report, query);
  }

  async filterOptions(): Promise<FilterOptions> {
    const versions = this.db.versions.filter((version) => version.isCurrent && version.source !== "cancel" && version.source !== "manual_delete");
    const uniq = (values: string[]) => [...new Set(values.filter(Boolean))].sort((a, b) => a.localeCompare(b, "id"));
    const days = versions.map((version) => version.day).filter(Boolean).sort();
    const seen = new Set<string>();
    const places: { province: string; city: string }[] = [];
    for (const version of versions) {
      if (!version.province && !version.city) continue;
      const key = `${version.province}\0${version.city}`;
      if (seen.has(key)) continue;
      seen.add(key);
      places.push({ province: version.province, city: version.city });
    }
    places.sort((a, b) => a.province.localeCompare(b.province, "id") || a.city.localeCompare(b.city, "id"));
    let brands: string[] = [];
    try {
      const { listProducts } = await import("@/lib/products/service");
      const products = await listProducts({ active: "all" });
      brands = uniq(products.map((product) => product.brandName ?? ""));
    } catch {
      brands = [];
    }
    return {
      channels: uniq(versions.map((version) => version.channel)),
      stores: uniq(versions.map((version) => version.storeName)),
      provinces: uniq(versions.map((version) => version.province)),
      cities: uniq(versions.map((version) => version.city)),
      statuses: uniq(versions.map((version) => version.status)),
      couriers: uniq(versions.map((version) => version.kurir)),
      skus: uniq(versions.flatMap((version) => version.lines.map((line) => line.sku))),
      brands,
      places,
      minDay: days[0] ?? null,
      maxDay: days.at(-1) ?? null,
    };
  }

  private async currentLines(brandFilter: boolean): Promise<ListLine[]> {
    let brands = new Map<string, string>();
    if (brandFilter) {
      const { listProducts } = await import("@/lib/products/service");
      const products = await listProducts({ active: "all" });
      brands = new Map(products.map((product) => [product.sku, product.brandName ?? ""]));
    }
    return this.db.versions
      .filter((version) => version.isCurrent && version.source !== "cancel" && version.source !== "manual_delete")
      .flatMap((version) => {
        const sync = this.db.syncStates.find((item) => item.noPesanan === version.noPesanan);
        return version.lines.map((line) => {
          const missing = line.unitCogs == null || !Number.isFinite(line.unitCogs);
          return {
            lineId: line.id,
            versionId: version.id,
            noPesanan: version.noPesanan,
            tanggal: version.tanggal,
            day: version.day,
            channel: version.channel,
            storeName: version.storeName,
            sku: line.sku,
            productName: line.productName,
            qty: line.qty,
            unitPrice: line.unitPrice,
            subTotal: line.subTotal,
            totalNilaiPesanan: version.totalNilaiPesanan,
            totalDiskon: version.totalDiskon,
            unitDiskon: line.unitDiskon,
            revenuePerUnit: line.revenuePerUnit,
            lineRevenue: (line.revenuePerUnit ?? 0) * line.qty,
            customerName: version.customerName,
            customerCode: version.customerCode,
            province: version.province,
            city: version.city,
            kurir: version.kurir,
            status: version.status,
            brand: brands.get(line.sku) ?? "",
            hpp: line.unitCogs,
            hppAmount: missing ? 0 : extendedHpp(line.unitCogs, line.qty),
            hppMissing: missing,
            lineFee: 0,
            dataStatus: version.dataStatus ?? "active",
            contentUpdatedAt: version.contentUpdatedAt ?? version.createdAt,
            returnCase: version.returnCase ?? null,
            parentNoPesanan: version.parentNoPesanan ?? null,
            lossSibling: Boolean(version.lossSibling),
            syncedAt: sync?.syncedAt ?? null,
            synced: Boolean(sync && (sync.lastSyncStatus === "tersinkron" || sync.accurateId)),
            source: version.source,
            flags: line.flags,
          } satisfies ListLine;
        });
      });
  }

  async listOrders(query: OrderQuery): Promise<OrderPage> {
    return pageOrderLines(await this.currentLines(Boolean(query.brands?.length)), new Map<string, OrderMoneyFact>(), query);
  }

  private projectVersion(version: OrderVersion, sync: SyncState | undefined): ListLine[] {
    return version.lines.map((line) => {
      const missing = line.unitCogs == null || !Number.isFinite(line.unitCogs);
      return {
        lineId: line.id,
        versionId: version.id,
        noPesanan: version.noPesanan,
        tanggal: version.tanggal,
        day: version.day,
        channel: version.channel,
        storeName: version.storeName,
        sku: line.sku,
        productName: line.productName,
        qty: line.qty,
        unitPrice: line.unitPrice,
        subTotal: line.subTotal,
        totalNilaiPesanan: version.totalNilaiPesanan,
        totalDiskon: version.totalDiskon,
        unitDiskon: line.unitDiskon,
        revenuePerUnit: line.revenuePerUnit,
        lineRevenue: (line.revenuePerUnit ?? 0) * line.qty,
        customerName: version.customerName,
        customerCode: version.customerCode,
        province: version.province,
        city: version.city,
        kurir: version.kurir,
        status: version.status,
        brand: "",
        hpp: line.unitCogs,
        hppAmount: missing ? 0 : extendedHpp(line.unitCogs, line.qty),
        hppMissing: missing,
        lineFee: 0,
        dataStatus: version.dataStatus ?? "active",
        contentUpdatedAt: version.contentUpdatedAt ?? version.createdAt,
        returnCase: version.returnCase ?? null,
        parentNoPesanan: version.parentNoPesanan ?? null,
        lossSibling: Boolean(version.lossSibling),
        syncedAt: sync?.syncedAt ?? null,
        synced: Boolean(sync && (sync.lastSyncStatus === "tersinkron" || sync.accurateId)),
        source: version.source,
        flags: line.flags,
      } satisfies ListLine;
    });
  }

  async orderDetail(noPesanan: string): Promise<OrderDetail> {
    const version = this.db.versions.find((row) => row.isCurrent && row.noPesanan === noPesanan && row.source !== "cancel" && row.source !== "manual_delete");
    if (!version) throw new AppError("Pesanan tidak ditemukan.", 404);
    const sync = this.db.syncStates.find((item) => item.noPesanan === noPesanan);
    const history = this.db.versions
      .filter((row) => row.noPesanan === noPesanan)
      .sort((a, b) => b.versionNo - a.versionNo)
      .map((row) => ({
        id: row.id,
        versionNo: row.versionNo,
        source: row.source,
        createdAt: row.createdAt,
        status: row.status,
      }));
    const projected = this.projectVersion(version, sync);
    const lines = pageOrderLines(projected, new Map<string, OrderMoneyFact>(), {
      day: null,
      q: "",
      dataStatus: "all",
      page: 0,
      pageSize: Math.max(1, projected.length),
    }).rows;
    const revenue = lines.reduce((sum, row) => sum + (row.revenue ?? 0), 0);
    const hpp = lines.reduce((sum, row) => sum + (row.hppAmount ?? 0), 0);
    const header = lines[0];
    return {
      found: true,
      noPesanan: version.noPesanan,
      day: version.day,
      tanggal: version.tanggal,
      channel: version.channel,
      storeName: version.storeName,
      status: version.status,
      customerName: version.customerName,
      customerCode: version.customerCode,
      province: version.province,
      city: version.city,
      kurir: version.kurir,
      dataStatus: version.dataStatus ?? "active",
      contentUpdatedAt: version.contentUpdatedAt ?? version.createdAt,
      returnCase: version.returnCase ?? null,
      lossSibling: Boolean(version.lossSibling),
      revenue,
      hpp,
      fee: header?.orderFee ?? 0,
      profit: header?.profit ?? revenue - hpp,
      paymentStatus: header?.paymentStatus ?? null,
      paidVia: null,
      paidAt: null,
      paidAtSource: null,
      syncedAt: sync?.syncedAt ?? null,
      synced: Boolean(sync && (sync.lastSyncStatus === "tersinkron" || sync.accurateId)),
      accurateId: sync?.accurateId ?? null,
      accurateNumber: sync?.accurateNumber ?? null,
      lines: lines.map((row) => ({
        lineId: row.lineId,
        sku: row.sku,
        productName: row.productName,
        qty: row.qty,
        unitPrice: row.unitPrice,
        revenue: row.revenue ?? 0,
        hpp: row.hppAmount ?? 0,
        hppMissing: Boolean(row.hppMissing),
        feeShare: row.feeProduk ?? 0,
        profitProduk: row.profitProduk ?? 0,
        pctHpp: row.pctHpp ?? null,
        pctFee: row.pctFee ?? null,
        pctProfit: row.pctProfit ?? null,
      })),
      fees: [],
      payments: [],
      versions: history,
    };
  }

  private commitPlan(plan: ReturnType<typeof planImport>, record: ImportRecord | null) {
    for (const id of plan.retireIds) {
      const version = this.db.versions.find((row) => row.id === id);
      if (version) version.isCurrent = false;
    }
    this.db.versions.push(...plan.versions);
    this.db.changes.push(...plan.changes);
    addReviews(this.db, plan.reviews);
    if (record) this.db.imports.push(record);
    this.persist();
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
    const createdAt = new Date().toISOString();
    const importId = crypto.randomUUID();
    const current = currentMap(this.db);
    const plan = planImport(current, lines, { importId, source: source === "clean" || source === "sample" ? "import_clean" : "import_raw", createdAt, createdBy: by, duplicate, protectManual: source === "api" });
    const keptCancels = source === "api" ? cancels.filter((cancel) => current.get(cancel.noPesanan)?.source !== "manual") : cancels;
    const cancelPlan = planCancels(current, keptCancels, { importId, createdAt, createdBy: by });
    const versions = [...plan.versions, ...cancelPlan.versions];
    const record: ImportRecord = {
      id: importId,
      filename,
      source,
      createdAt,
      createdBy: by,
      orderCount: new Set(lines.map((line) => line.noPesanan)).size,
      lineCount: lines.length,
      newVersions: versions.length,
      unchanged: plan.unchanged,
      fromDay: range.from,
      toDay: range.to,
    };
    this.commitPlan({
      versions,
      changes: [...plan.changes, ...cancelPlan.changes],
      retireIds: [...plan.retireIds, ...cancelPlan.retireIds],
      reviews: [...plan.reviews, ...cancelPlan.reviews],
      unchanged: plan.unchanged,
    }, shouldPersistImport(versions.length) ? record : null);
    return {
      importId,
      orders: record.orderCount,
      lines: lines.length,
      newVersions: versions.length,
      unchanged: plan.unchanged,
      dropped: cancels.length,
      reviews: plan.reviews.length,
    };
  }

  private replaceCurrent(previous: OrderVersion, next: OrderVersion) {
    previous.isCurrent = false;
    this.db.versions.push(next);
    this.db.changes.push(...diffVersions(previous, next));
    const state = this.db.syncStates.find((row) => row.noPesanan === next.noPesanan);
    if (state && state.decisionVersionId !== next.id) {
      state.decision = null;
      state.decisionVersionId = null;
    }
    this.persist();
  }

  async editLine(noPesanan: string, lineId: string, patch: { sku?: string; qty?: number; unitPrice?: number; city?: string }, by: string): Promise<void> {
    const previous = currentMap(this.db).get(noPesanan);
    if (!previous) throw new AppError("Pesanan tidak ditemukan.");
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
    this.replaceCurrent(previous, next);
  }

  async deleteLine(noPesanan: string, lineId: string, by: string): Promise<void> {
    const previous = currentMap(this.db).get(noPesanan);
    if (!previous) throw new AppError("Pesanan tidak ditemukan.");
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
    this.replaceCurrent(previous, next);
  }

  async syncReview(days: string[]): Promise<SyncReviewRow[]> {
    const wanted = new Set(days);
    const stateByNo = new Map(this.db.syncStates.map((row) => [row.noPesanan, row]));
    const versionById = new Map(this.db.versions.map((row) => [row.id, row]));
    const attemptsByNo = new Map<string, typeof this.db.syncItems>();
    for (const item of this.db.syncItems) {
      const list = attemptsByNo.get(item.noPesanan) ?? [];
      list.push(item);
      attemptsByNo.set(item.noPesanan, list);
    }
    const rows: SyncReviewRow[] = [];
    for (const version of this.db.versions) {
      if (!version.isCurrent) continue;
      if (wanted.size && !wanted.has(version.day)) continue;
      const state = stateByNo.get(version.noPesanan) ?? null;
      const synced = state?.lastSyncedVersionId ? versionById.get(state.lastSyncedVersionId) ?? null : null;
      const row = reviewRow(version, synced, state);
      if (!row) continue;
      const attempts = attemptsByNo.get(version.noPesanan) ?? [];
      row.lastSyncError = syncFailureForVersion({
        versionId: version.id,
        versionCreatedAt: version.createdAt,
        batchItems: attempts.map((item) => ({
          at: item.createdAt,
          status: item.status,
          error: item.error,
          versionId: item.versionId,
        })),
      });
      rows.push(row);
    }
    return rows.sort((a, b) => b.day.localeCompare(a.day) || a.noPesanan.localeCompare(b.noPesanan));
  }

  async syncReviewPage(query: SyncReviewQuery): Promise<SyncReviewPage> {
    const ppn = (await this.getSettings()).ppnReportDate || null;
    const rows = await this.syncReview(query.days ?? []);
    return pageSyncReview(rows, query, ppn);
  }

  async countSyncQueue(): Promise<number> {
    const stateByNo = new Map(this.db.syncStates.map((row) => [row.noPesanan, row]));
    const versionIds = new Set(this.db.versions.map((row) => row.id));
    let count = 0;
    for (const version of this.db.versions) {
      if (!version.isCurrent) continue;
      const state = stateByNo.get(version.noPesanan) ?? null;
      const baseline = Boolean(state?.lastSyncedVersionId && versionIds.has(state.lastSyncedVersionId));
      if (version.source === "manual_delete" && !baseline) continue;
      if (!needsAccurateSync({
        dataStatus: version.dataStatus,
        contentUpdatedAt: version.contentUpdatedAt,
        syncedAt: state?.syncedAt,
      })) continue;
      count += 1;
    }
    return count;
  }

  async prepareSync(nos: string[]): Promise<PreparedSync[]> {
    const wanted = [...new Set(nos.filter(Boolean))];
    if (!wanted.length) return [];
    const wantedSet = new Set(wanted);
    const stateByNo = new Map(this.db.syncStates.map((row) => [row.noPesanan, row]));
    const versionById = new Map(this.db.versions.map((row) => [row.id, row]));
    const currentByNo = new Map<string, OrderVersion>();
    for (const version of this.db.versions) {
      if (version.isCurrent && wantedSet.has(version.noPesanan)) currentByNo.set(version.noPesanan, version);
    }
    const attemptsByNo = new Map<string, typeof this.db.syncItems>();
    for (const item of this.db.syncItems) {
      if (!wantedSet.has(item.noPesanan)) continue;
      const list = attemptsByNo.get(item.noPesanan) ?? [];
      list.push(item);
      attemptsByNo.set(item.noPesanan, list);
    }
    const prepared: PreparedSync[] = [];
    for (const no of wanted) {
      const version = currentByNo.get(no);
      if (!version) continue;
      const state = stateByNo.get(no) ?? null;
      const synced = state?.lastSyncedVersionId ? versionById.get(state.lastSyncedVersionId) ?? null : null;
      const row = reviewRow(version, synced, state);
      if (!row) continue;
      const attempts = attemptsByNo.get(no) ?? [];
      row.lastSyncError = syncFailureForVersion({
        versionId: version.id,
        versionCreatedAt: version.createdAt,
        batchItems: attempts.map((item) => ({
          at: item.createdAt,
          status: item.status,
          error: item.error,
          versionId: item.versionId,
        })),
      });
      prepared.push({ row, state });
    }
    return prepared;
  }

  async setDecision(noPesanan: string, decision: "confirmed" | "ignored", by: string): Promise<void> {
    const version = currentMap(this.db).get(noPesanan);
    if (!version) throw new AppError("Pesanan tidak ditemukan.");
    const now = new Date().toISOString();
    const existing = this.db.syncStates.find((row) => row.noPesanan === noPesanan);
    if (existing) {
      existing.decision = decision;
      existing.decisionVersionId = version.id;
      existing.updatedAt = now;
      if (decision === "ignored") existing.syncedAt = now;
    } else {
      this.db.syncStates.push({
        noPesanan,
        lastSyncedVersionId: null,
        accurateId: null,
        accurateNumber: null,
        lastSyncStatus: null,
        decision,
        decisionVersionId: version.id,
        updatedAt: now,
        syncedAt: decision === "ignored" ? now : null,
      });
    }
    if (decision === "ignored") await this.logSync({ actor: by, action: "ignore", noPesanan, note: "Abaikan sync" });
    this.persist();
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
    this.db.syncBatches.unshift(batch);
    this.persist();
    return batch;
  }

  async recordSyncItem(batch: SyncBatch, by: string, item: SyncWrite): Promise<void> {
    const at = new Date().toISOString();
    const version = this.db.versions.find((row) => row.id === item.versionId);
    this.db.syncItems.push({
      id: crypto.randomUUID(),
      batchId: batch.id,
      noPesanan: item.noPesanan,
      versionId: item.versionId,
      category: item.category,
      action: item.action,
      status: item.status,
      accurateId: item.accurateId,
      accurateNumber: item.accurateNumber,
      error: item.error,
      createdAt: at,
    });
    if (item.status === "berhasil") {
      batch.successCount += 1;
      batch.totalNilai += version?.totalNilaiPesanan ?? 0;
      batch.revenue += version?.revenue ?? 0;
      const state = this.db.syncStates.find((row) => row.noPesanan === item.noPesanan);
      const next: SyncState = {
        noPesanan: item.noPesanan,
        lastSyncedVersionId: item.action === "delete" ? state?.lastSyncedVersionId ?? item.versionId : item.versionId,
        accurateId: item.action === "delete" ? null : item.accurateId,
        accurateNumber: item.action === "delete" ? null : item.accurateNumber,
        lastSyncStatus: item.action === "delete" ? "void" : "tersinkron",
        decision: null,
        decisionVersionId: null,
        updatedAt: at,
        syncedAt: at,
      };
      if (state) Object.assign(state, next);
      else this.db.syncStates.push(next);
      await this.logSync({ actor: by, action: "sync", noPesanan: item.noPesanan, note: item.note || "Selesai" });
    } else {
      batch.failCount += 1;
      if (item.note) await this.logSync({ actor: by, action: "sync", noPesanan: item.noPesanan, note: item.note });
    }
    this.persist();
  }

  async loadSyncBatch(id: string): Promise<SyncBatch | null> {
    return this.db.syncBatches.find((row) => row.id === id) ?? null;
  }

  async finishSyncBatch(batch: SyncBatch, note: string): Promise<SyncBatch> {
    batch.note = note;
    batch.orderCount = Math.max(batch.orderCount, batch.successCount + batch.failCount);
    this.persist();
    return batch;
  }

  async currentStatuses(nos: string[]): Promise<Map<string, string>> {
    const wanted = new Set(nos.filter(Boolean));
    const out = new Map<string, string>();
    for (const version of this.db.versions) {
      if (version.isCurrent && wanted.has(version.noPesanan)) out.set(version.noPesanan, version.status);
    }
    return out;
  }

  async syncHistory() {
    return { batches: this.db.syncBatches, items: this.db.syncItems };
  }

  async orderHistory(noPesanan: string) {
    return {
      versions: this.db.versions.filter((version) => version.noPesanan === noPesanan).sort((a, b) => a.versionNo - b.versionNo),
      changes: this.db.changes.filter((change) => change.noPesanan === noPesanan),
      items: this.db.syncItems.filter((item) => item.noPesanan === noPesanan),
    };
  }

  async listChannelMaps() { return this.db.channels; }
  async saveChannelMap(row: Omit<ChannelMapRow, "id"> & { id?: string }) {
    const id = row.id || crypto.randomUUID();
    const mappedAt = row.channel.trim() && row.store.trim() && !row.needsReview ? new Date().toISOString() : null;
    const next = { ...row, id, needsReview: row.needsReview ?? false, mappedAt };
    const index = this.db.channels.findIndex((item) => item.id === id || (item.channelRaw === row.channelRaw && item.storeRaw === row.storeRaw));
    if (index >= 0) this.db.channels[index] = { ...this.db.channels[index], ...next, id: this.db.channels[index].id };
    else this.db.channels.push(next);
    this.persist();
  }
  async deleteChannelMap(id: string) {
    this.db.channels = this.db.channels.filter((row) => row.id !== id);
    this.persist();
  }
  async listProvinceMaps() { return this.db.provinces; }
  async saveProvinceMap(row: Omit<ProvinceMapRow, "id"> & { id?: string }) {
    const id = row.id || crypto.randomUUID();
    const index = this.db.provinces.findIndex((item) => item.id === id || item.raw === row.raw);
    const mappedAt = row.official.trim() && !row.needsReview ? new Date().toISOString() : null;
    const next = { ...row, id, needsReview: row.needsReview ?? false, mappedAt };
    if (index >= 0) this.db.provinces[index] = { ...this.db.provinces[index], ...next, id: this.db.provinces[index].id };
    else this.db.provinces.push(next);
    this.persist();
  }
  async listCityMaps() { return this.db.cities; }
  async saveCityMap(row: Omit<CityMapRow, "id"> & { id?: string }) {
    const id = row.id || crypto.randomUUID();
    const index = this.db.cities.findIndex((item) => item.id === id || (item.provinceRaw === row.provinceRaw && item.cityRaw === row.cityRaw));
    const mappedAt = row.official.trim() && !row.needsReview ? new Date().toISOString() : null;
    const next = { ...row, id, needsReview: row.needsReview ?? false, mappedAt };
    if (index >= 0) this.db.cities[index] = { ...this.db.cities[index], ...next, id: this.db.cities[index].id };
    else this.db.cities.push(next);
    this.persist();
  }
  async saveGeoMaps(rows: { provinceRaw: string; cityRaw: string; provinceOfficial: string; cityOfficial: string }[]) {
    return writeGeoMaps(this, rows);
  }
  async listWeights() { return this.db.weights; }
  async upsertWeights(rows: { bundleKey: string; bobot: number }[], replace: boolean) {
    if (replace) this.db.weights = [];
    const now = new Date().toISOString();
    for (const row of rows) {
      const key = row.bundleKey.trim();
      if (!key) continue;
      const existing = this.db.weights.find((item) => item.bundleKey === key);
      if (existing) {
        existing.bobot = row.bobot;
        existing.updatedAt = now;
        existing.confirmedAt = now;
      } else {
        this.db.weights.push({ id: crypto.randomUUID(), bundleKey: key, bobot: row.bobot, updatedAt: now, confirmedAt: now });
      }
    }
    this.persist();
    return rows.length;
  }
  async updateWeight(id: string, patch: { bundleKey?: string; bobot?: number }) {
    const row = this.db.weights.find((item) => item.id === id);
    if (!row) throw new AppError("Bobot tidak ditemukan.");
    if (patch.bundleKey) row.bundleKey = patch.bundleKey.trim();
    if (patch.bobot != null) row.bobot = patch.bobot;
    row.updatedAt = new Date().toISOString();
    row.confirmedAt = row.updatedAt;
    this.persist();
    return row;
  }
  async deleteWeight(id: string) {
    this.db.weights = this.db.weights.filter((row) => row.id !== id);
    this.persist();
  }
  async listBundleComponents() {
    return (this.db.bundleComponents ?? []).map((row) => ({
      ...row,
      needsReview: Boolean(row.needsReview),
      weightSource: row.weightSource === "auto" || row.weightSource === "import" ? row.weightSource : "manual" as const,
      weightBasis: row.weightBasis === "price" || row.weightBasis === "equal" ? row.weightBasis : null,
    }));
  }
  async ensureAutoBundles(bundles: { bundleSku: string; basis: "price" | "equal"; components: { sku: string; qty: number; weightPct: number }[] }[]) {
    const existing = new Set((this.db.bundleComponents ?? []).map((row) => row.bundleSku));
    const keys = this.db.weights.map((row) => row.bundleKey);
    const ready = prepareAutoBundles(bundles, existing).filter((bundle) => !coveredByLegacyWeight(bundle.bundleSku, bundle.components.map((row) => row.sku), keys));
    if (!ready.length) return [];
    const now = new Date().toISOString();
    const created: string[] = [];
    for (const bundle of ready) {
      const rows = bundle.components.map((row, index) => ({
        id: crypto.randomUUID(),
        bundleSku: bundle.bundleSku,
        sku: row.sku.trim(),
        qty: row.qty,
        weightPct: row.weightPct,
        position: index,
        legacyKey: `${bundle.bundleSku}-${row.sku.trim()}`,
        updatedAt: now,
        confirmedAt: null,
        needsReview: true,
        weightSource: "auto" as const,
        weightBasis: bundle.basis,
      }));
      this.db.bundleComponents = [...(this.db.bundleComponents ?? []), ...rows];
      created.push(bundle.bundleSku);
    }
    this.persist();
    return created;
  }
  async saveBundle(bundleSku: string, components: { sku: string; qty: number; weightPct: number }[]) {
    const sku = bundleSku.trim();
    if (!sku) throw new AppError("SKU paket wajib diisi.");
    const now = new Date().toISOString();
    const next = components.map((row, index) => ({
      id: crypto.randomUUID(),
      bundleSku: sku,
      sku: row.sku.trim(),
      qty: row.qty,
      weightPct: row.weightPct,
      position: index,
      legacyKey: `${sku}-${row.sku.trim()}`,
      updatedAt: now,
      confirmedAt: now,
      needsReview: false,
      weightSource: "manual" as const,
      weightBasis: null,
    }));
    const kept = (this.db.bundleComponents ?? []).filter((row) => row.bundleSku !== sku);
    this.db.bundleComponents = [...kept, ...next];
    this.persist();
  }
  async deleteBundle(bundleSku: string) {
    const sku = bundleSku.trim();
    const rows = (this.db.bundleComponents ?? []).filter((row) => row.bundleSku === sku);
    const keys = new Set<string>([sku]);
    for (const row of rows) {
      if (row.legacyKey) keys.add(row.legacyKey);
      keys.add(`${sku}-${row.sku}`);
    }
    this.db.bundleComponents = (this.db.bundleComponents ?? []).filter((row) => row.bundleSku !== sku);
    this.db.weights = this.db.weights.filter((row) => !keys.has(row.bundleKey));
    this.persist();
  }
  async clearBundleComponents() {
    this.db.bundleComponents = [];
    this.persist();
  }
  async listOrderedSkus() {
    const skus = new Set<string>();
    for (const version of this.db.versions) {
      for (const line of version.lines) if (line.sku) skus.add(line.sku);
    }
    return [...skus];
  }
  async listReviews() { return this.db.reviews; }
  async resolveReview(id: string) {
    const row = this.db.reviews.find((item) => item.id === id);
    if (row) {
      const now = new Date().toISOString();
      row.status = "resolved";
      row.resolvedAt = now;
      row.updatedAt = now;
    }
    this.persist();
  }
  async geoOrderCounts(range?: { from?: string | null; to?: string | null }): Promise<GeoOrderCount[] | null> {
    const map = new Map<string, GeoOrderCount>();
    for (const version of this.db.versions) {
      if (!version.isCurrent || (version.dataStatus ?? "active") !== "active") continue;
      if (range?.from && version.day < range.from) continue;
      if (range?.to && version.day > range.to) continue;
      const province = version.province ?? "";
      const city = version.city ?? "";
      const key = `${province}\u0000${city}`;
      const row = map.get(key) ?? { province, city, orders: 0 };
      row.orders += 1;
      map.set(key, row);
    }
    return [...map.values()];
  }
  async listBundlePlaceholders(range?: { from?: string | null; to?: string | null }): Promise<BundlePlaceholder[]> {
    const existing = new Set((this.db.bundleComponents ?? []).map((row) => row.bundleSku));
    const lines = this.currentBundleLines().filter((line) => {
      if (range?.from && (line.day ?? "") < range.from) return false;
      if (range?.to && (line.day ?? "") > range.to) return false;
      return true;
    });
    return summarizeMissingBundles(lines, existing);
  }
  async bundleAffectedOrders(bundleSkus: string[]): Promise<BundleAffectedOrders> {
    return affectedBundleOrders(this.currentBundleLines(), bundleSkus);
  }
  private currentBundleLines() {
    const lines: { bundleKey: string | null; sku: string; missingWeight: boolean; versionId: string; day: string | null }[] = [];
    for (const version of this.db.versions) {
      if (!version.isCurrent) continue;
      for (const line of version.lines) {
        lines.push({
          bundleKey: line.bundleKey,
          sku: line.sku,
          missingWeight: line.missingWeight,
          versionId: version.id,
          day: version.day || null,
        });
      }
    }
    return lines;
  }
  async getSettings() { return this.db.settings; }
  async saveSettings(settings: AppSettings) {
    this.db.settings = sanitizeSettings(settings);
    this.persist();
    return this.db.settings;
  }
  async getTokens() { return this.db.tokens; }
  async saveTokens(tokens: AccurateTokens | null) {
    this.db.tokens = tokens;
    this.persist();
  }
  async currentVersions() {
    return this.db.versions.filter((version) => version.isCurrent);
  }

  async logSync(entry: { actor: string | null; action: "sync" | "ignore" | "blocked"; noPesanan: string; note?: string }): Promise<void> {
    this.db.syncLogs = this.db.syncLogs ?? [];
    this.db.syncLogs.unshift({ at: new Date().toISOString(), actor: entry.actor, action: entry.action, noPesanan: entry.noPesanan, note: entry.note ?? "" });
    this.persist();
  }

  async listSyncLog() {
    return this.db.syncLogs ?? [];
  }

  async listSyncLogPage(query: { page: number; pageSize: number; q?: string; action?: string; from?: string; to?: string }) {
    const rows = ((this.db.syncLogs ?? []) as SyncLogRow[]).filter((row) => {
      const day = row.at.slice(0, 10);
      if (query.from && day < query.from) return false;
      if (query.to && day > query.to) return false;
      return true;
    });
    return { ...pageSyncLog(rows, query), lastSync: lastSyncFrom(rows) };
  }

  async setDataStatus(noPesanan: string, dataStatus: "active" | "deleted"): Promise<void> {
    const current = currentMap(this.db).get(noPesanan);
    if (!current) throw new AppError("Pesanan tidak ditemukan.");
    if (dataStatus === "deleted") {
      const state = this.db.syncStates.find((row) => row.noPesanan === noPesanan);
      const gate = canSoftDeleteOrder({ synced: Boolean(state && (state.lastSyncStatus === "tersinkron" || state.accurateId)) });
      if (!gate.ok) throw new AppError(gate.reason ?? "Tidak bisa dihapus.");
    }
    current.dataStatus = dataStatus;
    this.persist();
  }

  async applyReturn(noPesanan: string, input: { status: string; returnCase: 1 | 2 | 3 | null; lost: { sku: string; qty: number }[] }, by: string): Promise<void> {
    const previous = currentMap(this.db).get(noPesanan);
    if (!previous) throw new AppError("Pesanan tidak ditemukan.");
    const sibling = currentMap(this.db).get(`${previous.noPesanan}-R`) ?? null;
    const built = buildReturnVersions(previous, sibling, { ...input, by, now: new Date().toISOString() });
    if (built.error) throw new AppError(built.error);
    const [original, nextSibling] = built.versions;
    this.replaceCurrent(previous, original);
    if (nextSibling && sibling) this.replaceCurrent(sibling, nextSibling);
    else if (nextSibling) this.db.versions.push(nextSibling);
    this.persist();
  }

  async findAccurateCustomer(nameKey: string): Promise<AccurateCustomerCache | null> {
    return (this.db.accurateCustomers ?? []).find((row) => row.nameKey === nameKey) ?? null;
  }

  async saveAccurateCustomer(row: AccurateCustomerCache): Promise<void> {
    const rows = this.db.accurateCustomers ?? [];
    const index = rows.findIndex((item) => item.nameKey === row.nameKey);
    if (index >= 0) rows[index] = row;
    else rows.unshift(row);
    this.db.accurateCustomers = rows;
    this.persist();
  }

  async createManualOrder(version: OrderVersion): Promise<void> {
    const history = this.db.versions.filter((row) => row.noPesanan === version.noPesanan);
    if (history.some((row) => row.isCurrent)) throw new AppError("Nomor pesanan sudah ada.");
    const versionNo = history.reduce((max, row) => Math.max(max, row.versionNo), 0) + 1;
    this.db.versions.push({ ...version, versionNo });
    this.persist();
  }
}
