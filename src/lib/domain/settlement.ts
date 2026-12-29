import type { PaymentStatus } from "@/lib/domain/order-list";
import { dashboardOrderHref, paymentStatusOf, SELISIH_TOLERANCE_RP } from "@/lib/domain/order-list";
import { lastNDays, wibDate } from "@/lib/domain/phase3";

/**
 * Settlement gaps use the same payment status as Master Pesanan.
 *
 * Belum ada settlement = `payment=unpaid`, batal excluded, retur excluded
 * unless the dashboard Status Pesanan is Retur (`includeReturns`). No active
 * `order_fees` row, no active `order_payments` row, revenue is not zero, and
 * at least one line survives those filters.
 *
 * Total diterima ≠ Revenue = `payment=paid_selisih`:
 * sum of active `order_payments.amount_rp` differs from that net by more than
 * Rp {@link SELISIH_TOLERANCE_RP}. A marketplace fee import does not store a
 * net payout, so it marks the order lunas and does not create this status.
 * The shown difference is sum(payment − revenue) over those orders.
 * Returned and cancelled orders stay in this status when the payment differs,
 * because Master Pesanan checks the payment before the cancel flag.
 *
 * Exclude PPN divides that revenue by 1.11 before the comparison and before
 * the amounts shown on the cards, the same way `orders_page` does.
 */
export { SELISIH_TOLERANCE_RP };

export const SETTLEMENT_SOURCES = ["marketplace", "manual"] as const;
export type SettlementSource = (typeof SETTLEMENT_SOURCES)[number];

export const SETTLEMENT_SOURCE_LABEL: Record<SettlementSource, string> = {
  marketplace: "Marketplace import",
  manual: "Manual",
};

export type SettlementListFilters = {
  from: string;
  to: string;
  q: string;
  channel: string;
  store: string;
  source: "" | SettlementSource;
  status: "" | "paid" | "paid_selisih";
  excludePpn: boolean;
  /** Explicit unbounded window. The 30-day default is not applied. */
  allPeriod: boolean;
};

/** Last 30 WIB calendar days, including today. */
export function settlementDefaultRange(today = wibDate()): { from: string; to: string } {
  return lastNDays(30, today);
}

export function defaultSettlementFilters(today = wibDate()): SettlementListFilters {
  const range = settlementDefaultRange(today);
  return {
    from: range.from,
    to: range.to,
    q: "",
    channel: "",
    store: "",
    source: "",
    status: "",
    excludePpn: false,
    allPeriod: false,
  };
}

/**
 * Settlement APIs use the last 30 WIB days when the caller sent no dates.
 * `period=all` keeps the historical unbounded window. A search term without
 * dates also stays unbounded so an old order number can still be found.
 * Dashboard Toko sends its own from/to, so this default does not change it.
 */
export function applySettlementDateDefault(input: {
  from: string;
  to: string;
  q?: string;
  period?: string | null;
  today?: string;
}): { from: string; to: string; allPeriod: boolean } {
  if (input.period === "all") return { from: "", to: "", allPeriod: true };
  if (input.from || input.to) return { from: input.from, to: input.to, allPeriod: false };
  if ((input.q ?? "").trim()) return { from: "", to: "", allPeriod: true };
  const range = settlementDefaultRange(input.today);
  return { from: range.from, to: range.to, allPeriod: false };
}

export function settlementPeriodLabel(filters: Pick<SettlementListFilters, "from" | "to" | "allPeriod" | "q">): string {
  if (filters.allPeriod || (!filters.from && !filters.to && filters.q.trim())) return "Semua periode";
  if (filters.from && filters.to) return `${filters.from} – ${filters.to}`;
  if (filters.from) return `mulai ${filters.from}`;
  if (filters.to) return `sampai ${filters.to}`;
  return "Semua periode";
}

