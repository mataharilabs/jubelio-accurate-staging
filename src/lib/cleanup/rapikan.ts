/**
 * Port of the approved scripts/rapikan.py (v2, 17 columns).
 * Province and city values match an existing mapping after case, spacing, and a
 * unique prefix check. Anything still unknown is kept raw and flagged.
 */

import { allocateBundleAmounts, parentFromBundleKey, type WeightPart } from "@/lib/domain/bundle-weight";
import { buyerCodeFromName, usesBuyerCode } from "@/lib/cleanup/customer-code";
import { findCity, findProvince } from "@/lib/region/names";

export const DROPPED_STATUSES = new Set(["PENDING", "PAID", "CANCELED", "CANCELLED", "CANCEL"]);
export const CANCEL_STATUSES = new Set(["CANCELED", "CANCELLED", "CANCEL"]);

const INVISIBLE = /[\u200b-\u200f\u2060\ufeff\u00a0]/g;

export const CLEAN_COLUMNS = [
  "Tanggal Pesanan",
  "No Pesanan",
  "Channel",
  "Store Name",
  "SKU",
  "Qty",
  "Unit Price",
  "Sub Total",
  "Total Nilai Pesanan",
  "Total Diskon",
  "Unit Diskon",
  "Revenue per Unit",
  "Customer Name",
  "Customer Code",
  "Province",
  "City",
  "Kurir",
] as const;

export type RawSalesRow = {
  tanggal: Date | null;
  noPesanan: string | null;
  ref: string | null;
  channel: string | null;
  namaToko: string | null;
  pelanggan: string | null;
  kota: string | null;
  provinsi: string | null;
  namaBarang: string | null;
  sku: string | null;
  qty: number;
  hargaJual: number;
  itemCodeBundle: string | null;
  itemNameBundle: string | null;
  qtyBundle: number;
  kurir: string | null;
  lokasiGudang: string | null;
  status: string | null;
  totalPenjualanPerProduk: number;
  diskon: number;
  diskonLainnya: number;
  biayaLainnya: number;
};

export type ChannelStoreMapping = {
  channelRaw: string;
  storeRaw: string;
  channel: string;
  store: string;
};

export type ProvinceMapping = {
  raw: string;
  official: string;
  needsReview: boolean;
};

export type CityMapping = {
  provinceRaw: string;
  cityRaw: string;
  official: string;
  needsReview: boolean;
};

export type CleanLine = {
  tanggal: string;
  day: string;
  noPesanan: string;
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
  customerName: string;
  customerCode: string;
  province: string;
  city: string;
  /** Jubelio's province text, before the official mapping is applied. */
  provinceRaw?: string;
  kurir: string;
  status: string;
  lokasiGudang: string | null;
  missingWeight: boolean;
  bundleKey: string | null;
  flags: string[];
};

export type DroppedCancel = {
  noPesanan: string;
  status: string;
  tanggal: string | null;
  day: string | null;
};

export type CleanResult = {
  lines: CleanLine[];
  droppedCount: number;
  missingKeys: string[];
  droppedCancels: DroppedCancel[];
  unmappedChannels: { channel: string; store: string }[];
};

export type RapikanMaps = {
  /** Legacy per-item bobot. Ignored when componentWeights is set. */
  weights: Map<string, number>;
  /** Per-component percentages keyed by parent bundle SKU. Last component absorbs rounding. */
  componentWeights?: Map<string, WeightPart[]> | null;
  channels: Map<string, { channel: string; store: string }>;
  provinces: Map<string, ProvinceMapping>;
  cities: Map<string, CityMapping>;
};

const POS_CITY: { prefix: string; city: string; province: string }[] = [
  { prefix: "lintas sby", city: "Surabaya", province: "Jawa Timur" },
  { prefix: "lintas jkt", city: "Jakarta", province: "DKI Jakarta" },
];

export function normKey(value: unknown): string {
  return String(value ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export function channelStoreKey(channel: string, store: string, pos = false): string {
  return `${normKey(channel)}\u0000${pos ? "" : normKey(store)}`;
}

export function provinceKey(raw: string): string {
  return raw ?? "";
}

export function cityKey(provinceRaw: string, cityRaw: string): string {
  return `${provinceRaw ?? ""}\u0000${cityRaw ?? ""}`;
}

export function num(value: unknown): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return 0;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
}

export function text(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    if (Number.isInteger(value)) return String(value);
    return String(value);
  }
  if (value instanceof Date) return value.toISOString();
  const s = String(value);
  if (!s.trim()) return null;
  return s;
}

