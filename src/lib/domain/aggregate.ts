import type { DashboardOrderRow, DashboardQuery, DashboardReport, GeoRow, GroupRow, OrderVersion, ProductRow } from "@/lib/db/types";
import { productProfit, rankOrderSets, rankUnpaidOrders } from "@/lib/domain/dashboard-toko";
import { hppInclusive } from "@/lib/domain/phase3";

const BLN = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
const HARI = ["Min", "Sen", "Sel", "Rab", "Kam", "Jum", "Sab"];

export function dayLabel(day: string): string {
  const [year, month, date] = day.split("-").map(Number);
  if (!year || !month || !date) return day;
  const stamp = new Date(Date.UTC(year, month - 1, date));
  return `${HARI[stamp.getUTCDay()]}, ${date} ${BLN[month - 1]}`;
}

export function dayShort(day: string): string {
  const [, month, date] = day.split("-").map(Number);
  if (!month || !date) return day;
  return `${date} ${BLN[month - 1]}`;
}

export function bucketOf(day: string, granularity: DashboardQuery["granularity"]): string {
  if (!day) return "";
  if (granularity === "day") return day;
  if (granularity === "month") return day.slice(0, 7);
  const [year, month, date] = day.split("-").map(Number);
  const stamp = new Date(Date.UTC(year, month - 1, date));
  const dw = (stamp.getUTCDay() + 6) % 7;
  stamp.setUTCDate(stamp.getUTCDate() - dw);
  return stamp.toISOString().slice(0, 10);
}

export function bucketLabel(bucket: string, granularity: DashboardQuery["granularity"]): string {
  if (granularity === "day") return dayLabel(bucket);
  if (granularity === "month") {
    const [year, month] = bucket.split("-").map(Number);
    return `${BLN[(month || 1) - 1]} ${year}`;
  }
  const [year, month, date] = bucket.split("-").map(Number);
  const start = new Date(Date.UTC(year, month - 1, date));
  const end = new Date(start);
  end.setUTCDate(end.getUTCDate() + 6);
  return `Mg ${start.getUTCDate()} ${BLN[start.getUTCMonth()]}–${end.getUTCDate()} ${BLN[end.getUTCMonth()]}`;
}

type Flat = {
  no: string;
  day: string;
  channel: string;
  store: string;
  province: string;
  city: string;
  status: string;
  kurir: string;
  sku: string;
  name: string;
  qty: number;
  gross: number;
  net: number;
  hpp: number;
  miss: boolean;
  brand: string;
  category: string;
};

function selected(list: string[] | undefined, value: string): boolean {
  return !list?.length || list.includes(value);
}

/** Master name wins. A blank master falls back to the line title. */
export function salesProductName(masterName: string | null | undefined, lineName: string | null | undefined): string {
  if (typeof masterName === "string" && masterName !== "") return masterName;
  return lineName ?? "";
}

export function flattenCurrent(versions: OrderVersion[], names?: ReadonlyMap<string, string>): Flat[] {
  const rows: Flat[] = [];
  for (const version of versions) {
    if (!version.isCurrent || version.source === "cancel" || version.source === "manual_delete") continue;
    if (version.dataStatus === "deleted") continue;
    for (const line of version.lines) {
      rows.push({
        no: version.noPesanan,
        day: version.day,
        channel: version.channel,
        store: version.storeName,
        province: version.province,
        city: version.city,
        status: version.status,
        kurir: version.kurir,
        sku: line.sku,
        name: salesProductName(names?.get(line.sku), line.productName),
        qty: line.qty,
        gross: line.subTotal ?? 0,
        net: (line.revenuePerUnit ?? 0) * line.qty,
        hpp: line.unitCogs == null ? 0 : hppInclusive(line.unitCogs) * line.qty,
        miss: line.unitCogs == null,
        brand: "",
        category: "",
      });
    }
  }
  return rows;
}

function isCancelledStatus(status: string): boolean {
  const value = status.trim().toUpperCase();
  return value === "CANCELED" || value === "CANCELLED" || value === "CANCEL" || value.startsWith("CANCEL");
}

export function filterFlat(rows: Flat[], query: DashboardQuery): Flat[] {
  return rows.filter((row) => {
    if (isCancelledStatus(row.status)) return false;
    if (!query.includeReturns && row.status.trim().toUpperCase() === "RETURNED") return false;
    if (query.from && row.day < query.from) return false;
    if (query.to && row.day > query.to) return false;
    if (!selected(query.channels, row.channel)) return false;
    if (!selected(query.stores, row.store)) return false;
    if (!selected(query.provinces, row.province)) return false;
    if (!selected(query.cities, row.city)) return false;
    if (!selected(query.statuses, row.status)) return false;
    if (!selected(query.couriers, row.kurir)) return false;
    if (!selected(query.skus, row.sku)) return false;
    if (!selected(query.brands, row.brand)) return false;
    if (!selected(query.categories, row.category)) return false;
    return true;
  });
}

function group(rows: Flat[], key: (row: Flat) => string): Map<string, { gross: number; net: number; hpp: number; qty: number; orders: Set<string>; name: string; miss: boolean }> {
  const map = new Map<string, { gross: number; net: number; hpp: number; qty: number; orders: Set<string>; name: string; miss: boolean }>();
  for (const row of rows) {
    const id = key(row);
    const item = map.get(id) ?? { gross: 0, net: 0, hpp: 0, qty: 0, orders: new Set<string>(), name: "", miss: false };
    item.gross += row.gross;
    item.net += row.net;
    item.hpp += row.hpp;
    item.qty += row.qty;
    item.miss = item.miss || row.miss;
    item.orders.add(row.no);
    if (row.name > item.name) item.name = row.name;
    map.set(id, item);
  }
  return map;
}

