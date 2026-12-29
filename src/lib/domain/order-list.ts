import type { OrderPage, OrderPageRow, OrderQuery } from "@/lib/db/types";
import { lossAnalysisFacts, presentLossAnalysis, type LossPopulationOrder, type LossPopulationSku } from "@/lib/domain/loss-cause";
import { isCancelledStatus } from "@/lib/fees/money";
import { clampPageSize } from "@/lib/page-size";
import { lastNDays, needsAccurateSync } from "@/lib/domain/phase3";
import { looksLikeOrderNo } from "@/lib/list-page";

/** Manual payment vs order revenue. A gap of Rp 1 or less is still Paid. */
export const SELISIH_TOLERANCE_RP = 1;

export type PaymentStatus = "unpaid" | "paid" | "paid_selisih";
export type PaidAtSource = "payment" | "settlement";
export type OrderSpecial = "profit" | "loss" | "zero" | "hppMissing";
export type PeriodPreset = "" | "month" | "prev" | "oct2026" | "d7" | "d30" | "custom" | "all";

export const ORDER_COLUMNS = [
  { id: "noPesanan", label: "No. pesanan", numeric: false, defaultVisible: true },
  { id: "day", label: "Tgl pesanan", numeric: true, defaultVisible: true },
  { id: "channel", label: "Channel", numeric: false, defaultVisible: true },
  { id: "store", label: "Toko", numeric: false, defaultVisible: true },
  { id: "sku", label: "SKU", numeric: false, defaultVisible: true },
  { id: "qty", label: "Qty", numeric: true, defaultVisible: true },
  { id: "paymentStatus", label: "Status Pembayaran", numeric: false, defaultVisible: true },
  { id: "paidAt", label: "Tgl Pembayaran", numeric: true, defaultVisible: true },
  { id: "sync", label: "Status Sync", numeric: false, defaultVisible: true },
  { id: "syncedAt", label: "Tgl Sync", numeric: true, defaultVisible: true },
  { id: "dataStatus", label: "Status Data", numeric: false, defaultVisible: true },
  { id: "status", label: "Status Pesanan", numeric: false, defaultVisible: true },
  { id: "revenue", label: "Revenue", numeric: true, defaultVisible: true },
  { id: "hpp", label: "HPP", numeric: true, defaultVisible: true },
  { id: "feeProduk", label: "Biaya Platform Produk", numeric: true, defaultVisible: false },
  { id: "orderFee", label: "Total Biaya Platform", numeric: true, defaultVisible: true },
  { id: "profitProduk", label: "Profit Produk", numeric: true, defaultVisible: true },
  { id: "profit", label: "Profit Pesanan", numeric: true, defaultVisible: true },
  { id: "pctHpp", label: "% HPP", numeric: true, defaultVisible: true },
  { id: "pctFeeProduk", label: "% Biaya Platform Produk", numeric: true, defaultVisible: false },
  { id: "pctFee", label: "% Biaya Platform", numeric: true, defaultVisible: true },
  { id: "pctProfit", label: "% Profit", numeric: true, defaultVisible: true },
  { id: "province", label: "Provinsi", numeric: false, defaultVisible: true },
  { id: "city", label: "Kota", numeric: false, defaultVisible: true },
] as const;

export type OrderColumnId = (typeof ORDER_COLUMNS)[number]["id"];
export const ORDER_COLUMNS_KEY = "cols:orders";

const SORT_FIELDS = new Set<string>(ORDER_COLUMNS.map((column) => column.id));
/** Penjualan Kotor on a line. Not a chooser column; dashboard links sort by it. */
const EXTRA_SORT_FIELDS = new Set<string>(["gross"]);

export type OrderSortField = OrderColumnId | "gross";

function isSortField(field: string): field is OrderSortField {
  return SORT_FIELDS.has(field) || EXTRA_SORT_FIELDS.has(field);
}