export function stripInvisible(value: string | null): string | null {
  if (value == null) return null;
  return value.replace(INVISIBLE, "");
}

/** Old 3-letter Rapi code. Only orders before 1 December 2026 keep it (see resolveCustomerCode). */
export function customerCode(name: string | null | undefined): string {
  const letters = String(name ?? "").replace(/[^A-Za-z]/g, "").toUpperCase();
  return (letters + "XXX").slice(0, 3);
}

/**
 * AJ-41: customer code stored on an order.
 * Order day on or after 2026-12-01 (WIB): first 5 characters of the buyer name as stored, always recomputed,
 * so a file value, an old 3-letter code or a name change never leaves a stale code.
 * Earlier orders: the value from the file when there is one, else the old 3-letter code.
 */
export function resolveCustomerCode(name: string | null | undefined, day: string | null | undefined, provided?: string | null): string {
  if (usesBuyerCode(day)) return buyerCodeFromName(name);
  return provided || customerCode(name);
}

/** Wall-clock stamp stored as UTC components, rounded to the nearest second. */
export function wallClock(date: Date | null): { iso: string; day: string } | null {
  if (!date || Number.isNaN(date.getTime())) return null;
  const rounded = new Date(Math.round(date.getTime() / 1000) * 1000);
  const iso = rounded.toISOString().replace(".000Z", "");
  return { iso, day: iso.slice(0, 10) };
}

function finiteOrNull(value: number): number | null {
  return Number.isFinite(value) ? value : null;
}

/** Item or bundle name is Bee & Flower or Flauhra. Matching is case-insensitive. */
export function isBeeFlowerBrand(name: string | null | undefined): boolean {
  const value = (name ?? "").toLowerCase();
  return value.includes("bee & flower") || value.includes("bee flower") || value.includes("flauhra");
}

type Working = {
  tanggal: Date | null;
  noPesanan: string;
  channel: string;
  storeRaw: string;
  brandItem: boolean;
  storeName: string;
  sku: string;
  productName: string;
  qty: number;
  unitPrice: number | null;
  orderDisc: number;
  customerName: string;
  province: string;
  city: string;
  provinceRaw: string;
  kurir: string;
  status: string;
  lokasiGudang: string | null;
  missingWeight: boolean;
  bundleKey: string | null;
  flags: string[];
  pos: boolean;
  provinceRawEmpty: boolean;
  parentSku: string | null;
  parentAmount: number | null;
  bundleGroup: number | null;
  allocatedSub: number | null;
};

function applyComponentWeights(rows: Working[], defs: Map<string, WeightPart[]>, missing: Set<string>) {
  const groups = new Map<number, Working[]>();
  for (const row of rows) {
    if (row.bundleGroup == null) continue;
    const list = groups.get(row.bundleGroup) ?? [];
    list.push(row);
    groups.set(row.bundleGroup, list);
  }
  for (const list of groups.values()) {
    const parent = list[0]?.parentSku ?? null;
    const defined = parent ? defs.get(parent) : undefined;
    const bySku = new Map((defined ?? []).map((part) => [part.sku, part]));
    const order = new Map((defined ?? []).map((part, index) => [part.sku, index]));
    const parentAmount = list.find((row) => row.parentAmount != null)?.parentAmount ?? null;
    const usable = list.filter((row) => parentAmount != null && bySku.has(row.sku));
    for (const row of list) {
      if (usable.includes(row)) continue;
      row.missingWeight = true;
      row.unitPrice = null;
      row.allocatedSub = null;
      if (!row.flags.includes("bobot")) row.flags.push("bobot");
      if (row.bundleKey) missing.add(row.bundleKey);
    }
    if (!usable.length || parentAmount == null) continue;
    usable.sort((a, b) => (order.get(a.sku) ?? 0) - (order.get(b.sku) ?? 0));
    const allocated = allocateBundleAmounts(parentAmount, usable.map((row) => ({
      sku: row.sku,
      qty: row.qty,
      weightPct: bySku.get(row.sku)!.weightPct,
    })));
    usable.forEach((row, index) => {
      const share = allocated[index];
      row.missingWeight = false;
      row.flags = row.flags.filter((flag) => flag !== "bobot");
      row.allocatedSub = share.amount;
      row.unitPrice = row.qty !== 0 ? share.amount / row.qty : 0;
    });
  }
}