/** Filters Master Pesanan can reproduce. Source and list status are not part of this. */
export type SettlementScope = {
  from: string;
  to: string;
  preset: string;
  q: string;
  channels: string[];
  stores: string[];
  provinces: string[];
  cities: string[];
  statuses: string[];
  brands: string[];
  skus: string[];
  /**
   * True only when Dashboard Toko Status Pesanan is Retur.
   * Every other status, and the Settlement page, leave returns out.
   */
  includeReturns: boolean;
  /** Dashboard / Settlement Exclude PPN. Revenue is divided by 1.11. */
  excludePpn: boolean;
};

export function emptySettlementScope(): SettlementScope {
  return {
    from: "",
    to: "",
    preset: "",
    q: "",
    channels: [],
    stores: [],
    provinces: [],
    cities: [],
    statuses: [],
    brands: [],
    skus: [],
    includeReturns: false,
    excludePpn: false,
  };
}

/** Date, toko, channel, and no pesanan. The results-table source and status do not change the cards. */
export function settlementGapScope(filters: SettlementListFilters, extra: Partial<SettlementScope> = {}): SettlementScope {
  return {
    ...emptySettlementScope(),
    q: filters.q.trim(),
    channels: filters.channel ? [filters.channel] : [],
    stores: filters.store ? [filters.store] : [],
    ...extra,
    includeReturns: extra.includeReturns ?? false,
    excludePpn: extra.excludePpn ?? filters.excludePpn,
    from: extra.from ?? (filters.allPeriod ? "" : filters.from),
    to: extra.to ?? (filters.allPeriod ? "" : filters.to),
  };
}

function listValue(values: readonly string[]): string {
  return values.map((item) => item.trim()).filter(Boolean).join(",");
}

function readList(params: URLSearchParams, key: string): string[] {
  return (params.get(key) ?? "").split(",").map((item) => item.trim()).filter(Boolean);
}

function setList(params: URLSearchParams, key: string, values: readonly string[]) {
  const text = listValue(values);
  if (text) params.set(key, text);
}

export function settlementSummaryQuery(scope: SettlementScope): URLSearchParams {
  const params = new URLSearchParams();
  if (scope.from) params.set("from", scope.from);
  if (scope.to) params.set("to", scope.to);
  if (scope.q) params.set("q", scope.q);
  setList(params, "channels", scope.channels);
  setList(params, "stores", scope.stores);
  setList(params, "provinces", scope.provinces);
  setList(params, "cities", scope.cities);
  setList(params, "statuses", scope.statuses);
  setList(params, "brands", scope.brands);
  setList(params, "skus", scope.skus);
  if (!scope.includeReturns) params.set("excludeReturns", "1");
  params.set("excludeCancelled", "1");
  if (scope.excludePpn) params.set("excludePpn", "1");
  if (!scope.from && !scope.to) params.set("period", "all");
  return params;
}

export function parseSettlementSummarySearch(params: URLSearchParams): SettlementScope {
  const scope = emptySettlementScope();
  const dates = applySettlementDateDefault({
    from: params.get("from") ?? "",
    to: params.get("to") ?? "",
    q: params.get("q") ?? "",
    period: params.get("period"),
  });
  scope.from = dates.from;
  scope.to = dates.to;
  scope.preset = params.get("preset") ?? "";
  scope.q = (params.get("q") ?? "").trim();
  scope.channels = readList(params, "channels");
  scope.stores = readList(params, "stores");
  scope.provinces = readList(params, "provinces");
  scope.cities = readList(params, "cities");
  scope.statuses = readList(params, "statuses");
  scope.brands = readList(params, "brands");
  scope.skus = readList(params, "skus");
  const excludeReturns = params.get("excludeReturns");
  scope.includeReturns = !(excludeReturns === "1" || excludeReturns === "true");
  const excludePpn = params.get("excludePpn");
  scope.excludePpn = excludePpn === "1" || excludePpn === "true";
  return scope;
}