const GMV_FEE_NAMES = new Set(["biaya iklan gmv max", "voucher gmv max"]);

/** Platform fee that reduces profit. PPh (reducesProfit false) and GMV Max ads do not. */
export function feeCountsInProfit(reducesProfit: boolean, name: string | null | undefined): boolean {
  return reducesProfit && !GMV_FEE_NAMES.has((name ?? "").replace(/\s+/g, " ").trim().toLowerCase());
}

/** Line profit. Marketing is not subtracted. */
export function lineProfitProduk(revenue: number, hpp: number, fee: number): number {
  return revenue - hpp - fee;
}

/** Order profit over every current line: revenue − HPP − reducing platform fee. Marketing is not subtracted. */
export function orderProfitAmount(revenue: number, hpp: number, fee: number): number {
  return revenue - hpp - fee;
}

/** Line percentages. `% Biaya Platform Produk` is this line's fee share over line revenue. */
export function linePercents(revenue: number, hpp: number, fee: number): { pctHpp: number | null; pctFeeProduk: number | null; pctProfit: number | null } {
  if (!revenue) return { pctHpp: null, pctFeeProduk: null, pctProfit: null };
  const profit = lineProfitProduk(revenue, hpp, fee);
  return {
    pctHpp: (hpp / revenue) * 100,
    pctFeeProduk: (fee / revenue) * 100,
    pctProfit: (profit / revenue) * 100,
  };
}

/** `% Biaya Platform` on the list: order fee over order revenue, repeated on every line. */
export function orderFeePercent(orderRevenue: number, orderFee: number): number | null {
  if (!orderRevenue) return null;
  return (orderFee / orderRevenue) * 100;
}

export function defaultOrderColumns(): OrderColumnId[] {
  return ORDER_COLUMNS.filter((column) => column.defaultVisible).map((column) => column.id);
}

export function paymentStatusOf(input: {
  revenue: number;
  hasFee: boolean;
  paymentSum: number | null;
  cancelled: boolean;
}): PaymentStatus | null {
  if (input.paymentSum != null && Math.abs(input.paymentSum - input.revenue) > SELISIH_TOLERANCE_RP) return "paid_selisih";
  if (input.hasFee || input.paymentSum != null) return "paid";
  if (!input.cancelled && input.revenue !== 0) return "unpaid";
  return null;
}

export function paidViaOf(input: { hasFee: boolean; paymentSum: number | null }): "settlement" | "manual" | null {
  if (input.hasFee) return "settlement";
  if (input.paymentSum != null) return "manual";
  return null;
}

export function paymentStatusLabel(status: PaymentStatus | null | undefined): string {
  if (status === "unpaid") return "Belum bayar";
  if (status === "paid") return "Lunas";
  if (status === "paid_selisih") return "Lunas (ada selisih)";
  return "—";
}

export function syncLabel(input: { dataStatus?: string | null; contentUpdatedAt?: string | null; syncedAt?: string | null }): "Perlu sync" | "Sudah sync" | "—" {
  if (input.dataStatus === "deleted") return "—";
  return needsAccurateSync(input) ? "Perlu sync" : "Sudah sync";
}

export function signedClass(value: number | null | undefined): "" | "up" | "dn" {
  if (value == null || !Number.isFinite(value) || value === 0) return "";
  return value > 0 ? "up" : "dn";
}

export function formatPct(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return `${new Intl.NumberFormat("id-ID", { maximumFractionDigits: 2 }).format(value)}%`;
}

export function parseSort(raw: string | null | undefined): { field: OrderSortField; desc: boolean } {
  const text = (raw ?? "").trim();
  if (!text) return { field: "day", desc: true };
  if (text === "profit") return { field: "profit", desc: false };
  const desc = text.startsWith("-");
  const field = (desc ? text.slice(1) : text).split(",")[0];
  if (!isSortField(field)) return { field: "day", desc: true };
  return { field, desc };
}

