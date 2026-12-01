import { linePercents, lineProfitProduk } from "@/lib/domain/order-list";

/**
 * Typed view of `public.product_fee_rates(p_sku, p_from, p_to)`.
 *
 * One row is either a channel, a toko (channel + store), or the period total.
 * `revenue` / `qty` / `fee` / `orders` count only orders that have an imported
 * fee row. `sales*` counts every non-cancelled line in the period; a line with
 * no import contributes fee 0. Marketing is not included. HPP is already
 * DPP × 1.11 × qty, and a missing DPP is 0.
 *
 * The profit calculator should call `fetchProductFeeRates` and then
 * `averagePlatformFee` / `estimatedMargin` instead of re-deriving the rates.
 */
export type FeeGrain = "channel" | "store" | "total";

export type ProductFeeAggregate = {
  grain: FeeGrain;
  channel: string;
  storeName: string;
  revenue: number;
  qty: number;
  fee: number;
  orders: number;
  salesRevenue: number;
  salesQty: number;
  salesGross: number;
  salesHpp: number;
  salesFee: number;
  salesOrders: number;
  hppMissing: boolean;
};

export type AveragePlatformFee = {
  grain: FeeGrain;
  channel: string;
  storeName: string;
  revenue: number;
  qty: number;
  fee: number;
  orders: number;
  /** Allocated fee / revenue of imported orders, in percent. Null when revenue is 0. */
  feePct: number | null;
  /** Allocated fee / qty of imported orders. Null when qty is 0. */
  feePerUnit: number | null;
};

export type ProductMargin = {
  grain: FeeGrain;
  channel: string;
  storeName: string;
  revenue: number;
  qty: number;
  hpp: number;
  fee: number;
  profit: number;
  marginPct: number | null;
  orders: number;
  hppMissing: boolean;
};

export function feePercent(fee: number, revenue: number): number | null {
  if (!Number.isFinite(fee) || !Number.isFinite(revenue) || revenue === 0) return null;
  return (fee / revenue) * 100;
}

export function feePerUnit(fee: number, qty: number): number | null {
  if (!Number.isFinite(fee) || !Number.isFinite(qty) || qty === 0) return null;
  return fee / qty;
}

/** Average platform fee for one channel, toko, or total. Uses the imported-fee population. */
export function averagePlatformFee(row: ProductFeeAggregate): AveragePlatformFee {
  return {
    grain: row.grain,
    channel: row.channel,
    storeName: row.storeName,
    revenue: row.revenue,
    qty: row.qty,
    fee: row.fee,
    orders: row.orders,
    feePct: feePercent(row.fee, row.revenue),
    feePerUnit: feePerUnit(row.fee, row.qty),
  };
}

/** Estimated line profit for the period: revenue − HPP − allocated platform fee. */
export function estimatedMargin(row: ProductFeeAggregate): ProductMargin {
  const profit = lineProfitProduk(row.salesRevenue, row.salesHpp, row.salesFee);
  return {
    grain: row.grain,
    channel: row.channel,
    storeName: row.storeName,
    revenue: row.salesRevenue,
    qty: row.salesQty,
    hpp: row.salesHpp,
    fee: row.salesFee,
    profit,
    marginPct: linePercents(row.salesRevenue, row.salesHpp, row.salesFee).pctProfit,
    orders: row.salesOrders,
    hppMissing: row.hppMissing,
  };
}

function num(value: unknown): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function text(value: unknown): string {
  return value == null ? "" : String(value);
}

function isGrain(value: unknown): value is FeeGrain {
  return value === "channel" || value === "store" || value === "total";
}

/** Accepts the SQL row (`store_name`, `fee_revenue`) or the detail JSON (`storeName`, `feeRevenue`). */
export function mapFeeRateRow(raw: unknown): ProductFeeAggregate | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  if (!isGrain(row.grain)) return null;
  return {
    grain: row.grain,
    channel: text(row.channel),
    storeName: text(row.storeName ?? row.store_name),
    revenue: num(row.feeRevenue ?? row.fee_revenue),
    qty: num(row.feeQty ?? row.fee_qty),
    fee: num(row.fee),
    orders: num(row.feeOrders ?? row.fee_orders),
    salesRevenue: num(row.salesRevenue ?? row.sales_revenue),
    salesQty: num(row.salesQty ?? row.sales_qty),
    salesGross: num(row.salesGross ?? row.sales_gross),
    salesHpp: num(row.salesHpp ?? row.sales_hpp),
    salesFee: num(row.salesFee ?? row.sales_fee),
    salesOrders: num(row.salesOrders ?? row.sales_orders),
    hppMissing: row.hppMissing === true || row.hpp_missing === true,
  };
}

export type ProductFeeSplit = {
  channels: AveragePlatformFee[];
  stores: AveragePlatformFee[];
  channelMargins: ProductMargin[];
  storeMargins: ProductMargin[];
  totalAverage: AveragePlatformFee | null;
  totalMargin: ProductMargin | null;
};

function byPlace(a: { channel: string; storeName: string }, b: { channel: string; storeName: string }): number {
  return a.channel.localeCompare(b.channel, "id") || a.storeName.localeCompare(b.storeName, "id");
}

export function splitFeeRates(rows: ProductFeeAggregate[]): ProductFeeSplit {
  const channels = rows.filter((row) => row.grain === "channel").map(averagePlatformFee).sort(byPlace);
  const stores = rows.filter((row) => row.grain === "store").map(averagePlatformFee).sort(byPlace);
  const total = rows.find((row) => row.grain === "total") ?? null;
  return {
    channels,
    stores,
    channelMargins: rows.filter((row) => row.grain === "channel").map(estimatedMargin).sort(byPlace),
    storeMargins: rows.filter((row) => row.grain === "store").map(estimatedMargin).sort(byPlace),
    totalAverage: total ? averagePlatformFee(total) : null,
    totalMargin: total ? estimatedMargin(total) : null,
  };
}