export function aggregate(rows: Flat[], query: DashboardQuery): DashboardReport {
  const orders = new Set(rows.map((row) => row.no));
  const gross = rows.reduce((sum, row) => sum + row.gross, 0);
  const net = rows.reduce((sum, row) => sum + row.net, 0);
  const hpp = rows.reduce((sum, row) => sum + row.hpp, 0);
  const qty = rows.reduce((sum, row) => sum + row.qty, 0);
  const missing = [...new Set(rows.filter((row) => row.miss).map((row) => row.sku))];
  const days = new Set(rows.map((row) => row.day).filter(Boolean)).size;
  const trendMap = group(rows, (row) => bucketOf(row.day, query.granularity));
  const trend = [...trendMap.entries()]
    .sort((a, b) => a[0] < b[0] ? -1 : 1)
    .map(([bucket, item]) => ({
      bucket,
      label: bucketLabel(bucket, query.granularity),
      gross: item.gross,
      net: item.net,
      hpp: item.hpp,
      profit: item.net - item.hpp,
      orders: item.orders.size,
    }));
  const toGroup = (map: Map<string, { gross: number; net: number; hpp: number; qty: number; orders: Set<string> }>): GroupRow[] =>
    [...map.entries()]
      .filter(([key]) => key !== "")
      .map(([key, item]) => ({ key, gross: item.gross, net: item.net, hpp: item.hpp, profit: item.net - item.hpp, qty: item.qty, orders: item.orders.size }))
      .sort((a, b) => b.net - a.net);
  const products: ProductRow[] = [...group(rows, (row) => row.sku).entries()]
    .map(([sku, item]) => ({
      key: sku,
      sku,
      name: item.name,
      gross: item.gross,
      net: item.net,
      hpp: item.hpp,
      profit: item.net - item.hpp,
      qty: item.qty,
      orders: item.orders.size,
      share: net ? item.net / net : 0,
      miss: item.miss,
    }))
    .sort((a, b) => b.net - a.net);
  const geo = (key: (row: Flat) => string): GeoRow[] =>
    [...group(rows, key).entries()]
      .map(([name, item]) => ({ key: name, net: item.net, gross: item.gross, hpp: item.hpp, profit: item.net - item.hpp, orders: item.orders.size, qty: item.qty, share: net ? item.net / net : 0 }))
      .sort((a, b) => b.net - a.net);
  return {
    kpis: {
      gross,
      disc: gross - net,
      net,
      orders: orders.size,
      qty,
      aov: orders.size ? net / orders.size : 0,
      days,
      hpp,
      fee: 0,
      marketing: 0,
      profit: net - hpp,
      missingSkus: missing.length,
      missingSkuSample: missing.slice(0, 4),
    },
    trend,
    channels: toGroup(group(rows, (row) => row.channel)),
    stores: toGroup(group(rows, (row) => row.store)),
    products,
    provinces: geo((row) => row.province),
    cities: geo((row) => row.city),
    brands: toGroup(group(rows, (row) => row.brand)),
    categories: toGroup(group(rows, (row) => row.category)),
    ...orderBoard(rows),
  };
}

/** Order-grain board for the toko lists. Local mode has no fee or payment rows, so unpaid is net ≠ 0. */
function orderBoard(rows: Flat[]): Pick<DashboardReport, "topOrders" | "worstOrders" | "unpaidOrders"> {
  const map = new Map<string, DashboardOrderRow>();
  for (const row of rows) {
    const item = map.get(row.no) ?? {
      noPesanan: row.no,
      day: row.day,
      channel: row.channel,
      storeName: row.store,
      gross: 0,
      net: 0,
      profit: 0,
      hpp: 0,
      fee: 0,
      qty: 0,
      miss: false,
    };
    item.gross += row.gross;
    item.net += row.net;
    item.hpp = (item.hpp ?? 0) + row.hpp;
    item.qty = (item.qty ?? 0) + row.qty;
    item.miss = Boolean(item.miss || row.miss);
    item.profit = productProfit(item.net, item.hpp ?? 0, item.fee ?? 0);
    if (row.day > item.day) item.day = row.day;
    map.set(row.no, item);
  }
  const orders = [...map.values()];
  const ranked = rankOrderSets(orders);
  return { ...ranked, unpaidOrders: rankUnpaidOrders(orders) };
}

export function reportOf(versions: OrderVersion[], query: DashboardQuery, names?: ReadonlyMap<string, string>): DashboardReport {
  const matched = filterFlat(flattenCurrent(versions, names), { ...query, includeReturns: true });
  const returned = matched.filter((row) => row.status.trim().toUpperCase() === "RETURNED");
  const rows = query.includeReturns ? matched : matched.filter((row) => row.status.trim().toUpperCase() !== "RETURNED");
  const report = aggregate(rows, query);
  report.kpis.returnsOrders = new Set(returned.map((row) => row.no)).size;
  report.kpis.returnsNet = returned.reduce((sum, row) => sum + row.net, 0);
  return report;
}