export function formatSort(field: OrderSortField, desc: boolean): string {
  if (field === "day" && desc) return "";
  if (field === "profit" && !desc) return "profit";
  return desc ? `-${field}` : field;
}

export function toggleSort(current: string, field: OrderSortField): string {
  const parsed = parseSort(current);
  if (parsed.field === field) return formatSort(field, !parsed.desc);
  const column = ORDER_COLUMNS.find((item) => item.id === field);
  return formatSort(field, Boolean(column?.numeric));
}

export type PesananFilters = {
  from: string;
  to: string;
  preset: PeriodPreset;
  q: string;
  statuses: string;
  payment: "" | PaymentStatus;
  sync: "" | "need" | "done";
  dataStatus: "active" | "deleted" | "all";
  channels: string;
  stores: string;
  provinces: string;
  cities: string;
  special: "" | OrderSpecial;
  excludeReturns: boolean;
  excludeCancelled: boolean;
  /** Exclude PPN (revenue ÷ 1,11, HPP without ×1,11). Carried over from the dashboard switch. */
  excludePpn: boolean;
  skus: string;
  brands: string;
  sort: string;
  page: number;
  limit: number;
};

export function emptyPesananFilters(limit = 25): PesananFilters {
  return {
    from: "",
    to: "",
    preset: "",
    q: "",
    statuses: "",
    payment: "",
    sync: "",
    dataStatus: "active",
    channels: "",
    stores: "",
    provinces: "",
    cities: "",
    special: "",
    excludeReturns: false,
    excludeCancelled: false,
    excludePpn: false,
    skus: "",
    brands: "",
    sort: "",
    page: 0,
    limit,
  };
}

function splitList(value: string | null | undefined): string[] {
  return (value ?? "").split(",").map((item) => item.trim()).filter(Boolean);
}

function flag(params: URLSearchParams, key: string): boolean {
  const value = params.get(key);
  return value === "1" || value === "true";
}

const PRESETS = new Set(["month", "prev", "oct2026", "d7", "d30", "custom", "all"]);

export function parsePesananSearch(params: URLSearchParams, fallbackLimit = 25): PesananFilters {
  const filters = emptyPesananFilters(clampPageSize(params.get("limit") ?? params.get("pageSize"), fallbackLimit));
  filters.from = params.get("from") ?? "";
  filters.to = params.get("to") ?? "";
  const preset = params.get("preset") ?? "";
  filters.preset = PRESETS.has(preset) ? preset as PeriodPreset : "";
  filters.q = params.get("q") ?? "";
  filters.statuses = splitList(params.get("statuses")).join(",");
  const payment = params.get("payment");
  if (payment === "paid" || payment === "unpaid" || payment === "paid_selisih") filters.payment = payment;
  else if (flag(params, "unpaid")) filters.payment = "unpaid";
  const sync = params.get("sync");
  filters.sync = sync === "need" || sync === "done" ? sync : "";
  const dataStatus = params.get("dataStatus");
  filters.dataStatus = dataStatus === "deleted" || dataStatus === "all" ? dataStatus : "active";
  filters.channels = splitList(params.get("channels")).join(",");
  filters.stores = splitList(params.get("stores")).join(",");
  filters.provinces = splitList(params.get("provinces")).join(",");
  filters.cities = splitList(params.get("cities")).join(",");
  filters.brands = splitList(params.get("brands")).join(",");
  filters.skus = splitList(params.get("skus")).join(",");
  const special = params.get("special");
  if (special === "profit" || special === "loss" || special === "zero" || special === "hppMissing") filters.special = special;
  else if (flag(params, "loss")) filters.special = "loss";
  filters.excludeReturns = flag(params, "excludeReturns");
  filters.excludeCancelled = flag(params, "excludeCancelled");
  filters.excludePpn = flag(params, "excludePpn");
  filters.sort = params.get("sort") ?? "";
  const page = Number(params.get("page") ?? "0");
  filters.page = Number.isFinite(page) && page > 0 ? Math.floor(page) : 0;
  return filters;
}

