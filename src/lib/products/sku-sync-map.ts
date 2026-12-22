import { AppError } from "@/lib/errors";

export type AccurateItemType = "single" | "group";

/** One web/Jubelio SKU mapped to Accurate invoice fields and HPP source. */
export type SkuSyncMap = {
  sku: string;
  accurateSku: string;
  accurateItemType: AccurateItemType;
  accurateUnitName: string | null;
  accurateQty: number;
  costSourceSku: string | null;
  hppUnitMultiplier: number;
  notes: string;
  deletedAt: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  updatedBy: string | null;
};

export type SkuSyncMapInput = {
  sku: string;
  accurateSku?: string | null;
  accurateItemType?: string | null;
  accurateUnitName?: string | null;
  accurateQty?: number | string | null;
  costSourceSku?: string | null;
  hppUnitMultiplier?: number | string | null;
  notes?: string | null;
};

export type ResolvedSkuMap = {
  sku: string;
  accurateSku: string;
  accurateItemType: AccurateItemType;
  accurateUnitName: string | null;
  accurateQty: number;
  costSourceSku: string;
  hppUnitMultiplier: number;
};

export type MappedInvoiceLine = {
  sku: string;
  itemNo: string;
  quantity: number;
  unitPrice: number | null;
  itemUnitName: string | null;
};

const BAGUS_GROUP: { sku: string; parent: string; note: string }[] = [
  { sku: "BGSABLK001L", parent: "100055", note: "Group Accurate. HPP dari SKU induk 100055 (Anti Bau Lemari)." },
  { sku: "BGSABLP001L", parent: "100055", note: "Group Accurate. HPP dari SKU induk 100055 (Anti Bau Lemari)." },
  { sku: "BGSABM001L", parent: "100053", note: "Group Accurate. HPP dari SKU induk 100053 (Anti Bau Mobil)." },
  { sku: "BGSABMH001L", parent: "100053", note: "Group Accurate. HPP dari SKU induk 100053 (Anti Bau Mobil)." },
  { sku: "BGSABT001L", parent: "100054", note: "Group Accurate. HPP dari SKU induk 100054 (Anti Bau Toilet)." },
  { sku: "BGSSRA450BR", parent: "BGSSRA450", note: "Group Accurate. HPP dari SKU induk BGSSRA450." },
  { sku: "BGSSRA700BR", parent: "BGSSRA700", note: "Group Accurate. HPP dari SKU induk BGSSRA700." },
  { sku: "BGSSRA700HT", parent: "BGSSRA700", note: "Group Accurate. HPP dari SKU induk BGSSRA700." },
  { sku: "BGSSRA700PT", parent: "BGSSRA700", note: "Group Accurate. HPP dari SKU induk BGSSRA700." },
  { sku: "BGSSRARF450PN", parent: "BGSSRARF450", note: "Group Accurate. HPP dari SKU induk BGSSRARF450." },
  { sku: "BGSSRARF450PP", parent: "BGSSRARF450", note: "Group Accurate. HPP dari SKU induk BGSSRARF450." },
];

function seedRow(partial: Omit<SkuSyncMap, "deletedAt" | "createdAt" | "updatedAt" | "updatedBy">): SkuSyncMap {
  return { ...partial, deletedAt: null, createdAt: null, updatedAt: null, updatedBy: null };
}

/** Built-in mapping used when the table is missing or demo mode has no saved rows yet. */
const BAGUS_GROUP_SKUS = new Set(BAGUS_GROUP.map((row) => row.sku));

/** Old demo/file seed stored Bagus units as Pcs. Accurate's default unit is PCS, so omit the name. */
export function upgradeLegacyBagusSeedUnit(row: SkuSyncMap): SkuSyncMap {
  if (!BAGUS_GROUP_SKUS.has(row.sku) || row.accurateItemType !== "group") return row;
  if (row.accurateUnitName !== "Pcs") return row;
  return { ...row, accurateUnitName: null };
}

export const SEEDED_SKU_SYNC_MAPS: SkuSyncMap[] = [
  seedRow({
    sku: "MRI001002L",
    accurateSku: "MRI001002L",
    accurateItemType: "single",
    accurateUnitName: "Box",
    accurateQty: 1,
    costSourceSku: null,
    hppUnitMultiplier: 3,
    notes: "1 pcs web = 1 Box Accurate (3 PCS). HPP = HPP PCS × 3.",
  }),
  ...BAGUS_GROUP.map((row) => seedRow({
    sku: row.sku,
    accurateSku: row.sku,
    accurateItemType: "group",
    accurateUnitName: null,
    accurateQty: 1,
    costSourceSku: row.parent,
    hppUnitMultiplier: 1,
    notes: row.note,
  })),
];

export function identitySkuMap(sku: string): ResolvedSkuMap {
  const trimmed = sku.trim();
  return {
    sku: trimmed,
    accurateSku: trimmed,
    accurateItemType: "single",
    accurateUnitName: null,
    accurateQty: 1,
    costSourceSku: trimmed,
    hppUnitMultiplier: 1,
  };
}

export function skuMapIndex(rows: readonly SkuSyncMap[]): Map<string, SkuSyncMap> {
  const index = new Map<string, SkuSyncMap>();
  for (const row of rows) {
    if (row.deletedAt) continue;
    const sku = row.sku.trim();
    if (sku) index.set(sku, row);
  }
  return index;
}