export function settlementListQuery(filters: SettlementListFilters & { page: number; limit: number }): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.allPeriod) params.set("period", "all");
  else {
    if (filters.from) params.set("from", filters.from);
    if (filters.to) params.set("to", filters.to);
  }
  if (filters.q.trim()) params.set("q", filters.q.trim());
  if (filters.channel) params.set("channels", filters.channel);
  if (filters.store) params.set("stores", filters.store);
  if (filters.source) params.set("source", filters.source);
  if (filters.status) params.set("status", filters.status);
  if (filters.excludePpn) params.set("excludePpn", "1");
  params.set("page", String(filters.page));
  params.set("limit", String(filters.limit));
  return params;
}

export function parseSettlementListSearch(params: URLSearchParams): SettlementListFilters & { page: number; limit: number } {
  const source = params.get("source");
  const status = params.get("status");
  const page = Number(params.get("page") ?? "0");
  const limit = Number(params.get("limit") ?? "25");
  const q = (params.get("q") ?? "").trim();
  const dates = applySettlementDateDefault({
    from: params.get("from") ?? "",
    to: params.get("to") ?? "",
    q,
    period: params.get("period"),
  });
  return {
    from: dates.from,
    to: dates.to,
    q,
    channel: readList(params, "channels")[0] ?? "",
    store: readList(params, "stores")[0] ?? "",
    source: source === "marketplace" || source === "manual" ? source : "",
    status: status === "paid" || status === "paid_selisih" ? status : "",
    excludePpn: params.get("excludePpn") === "1" || params.get("excludePpn") === "true",
    allPeriod: dates.allPeriod,
    page: Number.isFinite(page) && page > 0 ? Math.floor(page) : 0,
    limit: Number.isFinite(limit) ? limit : 25,
  };
}

export function unpaidSettlementHref(scope: SettlementScope, focus?: { channel?: string; store?: string }): string {
  return dashboardOrderHref({
    from: scope.from,
    to: scope.to,
    preset: scope.preset,
    statuses: scope.statuses,
    channels: scope.channels,
    stores: scope.stores,
    provinces: scope.provinces,
    cities: scope.cities,
    skus: scope.skus,
    brands: scope.brands,
    includeReturns: scope.includeReturns,
    excludePpn: scope.excludePpn,
    extra: {
      payment: "unpaid",
      unpaid: true,
      excludeCancelled: true,
      channel: focus?.channel,
      store: focus?.store,
      q: scope.q,
    },
  });
}

export function selisihSettlementHref(scope: SettlementScope): string {
  return dashboardOrderHref({
    from: scope.from,
    to: scope.to,
    preset: scope.preset,
    statuses: scope.statuses,
    channels: scope.channels,
    stores: scope.stores,
    provinces: scope.provinces,
    cities: scope.cities,
    skus: scope.skus,
    brands: scope.brands,
    includeReturns: true,
    excludePpn: scope.excludePpn,
    extra: {
      payment: "paid_selisih",
      excludeCancelled: false,
      q: scope.q,
    },
  });
}

export type SettlementOrderFact = {
  noPesanan: string;
  channel: string;
  storeName: string;
  lines: { status: string; revenue: number }[];
  hasFee: boolean;
  /** null when the order has no active payment row. */
  manualAmount: number | null;
  templateAmount: number | null;
};

/** Order net. Exclude PPN divides by 1.11, matching orders_page. */
export function orderRevenue(lines: readonly { revenue: number }[], excludePpn = false): number {
  const net = lines.reduce((sum, line) => sum + line.revenue, 0);
  return excludePpn ? net / 1.11 : net;
}

export function paymentSumOf(order: Pick<SettlementOrderFact, "manualAmount" | "templateAmount">): number | null {
  if (order.manualAmount == null && order.templateAmount == null) return null;
  return (order.manualAmount ?? 0) + (order.templateAmount ?? 0);
}

export function orderCancelled(lines: readonly { status: string }[]): boolean {
  return lines.some((line) => line.status.trim().toUpperCase().startsWith("CANCEL"));
}