/** Default 30 hari WIB bila URL tidak membawa tanggal. Semua periode dan pencarian nomor pesanan tetap membuka riwayat lama. */
export function applyDefaultOrderDates(filters: PesananFilters): PesananFilters {
  if (filters.preset === "all") return { ...filters, from: "", to: "" };
  if (filters.from || filters.to) return filters;
  if (looksLikeOrderNo(filters.q)) return filters;
  const range = lastNDays(30);
  return { ...filters, from: range.from, to: range.to, preset: filters.preset || "d30" };
}

export function pesananSearchParams(filters: PesananFilters, compact = false): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.from) params.set("from", filters.from);
  if (filters.to) params.set("to", filters.to);
  if (filters.preset) params.set("preset", filters.preset);
  if (!compact || filters.q) params.set("q", filters.q);
  if (filters.statuses) params.set("statuses", filters.statuses);
  if (filters.payment) params.set("payment", filters.payment);
  if (filters.payment === "unpaid") params.set("unpaid", "1");
  if (filters.sync) params.set("sync", filters.sync);
  if (!compact || filters.dataStatus !== "active") params.set("dataStatus", filters.dataStatus);
  if (filters.channels) params.set("channels", filters.channels);
  if (filters.stores) params.set("stores", filters.stores);
  if (filters.provinces) params.set("provinces", filters.provinces);
  if (filters.cities) params.set("cities", filters.cities);
  if (filters.brands) params.set("brands", filters.brands);
  if (filters.skus) params.set("skus", filters.skus);
  if (filters.special) params.set("special", filters.special);
  if (filters.special === "loss") params.set("loss", "1");
  if (filters.excludeReturns) params.set("excludeReturns", "1");
  if (filters.excludeCancelled) params.set("excludeCancelled", "1");
  if (filters.excludePpn) params.set("excludePpn", "1");
  const parsedSort = parseSort(filters.sort);
  const sort = formatSort(parsedSort.field, parsedSort.desc);
  if (sort) params.set("sort", sort);
  if (!compact || filters.page) params.set("page", String(filters.page));
  if (!compact || filters.limit !== 25) params.set("limit", String(filters.limit));
  return params;
}

export function filtersToOrderQuery(filters: PesananFilters): OrderQuery {
  return {
    day: null,
    from: filters.from || null,
    to: filters.to || null,
    statuses: splitList(filters.statuses),
    dataStatus: filters.dataStatus,
    channels: splitList(filters.channels),
    stores: splitList(filters.stores),
    provinces: splitList(filters.provinces),
    cities: splitList(filters.cities),
    brands: splitList(filters.brands),
    skus: splitList(filters.skus),
    sync: filters.sync,
    payment: filters.payment,
    special: filters.special,
    loss: filters.special === "loss",
    unpaid: filters.payment === "unpaid",
    sort: formatSort(parseSort(filters.sort).field, parseSort(filters.sort).desc),
    excludeReturns: filters.excludeReturns,
    excludeCancelled: filters.excludeCancelled,
    excludePpn: filters.excludePpn,
    q: filters.q,
    page: filters.page,
    pageSize: filters.limit,
  };
}