export function rapikan(rows: RawSalesRow[], maps: RapikanMaps, range?: { from?: string | null; to?: string | null }): CleanResult {
  const from = range?.from || null;
  const to = range?.to || null;
  const provinceRows = [...maps.provinces.values()];
  const cityRows = [...maps.cities.values()];
  const working: Working[] = [];
  let droppedCount = 0;
  const missing = new Set<string>();
  const weightMode = Boolean(maps.componentWeights?.size);
  let bundleSeq = 0;
  let openBundleKey = "";
  const openBundleSkus = new Set<string>();
  const unmappedChannelKeys = new Map<string, { channel: string; store: string }>();
  const cancelByOrder = new Map<string, DroppedCancel>();
  const keptOrders = new Set<string>();

  for (const row of rows) {
    const clock = wallClock(row.tanggal);
    if (clock && from && clock.day < from) continue;
    if (clock && to && clock.day > to) continue;
    if (!clock && (from || to)) continue;

    const status = text(row.status);
    const statusUp = (status ?? "").toUpperCase();
    const ref = stripInvisible(text(row.ref));
    const sumber = stripInvisible(text(row.noPesanan));
    const noPesanan = ref != null && ref.trim() !== "" ? ref : (sumber ?? "");

    if (status && DROPPED_STATUSES.has(statusUp)) {
      droppedCount += 1;
      if (noPesanan && CANCEL_STATUSES.has(statusUp) && !cancelByOrder.has(noPesanan)) {
        cancelByOrder.set(noPesanan, { noPesanan, status, tanggal: clock?.iso ?? null, day: clock?.day ?? null });
      }
      continue;
    }

    const skuRaw = stripInvisible(text(row.sku));
    const bundleRaw = stripInvisible(text(row.itemCodeBundle));
    const isBundle = bundleRaw != null && bundleRaw.trim() !== "";
    const bundleKey = isBundle ? `${(skuRaw ?? "").trim()}-${bundleRaw.trim()}` : null;
    const channelRaw = text(row.channel);
    const storeRaw = text(row.namaToko);
    const pos = (channelRaw ?? "").trim().toUpperCase() === "SHOPEE" ? false : (channelRaw ?? "").trim().toUpperCase() === "JUBELIO-POS";
    const shopee = (channelRaw ?? "").trim().toUpperCase() === "SHOPEE";
    const componentSku = (bundleRaw ?? "").trim();
    const parentSku = isBundle && bundleKey ? parentFromBundleKey(bundleKey, componentSku) : null;
    const defined = parentSku ? maps.componentWeights?.get(parentSku) : undefined;
    const usePct = Boolean(defined?.length);
    const missingWeight = isBundle && (usePct ? !defined!.some((part) => part.sku === componentSku) : bundleKey == null || !maps.weights.has(bundleKey));
    const bobot = isBundle
      ? (usePct || bundleKey == null || !maps.weights.has(bundleKey) ? null : maps.weights.get(bundleKey)!)
      : 1;
    if (!usePct && missingWeight && bundleKey) missing.add(bundleKey);
    let bundleGroup: number | null = null;
    if (usePct && isBundle) {
      const groupKey = `${noPesanan}\0${parentSku ?? ""}`;
      if (groupKey !== openBundleKey || openBundleSkus.has(componentSku)) {
        bundleSeq += 1;
        openBundleKey = groupKey;
        openBundleSkus.clear();
      }
      openBundleSkus.add(componentSku);
      bundleGroup = bundleSeq;
    }

    const qtyRaw = num(row.qty);
    const unitPrice = bobot == null
      ? null
      : finiteOrNull(shopee ? (row.totalPenjualanPerProduk * bobot) / qtyRaw : num(row.hargaJual) * bobot);
    const orderDisc = shopee ? num(row.diskonLainnya) : num(row.diskon) + num(row.diskonLainnya) + num(row.biayaLainnya);
    const qty = Math.trunc(isBundle ? num(row.qtyBundle) * qtyRaw : qtyRaw);

    const ck = channelStoreKey(channelRaw ?? "", storeRaw ?? "", pos);
    const hit = maps.channels.get(ck);
    const flags: string[] = [];
    if (!hit) {
      flags.push("channel");
      unmappedChannelKeys.set(ck, { channel: channelRaw ?? "", store: pos ? "" : (storeRaw ?? "") });
    }
    if (missingWeight) flags.push("bobot");

    const provRaw = text(row.provinsi) ?? "";
    const kotaRaw = text(row.kota) ?? "";
    const provMap = findProvince(provinceRows, provRaw);
    const cityMap = findCity(cityRows, provRaw, kotaRaw, provinceRows);
    const province = provMap && provMap.official ? provMap.official : provRaw;
    let city = cityMap && cityMap.official ? cityMap.official : kotaRaw;
    if (!provMap) flags.push("provinsi");
    if (!cityMap) {
      if (!kotaRaw.trim()) city = "Tanpa nama kota";
      else flags.push("kota");
    }
    if (provMap?.needsReview) flags.push("provinsi");
    if (cityMap?.needsReview) flags.push("kota");

    const itemName = text(row.namaBarang);
    const bundleName = text(row.itemNameBundle);
    const productName = (isBundle ? bundleName : null) || itemName || "";
    if (noPesanan) keptOrders.add(noPesanan);

    working.push({
      tanggal: row.tanggal,
      noPesanan,
      channel: hit ? hit.channel : (channelRaw ?? ""),
      storeRaw: (storeRaw ?? "").trim(),
      brandItem: isBeeFlowerBrand(itemName) || isBeeFlowerBrand(bundleName),
      storeName: hit ? hit.store : (storeRaw ?? ""),
      sku: (isBundle ? bundleRaw! : (skuRaw ?? "")).trim(),
      productName,
      qty,
      unitPrice,
      orderDisc,
      customerName: text(row.pelanggan) ?? "",
      province,
      city,
      provinceRaw: provRaw,
      kurir: text(row.kurir) ?? "",
      status: status ?? "",
      lokasiGudang: text(row.lokasiGudang),
      missingWeight,
      bundleKey,
      flags,
      pos,
      provinceRawEmpty: !provRaw.trim(),
      parentSku,
      parentAmount: isBundle ? (shopee ? num(row.totalPenjualanPerProduk) : num(row.hargaJual) * num(row.qty)) : null,
      bundleGroup,
      allocatedSub: null,
    });
  }

  if (weightMode && maps.componentWeights) applyComponentWeights(working, maps.componentWeights, missing);

  const byOrder = new Map<string, Working[]>();
  for (const row of working) {
    const list = byOrder.get(row.noPesanan) ?? [];
    list.push(row);
    byOrder.set(row.noPesanan, list);
  }
  for (const rows of byOrder.values()) {
    if (rows.some((row) => row.pos)) continue;
    if (rows.some((row) => row.storeRaw !== "")) continue;
    if (rows.length > 0 && rows.every((row) => row.brandItem)) {
      for (const row of rows) row.storeName = "Bee & Flower";
      continue;
    }
    for (const row of rows) {
      if (!row.storeName.trim()) row.storeName = "Jansen Official Store";
    }
  }

  for (const row of working) {
    if (!row.pos) continue;
    const loc = (row.lokasiGudang ?? "").trim().toLowerCase();
    const hit = POS_CITY.find((item) => loc.startsWith(item.prefix));
    if (!hit) {
      if (loc) row.flags.push("pos-kota");
      continue;
    }
    // The warehouse decides the place, so there is nothing to map and no review to open.
    row.city = hit.city;
    row.flags = row.flags.filter((flag) => flag !== "kota");
    if (row.provinceRawEmpty) {
      row.province = hit.province;
      row.flags = row.flags.filter((flag) => flag !== "provinsi");
    }
  }

  type Group = Working & { sub: number | null; count: number };
  const groups = new Map<string, Group>();
  for (const row of working) {
    const key = `${row.noPesanan}\u0000${row.sku}`;
    const sub = row.allocatedSub != null ? row.allocatedSub : row.unitPrice == null ? null : row.qty * row.unitPrice;
    const existing = groups.get(key);
    if (!existing) {
      groups.set(key, { ...row, sub, count: 1, flags: [...row.flags] });
      continue;
    }
    existing.qty += row.qty;
    existing.count += 1;
    if (existing.sub == null || sub == null) existing.sub = null;
    else existing.sub += sub;
    if (row.missingWeight) existing.missingWeight = true;
    for (const flag of row.flags) if (!existing.flags.includes(flag)) existing.flags.push(flag);
    if (row.status.toUpperCase() === "RETURNED") existing.status = row.status;
  }

  const merged: (Group & { unitPrice: number | null })[] = [];
  for (const group of groups.values()) {
    const unitPrice = group.sub == null ? null : group.qty !== 0 ? group.sub / group.qty : 0;
    merged.push({ ...group, unitPrice });
  }

  const orderSub = new Map<string, number | null>();
  const orderStatus = new Map<string, string>();
  for (const row of merged) {
    const prev = orderSub.get(row.noPesanan);
    if (prev === undefined) orderSub.set(row.noPesanan, row.sub);
    else if (prev == null || row.sub == null) orderSub.set(row.noPesanan, null);
    else orderSub.set(row.noPesanan, prev + row.sub);
    const st = orderStatus.get(row.noPesanan);
    if (!st || row.status.toUpperCase() === "RETURNED") orderStatus.set(row.noPesanan, row.status);
  }

  const lines: CleanLine[] = merged.map((row) => {
    const total = orderSub.get(row.noPesanan) ?? null;
    const status = orderStatus.get(row.noPesanan) ?? row.status;
    const unitDiskon = total == null
      ? null
      : total !== 0 && row.qty !== 0
        ? (row.sub! / total) * row.orderDisc / row.qty
        : 0;
    const revenue = row.unitPrice == null || unitDiskon == null ? null : row.unitPrice - unitDiskon;
    const clock = wallClock(row.tanggal);
    return {
      tanggal: clock?.iso ?? "",
      day: clock?.day ?? "",
      noPesanan: row.noPesanan,
      channel: row.channel,
      storeName: row.storeName,
      sku: row.sku,
      productName: row.productName,
      qty: row.qty,
      unitPrice: row.unitPrice,
      subTotal: row.sub,
      totalNilaiPesanan: total,
      totalDiskon: row.orderDisc,
      unitDiskon,
      revenuePerUnit: revenue,
      customerName: row.customerName,
      customerCode: resolveCustomerCode(row.customerName, clock?.day, null),
      province: row.province,
      city: row.city,
      provinceRaw: row.provinceRaw,
      kurir: row.kurir,
      status,
      lokasiGudang: row.lokasiGudang,
      missingWeight: row.missingWeight,
      bundleKey: row.bundleKey,
      flags: [...new Set(row.flags)],
    };
  });

  const droppedCancels = [...cancelByOrder.values()].filter((row) => !keptOrders.has(row.noPesanan));
  return {
    lines,
    droppedCount,
    missingKeys: [...missing].sort(),
    droppedCancels,
    unmappedChannels: [...unmappedChannelKeys.values()],
  };
}

/** Recompute order money after a manual edit. Total Diskon stays at order level. */
export function recomputeLines<T extends { qty: number; unitPrice: number | null }>(
  lines: T[],
  totalDiskon: number,
): (T & { subTotal: number | null; totalNilaiPesanan: number | null; totalDiskon: number; unitDiskon: number | null; revenuePerUnit: number | null })[] {
  const subs = lines.map((line) => (line.unitPrice == null ? null : line.qty * line.unitPrice));
  const total = subs.some((value) => value == null) ? null : subs.reduce<number>((sum, value) => sum + (value ?? 0), 0);
  return lines.map((line, index) => {
    const subTotal = subs[index];
    const unitDiskon = total == null
      ? null
      : total !== 0 && line.qty !== 0 && subTotal != null
        ? (subTotal / total) * totalDiskon / line.qty
        : 0;
    return {
      ...line,
      subTotal,
      totalNilaiPesanan: total,
      totalDiskon,
      unitDiskon,
      revenuePerUnit: line.unitPrice == null || unitDiskon == null ? null : line.unitPrice - unitDiskon,
    };
  });
}