/** True when the order would be in the Master Pesanan list for payment=unpaid with the same return/cancel flags. */
export function isUnpaidSettlementOrder(order: SettlementOrderFact, scope: Pick<SettlementScope, "includeReturns" | "excludePpn">): boolean {
  const excludeReturns = !scope.includeReturns;
  const inScope = order.lines.some((line) => {
    const status = line.status.trim().toUpperCase();
    if (excludeReturns && status === "RETURNED") return false;
    if (status.startsWith("CANCEL")) return false;
    return true;
  });
  if (!inScope) return false;
  return paymentStatusOf({
    revenue: orderRevenue(order.lines, scope.excludePpn),
    hasFee: order.hasFee,
    paymentSum: paymentSumOf(order),
    cancelled: orderCancelled(order.lines),
  }) === "unpaid";
}

export function isSelisihSettlementOrder(order: SettlementOrderFact, excludePpn = false): boolean {
  return paymentStatusOf({
    revenue: orderRevenue(order.lines, excludePpn),
    hasFee: order.hasFee,
    paymentSum: paymentSumOf(order),
    cancelled: orderCancelled(order.lines),
  }) === "paid_selisih";
}

export type SettlementGapSummary = {
  unpaidOrders: number;
  unpaidRevenue: number;
  groups: { channel: string; storeName: string; orders: number; revenue: number }[];
  selisihOrders: number;
  selisihDifference: number;
};

export function summarizeSettlementGaps(orders: readonly SettlementOrderFact[], scope: Pick<SettlementScope, "includeReturns" | "excludePpn">): SettlementGapSummary {
  const unpaid = orders.filter((order) => isUnpaidSettlementOrder(order, scope));
  const groups = new Map<string, { channel: string; storeName: string; orders: number; revenue: number }>();
  for (const order of unpaid) {
    const key = `${order.channel}\u0000${order.storeName}`;
    const current = groups.get(key) ?? { channel: order.channel, storeName: order.storeName, orders: 0, revenue: 0 };
    current.orders += 1;
    current.revenue += orderRevenue(order.lines, scope.excludePpn);
    groups.set(key, current);
  }
  const selisih = orders.filter((order) => isSelisihSettlementOrder(order, scope.excludePpn));
  return {
    unpaidOrders: unpaid.length,
    unpaidRevenue: unpaid.reduce((sum, order) => sum + orderRevenue(order.lines, scope.excludePpn), 0),
    groups: [...groups.values()].sort((a, b) => b.revenue - a.revenue || b.orders - a.orders || a.storeName.localeCompare(b.storeName, "id")),
    selisihOrders: selisih.length,
    selisihDifference: selisih.reduce((sum, order) => sum + ((paymentSumOf(order) ?? 0) - orderRevenue(order.lines, scope.excludePpn)), 0),
  };
}

export type SettlementRowDraft = {
  source: SettlementSource;
  received: number | null;
  diff: number | null;
  paymentStatus: PaymentStatus | null;
};

/** One results row per source. Marketplace received is the template payment, not a fee total. */
export function expandSettlementRows(order: SettlementOrderFact, excludePpn = false): SettlementRowDraft[] {
  const net = orderRevenue(order.lines, excludePpn);
  const status = paymentStatusOf({
    revenue: net,
    hasFee: order.hasFee,
    paymentSum: paymentSumOf(order),
    cancelled: orderCancelled(order.lines),
  });
  const rows: SettlementRowDraft[] = [];
  if (order.hasFee || order.templateAmount != null) {
    rows.push({
      source: "marketplace",
      received: order.templateAmount,
      diff: order.templateAmount == null ? null : order.templateAmount - net,
      paymentStatus: status,
    });
  }
  if (order.manualAmount != null) {
    rows.push({
      source: "manual",
      received: order.manualAmount,
      diff: order.manualAmount - net,
      paymentStatus: status,
    });
  }
  return rows;
}

export function filterSettlementRows(rows: readonly (SettlementRowDraft & { noPesanan?: string })[], filters: Pick<SettlementListFilters, "source" | "status">): typeof rows[number][] {
  return rows.filter((row) => (!filters.source || row.source === filters.source) && (!filters.status || row.paymentStatus === filters.status));
}