export function dashboardOrderHref(input: {
  from?: string;
  to?: string;
  preset?: string;
  statuses?: string[];
  channels?: string[];
  stores?: string[];
  provinces?: string[];
  cities?: string[];
  skus?: string[];
  brands?: string[];
  includeReturns?: boolean;
  excludePpn?: boolean;
  extra?: {
    loss?: boolean;
    unpaid?: boolean;
    channel?: string;
    store?: string;
    province?: string;
    city?: string;
    brand?: string;
    skus?: string;
    sort?: string;
    excludeCancelled?: boolean;
    payment?: PaymentStatus;
    special?: OrderSpecial;
    /** Opens one order inside the same filtered list. */
    q?: string;
  };
}): string {
  const extra = input.extra ?? {};
  const filters = emptyPesananFilters();
  filters.from = input.from ?? "";
  filters.to = input.to ?? "";
  filters.preset = PRESETS.has(input.preset ?? "") ? input.preset as PeriodPreset : "";
  filters.statuses = (input.statuses ?? []).join(",");
  filters.channels = (extra.channel ? [extra.channel] : input.channels ?? []).join(",");
  filters.stores = (extra.store ? [extra.store] : input.stores ?? []).join(",");
  filters.provinces = (extra.province ? [extra.province] : input.provinces ?? []).join(",");
  filters.cities = (extra.city ? [extra.city] : input.cities ?? []).join(",");
  filters.brands = (extra.brand ? [extra.brand] : input.brands ?? []).join(",");
  filters.skus = extra.skus ?? (input.skus ?? []).join(",");
  filters.excludeReturns = input.includeReturns === false;
  filters.excludePpn = input.excludePpn === true;
  // Dashboard figures never include cancelled orders. Opt out only with an explicit false.
  filters.excludeCancelled = extra.excludeCancelled !== false;
  filters.special = extra.special ?? (extra.loss ? "loss" : "");
  filters.payment = extra.payment ?? (extra.unpaid ? "unpaid" : "");
  filters.sort = extra.sort ?? "";
  filters.q = extra.q ?? "";
  const params = pesananSearchParams(filters, true);
  const query = params.toString();
  return query ? `/pesanan?${query}` : "/pesanan";
}

/** Master Pesanan URL for one loss-analysis row. Keeps the current filters and adds the store, channel, or SKU. */
export function lossDrillSearch(filters: PesananFilters, drill: { store?: string; channel?: string; sku?: string }): string {
  const next: PesananFilters = {
    ...filters,
    special: "loss",
    page: 0,
    stores: drill.store != null ? drill.store : filters.stores,
    channels: drill.channel != null ? drill.channel : filters.channels,
    skus: drill.sku != null ? drill.sku : filters.skus,
  };
  const params = pesananSearchParams(next, true);
  const query = params.toString();
  return query ? `/pesanan?${query}` : "/pesanan";
}

export function readOrderColumns(urlValue: string | null, stored: string | null): OrderColumnId[] {
  const all = ORDER_COLUMNS.map((column) => column.id);
  const allowed = new Set<string>(all);
  const parse = (raw: string | null): OrderColumnId[] => {
    if (!raw) return [];
    let parts: string[] = [];
    const trimmed = raw.trim();
    if (trimmed.startsWith("[")) {
      try {
        const json = JSON.parse(trimmed) as unknown;
        if (Array.isArray(json)) parts = json.map((item) => String(item));
      } catch {
        parts = [];
      }
    } else {
      parts = trimmed.split(",");
    }
    const picked = new Set(parts.map((item) => item.trim() === "fee" ? "orderFee" : item.trim()).filter((item) => allowed.has(item)));
    return all.filter((id) => picked.has(id));
  };
  const fromUrl = parse(urlValue);
  if (fromUrl.length) return fromUrl;
  const fromStore = parse(stored);
  if (fromStore.length) return fromStore;
  return defaultOrderColumns();
}

export type ListLine = {
  lineId: string;
  versionId: string;
  noPesanan: string;
  tanggal: string;
  day: string;
  channel: string;
  storeName: string;
  sku: string;
  productName: string;
  qty: number;
  unitPrice: number | null;
  subTotal: number | null;
  totalNilaiPesanan: number | null;
  totalDiskon: number;
  unitDiskon: number | null;
  revenuePerUnit: number | null;
  lineRevenue: number;
  customerName: string;
  customerCode: string;
  province: string;
  city: string;
  kurir: string;
  status: string;
  brand: string;
  hpp: number | null;
  hppAmount: number;
  hppMissing: boolean;
  hppCarried?: boolean;
  lineFee: number;
  dataStatus: "active" | "deleted";
  contentUpdatedAt: string | null;
  returnCase: 1 | 2 | 3 | null;
  parentNoPesanan: string | null;
  lossSibling: boolean;
  syncedAt: string | null;
  synced: boolean;
  source?: string;
  flags?: string[];
};