function asSkuMapIndex(maps?: ReadonlyMap<string, SkuSyncMap> | readonly SkuSyncMap[] | null): ReadonlyMap<string, SkuSyncMap> {
  if (!maps) return new Map();
  if (typeof (maps as ReadonlyMap<string, SkuSyncMap>).get === "function") return maps as ReadonlyMap<string, SkuSyncMap>;
  return skuMapIndex(maps as readonly SkuSyncMap[]);
}

export function resolveSkuMap(sku: string, maps?: ReadonlyMap<string, SkuSyncMap> | readonly SkuSyncMap[] | null): ResolvedSkuMap {
  const trimmed = sku.trim();
  const index = asSkuMapIndex(maps);
  const row = index.get(trimmed);
  if (!row) return identitySkuMap(trimmed);
  const accurateSku = row.accurateSku.trim() || trimmed;
  const costSource = (row.costSourceSku ?? "").trim() || accurateSku;
  return {
    sku: trimmed,
    accurateSku,
    accurateItemType: row.accurateItemType === "group" ? "group" : "single",
    accurateUnitName: row.accurateUnitName?.trim() || null,
    accurateQty: row.accurateQty > 0 ? row.accurateQty : 1,
    costSourceSku: costSource,
    hppUnitMultiplier: row.hppUnitMultiplier > 0 ? row.hppUnitMultiplier : 1,
  };
}

/** Accurate 0 or a non-positive cost is missing HPP. Manual 0 is a separate override. */
export function usableAccurateCost(unitCost: number | null | undefined): unitCost is number {
  return unitCost != null && Number.isFinite(unitCost) && unitCost > 0;
}

export function applyHppMultiplier(unitCost: number, multiplier: number): number {
  const ratio = multiplier > 0 ? multiplier : 1;
  return Math.round(unitCost * ratio * 100) / 100;
}

export function mapInvoiceLine(
  line: { sku: string; qty: number; unitPrice: number | null },
  maps?: ReadonlyMap<string, SkuSyncMap> | readonly SkuSyncMap[] | null,
): MappedInvoiceLine {
  const mapped = resolveSkuMap(line.sku, maps);
  const quantity = line.qty * mapped.accurateQty;
  const unitPrice = line.unitPrice == null ? null : line.unitPrice / mapped.accurateQty;
  return {
    sku: line.sku,
    itemNo: mapped.accurateSku,
    quantity,
    unitPrice,
    itemUnitName: mapped.accurateUnitName,
  };
}

export function mappedInvoiceLines(
  lines: { sku: string; qty: number }[],
  maps?: ReadonlyMap<string, SkuSyncMap> | readonly SkuSyncMap[] | null,
): { sku: string; qty: number }[] {
  return lines.map((line) => {
    const mapped = mapInvoiceLine({ sku: line.sku, qty: line.qty, unitPrice: null }, maps);
    return { sku: mapped.itemNo, qty: mapped.quantity };
  });
}

function positiveNumber(value: unknown, label: string, fallback: number): number {
  if (value == null || value === "") return fallback;
  const parsed = typeof value === "number" ? value : Number(String(value).trim().replace(",", "."));
  if (!Number.isFinite(parsed) || !(parsed > 0)) throw new AppError(`${label} harus lebih dari 0.`);
  return parsed;
}

export function parseSkuSyncMapInput(input: SkuSyncMapInput): Omit<SkuSyncMap, "deletedAt" | "createdAt" | "updatedAt" | "updatedBy"> {
  const sku = String(input.sku ?? "").trim();
  if (!sku) throw new AppError("SKU Web wajib diisi.");
  const accurateSku = String(input.accurateSku ?? "").trim() || sku;
  const typeRaw = String(input.accurateItemType ?? "single").trim().toLowerCase();
  if (typeRaw !== "single" && typeRaw !== "group") throw new AppError("Tipe Accurate harus Single atau Group.");
  const unit = String(input.accurateUnitName ?? "").trim();
  const costSource = String(input.costSourceSku ?? "").trim();
  return {
    sku,
    accurateSku,
    accurateItemType: typeRaw,
    accurateUnitName: unit || null,
    accurateQty: positiveNumber(input.accurateQty, "Qty Accurate", 1),
    costSourceSku: costSource || null,
    hppUnitMultiplier: positiveNumber(input.hppUnitMultiplier, "Rasio HPP", 1),
    notes: String(input.notes ?? "").trim(),
  };
}

export function mapSummary(row: Pick<SkuSyncMap, "sku" | "accurateSku" | "accurateItemType" | "accurateUnitName" | "accurateQty" | "costSourceSku" | "hppUnitMultiplier">): string {
  const unit = row.accurateUnitName?.trim() || "unit dasar";
  const hppSource = row.costSourceSku?.trim() || row.accurateSku;
  const type = row.accurateItemType === "group" ? "Group" : "Single";
  return `1 pcs ${row.sku} = ${row.accurateSku}, ${type}, ${unit}, qty ${row.accurateQty}, sumber HPP ${hppSource}, rasio HPP ${row.hppUnitMultiplier}`;
}
