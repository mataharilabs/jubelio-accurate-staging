import type { DashboardOrderRanks, DashboardOrderRow } from "@/lib/db/types";
import { formatSort, type OrderSortField } from "@/lib/domain/order-list";

/** Revenue. Reset and the first paint use this, not Profit. */
export const DEFAULT_DASHBOARD_METRIC = "net" as const;

/** Penjualan Kotor, Revenue, Profit. */
export const DASHBOARD_METRICS = ["gross", "net", "profit"] as const;

export type DashboardMetric = (typeof DASHBOARD_METRICS)[number];

export const METRIC_LABEL: Record<DashboardMetric, string> = {
  gross: "Penjualan Kotor",
  net: "Revenue",
  profit: "Profit",
};

/**
 * Toko layout after the KPI row, formula, and completeness banner.
 * The page renders these in this order.
 */
export const TOKO_SECTIONS = [
  "Tren penjualan",
  "Top 10 toko",
  "Top 10 channel",
  "Top 10 Provinsi/Kota",
  "Top 10 Produk",
  "Top 10 Brand",
  "Top 10 Pesanan Terbaik",
  "Top 10 Pesanan Terburuk",
  "Top 10 Marketing Spending",
  "Pesanan Belum Terbayarkan",
] as const;

export type TokoSection = (typeof TOKO_SECTIONS)[number];

/** How many best and worst orders the report preloads so those cards can scroll past the first ten. */
export const DASHBOARD_ORDER_PRELOAD = 40;

/** Pesanan Belum Terbayarkan is Top 20. */
export const DASHBOARD_UNPAID_LIMIT = 20;

/** How many dimension rows a Top 10 card keeps in its scroller. The rest open in Master Pesanan. */
export const DASHBOARD_LIST_PRELOAD = 40;

/** Profit produk / profit pesanan. Marketing is not subtracted. */
export function productProfit(net: number, hpp: number, fee: number): number {
  return net - hpp - fee;
}

export function metricValue(
  row: { gross?: number; net?: number; profit?: number; hpp?: number; fee?: number } | undefined,
  metric: DashboardMetric,
): number {
  if (!row) return 0;
  if (metric === "gross") return row.gross ?? 0;
  if (metric === "profit") return row.profit ?? productProfit(row.net ?? 0, row.hpp ?? 0, row.fee ?? 0);
  return row.net ?? 0;
}

/** Master Pesanan sort for the selected metric. Worst profit stays the legacy `sort=profit` (ascending). */
export function metricSortParam(metric: DashboardMetric, direction: "best" | "worst"): string {
  const field: OrderSortField = metric === "net" ? "revenue" : metric;
  return formatSort(field, direction === "best");
}

export function rankByMetric<T extends { gross?: number; net?: number; profit?: number; hpp?: number; fee?: number }>(
  rows: readonly T[],
  metric: DashboardMetric,
  direction: "best" | "worst" = "best",
  limit = DASHBOARD_LIST_PRELOAD,
): T[] {
  const sign = direction === "best" ? -1 : 1;
  return [...rows]
    .sort((a, b) => (metricValue(a, metric) - metricValue(b, metric)) * sign)
    .slice(0, limit);
}

export type { DashboardOrderRanks, DashboardOrderRow };

export function rankOrderSets(rows: readonly DashboardOrderRow[], limit = DASHBOARD_ORDER_PRELOAD): {
  topOrders: DashboardOrderRanks;
  worstOrders: DashboardOrderRanks;
} {
  const by = (metric: DashboardMetric, direction: "best" | "worst") =>
    [...rows]
      .sort((a, b) => {
        const delta = metricValue(a, metric) - metricValue(b, metric);
        if (delta) return direction === "best" ? -delta : delta;
        return a.noPesanan.localeCompare(b.noPesanan, "id");
      })
      .slice(0, limit);
  return {
    topOrders: { gross: by("gross", "best"), net: by("net", "best"), profit: by("profit", "best") },
    worstOrders: { gross: by("gross", "worst"), net: by("net", "worst"), profit: by("profit", "worst") },
  };
}

/** Unpaid orders, largest revenue first. Not the sales-metric ranking. Top 20. */
export function rankUnpaidOrders(rows: readonly DashboardOrderRow[], limit = DASHBOARD_UNPAID_LIMIT): DashboardOrderRow[] {
  return [...rows]
    .filter((row) => row.net !== 0)
    .sort((a, b) => (b.net - a.net) || a.noPesanan.localeCompare(b.noPesanan, "id"))
    .slice(0, limit);
}

/** Marketing is not an order filter. `from` selects the month the marketing page already uses. */
export function marketingHref(input: { from?: string; to?: string; store?: string }): string {
  const params = new URLSearchParams();
  if (input.from) params.set("from", input.from);
  if (input.to) params.set("to", input.to);
  if (input.store) params.set("store", input.store);
  const query = params.toString();
  return query ? `/marketing?${query}` : "/marketing";
}