export type OrderMoneyFact = {
  fee: number;
  hasFee: boolean;
  paymentSum: number | null;
  paidAt: string | null;
  paidAtSource: PaidAtSource | null;
};

function includes(list: string[] | undefined, value: string): boolean {
  return !list?.length || list.includes(value);
}

function populationSkus(lines: ListLine[]): LossPopulationSku[] {
  const map = new Map<string, LossPopulationSku>();
  for (const line of lines) {
    if (!line.sku) continue;
    const known = line.hpp != null && Number.isFinite(line.hpp) && line.hpp !== 0;
    const current = map.get(line.sku) ?? {
      sku: line.sku,
      name: line.productName,
      qty: 0,
      hppKnown: 0,
      qtyKnown: 0,
      hppMissing: false,
      profit: 0,
    };
    current.qty += line.qty;
    if (line.productName) current.name = line.productName;
    if (known) {
      current.hppKnown += line.hppAmount;
      current.qtyKnown += line.qty;
    } else current.hppMissing = true;
    current.profit += line.lineRevenue - line.hppAmount - line.lineFee;
    map.set(line.sku, current);
  }
  return [...map.values()];
}

function scopeLine(line: ListLine, query: OrderQuery): boolean {
  const want = query.dataStatus ?? "active";
  if (want !== "all" && line.dataStatus !== want) return false;
  if (query.day && line.day !== query.day) return false;
  if (query.from && line.day < query.from) return false;
  if (query.to && line.day > query.to) return false;
  if (!includes(query.statuses, line.status)) return false;
  if (!includes(query.channels, line.channel)) return false;
  if (!includes(query.stores, line.storeName)) return false;
  if (!includes(query.provinces, line.province)) return false;
  if (!includes(query.cities, line.city)) return false;
  if (!includes(query.skus, line.sku)) return false;
  if (!includes(query.brands, line.brand)) return false;
  if (query.excludeReturns && line.status.trim().toUpperCase() === "RETURNED") return false;
  if (query.excludeCancelled && isCancelledStatus(line.status)) return false;
  if (query.sync === "need" && !needsAccurateSync(line)) return false;
  if (query.sync === "done") {
    const syncedAt = line.syncedAt;
    const inSync = syncedAt != null && (line.contentUpdatedAt == null || line.contentUpdatedAt <= syncedAt);
    if (!inSync) return false;
  }
  const q = query.q.trim().toLowerCase();
  if (!q) return true;
  return [line.noPesanan, line.sku, line.productName, line.customerName, line.storeName, line.city, line.channel].join(" ").toLowerCase().includes(q);
}

function sortValue(row: OrderPageRow, field: OrderSortField): number | string | null {
  switch (field) {
    case "noPesanan": return row.noPesanan;
    case "day": return row.day;
    case "channel": return row.channel;
    case "store": return row.storeName;
    case "sku": return row.sku;
    case "qty": return row.qty;
    case "paymentStatus": return row.paymentStatus ?? null;
    case "paidAt": return row.paidAt ?? null;
    case "sync": return needsAccurateSync(row) ? 1 : 0;
    case "syncedAt": return row.syncedAt ?? null;
    case "dataStatus": return row.dataStatus ?? "";
    case "status": return row.status;
    case "revenue": return row.revenue ?? 0;
    case "gross": return row.subTotal;
    case "hpp": return row.hppAmount ?? 0;
    case "feeProduk": return row.feeProduk ?? 0;
    case "orderFee": return row.orderFee ?? 0;
    case "profitProduk": return row.profitProduk ?? 0;
    case "profit": return row.profit ?? row.orderProfit ?? 0;
    case "pctHpp": return row.pctHpp ?? null;
    case "pctFeeProduk": return row.pctFeeProduk ?? null;
    case "pctFee": return row.pctFee ?? null;
    case "pctProfit": return row.pctProfit ?? null;
    case "province": return row.province;
    case "city": return row.city;
    default: return null;
  }
}

function compareRows(a: OrderPageRow, b: OrderPageRow, field: OrderSortField, desc: boolean): number {
  const av = sortValue(a, field);
  const bv = sortValue(b, field);
  if (av == null && bv == null) return a.noPesanan.localeCompare(b.noPesanan, "id") || a.lineId.localeCompare(b.lineId);
  if (av == null) return 1;
  if (bv == null) return -1;
  const cmp = typeof av === "number" && typeof bv === "number" ? av - bv : String(av).localeCompare(String(bv), "id");
  if (cmp) return desc ? -cmp : cmp;
  return a.noPesanan.localeCompare(b.noPesanan, "id") || a.lineId.localeCompare(b.lineId);
}

/**
 * One result row per product line. Profit Pesanan is the whole order, even when a SKU filter hides sibling lines.
 * Biaya Platform Produk and % Biaya Platform Produk use the line. Total Biaya Platform and % Biaya Platform use the order and repeat on every line. Marketing is not included.
 */
export function pageOrderLines(lines: ListLine[], money: Map<string, OrderMoneyFact>, query: OrderQuery): OrderPage {
  const want = query.dataStatus ?? "active";
  const grouped = new Map<string, ListLine[]>();
  for (const line of lines) {
    if (want !== "all" && line.dataStatus !== want) continue;
    const bucket = grouped.get(line.noPesanan) ?? [];
    bucket.push(line);
    grouped.set(line.noPesanan, bucket);
  }
  const special = query.special || (query.loss ? "loss" : "");
  const payment = query.payment || (query.unpaid ? "unpaid" : "");
  const scoped = Boolean(query.skus?.length || query.brands?.length);
  const population: LossPopulationOrder[] = [];
  const rows: OrderPageRow[] = [];
  for (const [noPesanan, group] of grouped) {
    const visible = group.filter((line) => scopeLine(line, query));
    if (!visible.length) continue;
    const revenue = group.reduce((sum, line) => sum + line.lineRevenue, 0);
    const hpp = group.reduce((sum, line) => sum + line.hppAmount, 0);
    const fact = money.get(noPesanan);
    const fee = fact?.fee ?? 0;
    const profit = orderProfitAmount(revenue, hpp, fee);
    const cancelled = group.some((line) => isCancelledStatus(line.status));
    const status = paymentStatusOf({
      revenue,
      hasFee: Boolean(fact?.hasFee),
      paymentSum: fact?.paymentSum ?? null,
      cancelled,
    });
    if (payment && status !== payment) continue;
    const classLines = scoped ? visible : group;
    const classGross = classLines.reduce((sum, line) => sum + (line.subTotal ?? 0), 0);
    const classNet = scoped ? visible.reduce((sum, line) => sum + line.lineRevenue, 0) : revenue;
    const classHpp = scoped ? visible.reduce((sum, line) => sum + line.hppAmount, 0) : hpp;
    const classFee = scoped ? visible.reduce((sum, line) => sum + line.lineFee, 0) : fee;
    const classHppMissing = classLines.some((line) => line.hpp == null || !Number.isFinite(line.hpp) || line.hpp === 0);
    const classProfit = classNet - classHpp - classFee;
    population.push({
      store: visible[0]?.storeName ?? "",
      channel: visible[0]?.channel ?? "",
      cancelled,
      gross: classGross,
      revenue: classNet,
      hpp: classHpp,
      fee: classFee,
      hppMissing: classHppMissing,
      profit: classProfit,
      skus: populationSkus(visible),
    });
    // Same cut as orders_page: sku/brand filters judge the kept lines; otherwise the whole order.
    if (special === "profit" && !(classProfit > 0)) continue;
    if (special === "loss" && !(classProfit < 0 && !cancelled)) continue;
    if (special === "zero" && classProfit !== 0) continue;
    const via = paidViaOf({ hasFee: Boolean(fact?.hasFee), paymentSum: fact?.paymentSum ?? null });
    for (const line of visible) {
      if (special === "hppMissing" && !line.hppMissing) continue;
      const percents = linePercents(line.lineRevenue, line.hppAmount, line.lineFee);
      const profitProduk = lineProfitProduk(line.lineRevenue, line.hppAmount, line.lineFee);
      rows.push({
        lineId: line.lineId,
        versionId: line.versionId,
        noPesanan: line.noPesanan,
        tanggal: line.tanggal,
        day: line.day,
        channel: line.channel,
        storeName: line.storeName,
        sku: line.sku,
        productName: line.productName,
        qty: line.qty,
        unitPrice: line.unitPrice,
        subTotal: line.subTotal,
        totalNilaiPesanan: line.totalNilaiPesanan,
        totalDiskon: line.totalDiskon,
        unitDiskon: line.unitDiskon,
        revenuePerUnit: line.revenuePerUnit,
        revenue: line.lineRevenue,
        customerName: line.customerName,
        customerCode: line.customerCode,
        province: line.province,
        city: line.city,
        kurir: line.kurir,
        status: line.status,
        flags: line.flags ?? [],
        hpp: line.hpp,
        hppAmount: line.hppAmount,
        hppCarried: line.hppCarried,
        hppMissing: line.hppMissing,
        feeProduk: line.lineFee,
        orderFee: fee,
        fee,
        profitProduk,
        grossProfit: profitProduk,
        profit,
        orderProfit: profit,
        classGross,
        classNet,
        classHpp,
        classFee,
        classHppMissing,
        pctHpp: percents.pctHpp,
        pctFeeProduk: percents.pctFeeProduk,
        pctFee: orderFeePercent(revenue, fee),
        pctProfit: percents.pctProfit,
        paymentStatus: status,
        paidVia: via,
        paidAt: fact?.paidAt ?? null,
        paidAtSource: fact?.paidAtSource ?? null,
        dataStatus: line.dataStatus,
        contentUpdatedAt: line.contentUpdatedAt,
        returnCase: line.returnCase,
        parentNoPesanan: line.parentNoPesanan,
        lossSibling: line.lossSibling,
        syncedAt: line.syncedAt,
        synced: line.synced,
        source: line.source,
      });
    }
  }
  const parsed = parseSort(query.sort);
  rows.sort((a, b) => compareRows(a, b, parsed.field, parsed.desc));
  const pageSize = Math.max(1, query.pageSize || 25);
  const page = Math.max(0, query.page || 0);
  const slice = rows.slice(page * pageSize, page * pageSize + pageSize);
  const lossIds = new Set<string>();
  let lossTotal = 0;
  if (special === "loss") {
    for (const row of rows) {
      if (lossIds.has(row.noPesanan)) continue;
      lossIds.add(row.noPesanan);
      lossTotal += (row.classNet ?? 0) - (row.classHpp ?? 0) - (row.classFee ?? 0);
    }
  }
  return {
    total: rows.length,
    orders: new Set(rows.map((row) => row.noPesanan)).size,
    ...(special === "loss" ? {
      lossOrders: lossIds.size,
      lossTotal,
      lossAnalysis: presentLossAnalysis(lossAnalysisFacts(population)),
    } : {}),
    page,
    pages: Math.max(1, Math.ceil(rows.length / pageSize)),
    rows: slice,
  };
}
