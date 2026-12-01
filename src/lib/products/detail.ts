import { hppInclusive } from "@/lib/domain/phase3";
import {
  mapFeeRateRow,
  splitFeeRates,
  type AveragePlatformFee,
  type ProductMargin,
} from "@/lib/products/fee-rates";

export type LastHpp = {
  unitCost: number;
  source: "accurate" | "manual";
  periodMonth: string;
  fetchedAt: string | null;
  /** round(DPP × 1.11), the figure profit uses per unit. */
  inclusive: number;
};

export type ProductDetail = {
  found: boolean;
  feesAvailable: boolean;
  sku: string;
  name: string;
  categoryId: string | null;
  categoryName: string | null;
  brandId: string | null;
  brandName: string | null;
  active: boolean;
  accurateFound: "true" | "false" | "unknown";
  firstSoldAt: string | null;
  from: string;
  to: string;
  lastHpp: LastHpp | null;
  channels: AveragePlatformFee[];
  stores: AveragePlatformFee[];
  channelMargins: ProductMargin[];
  storeMargins: ProductMargin[];
  totalAverage: AveragePlatformFee | null;
  totalMargin: ProductMargin | null;
};

function textOrNull(value: unknown): string | null {
  if (value == null || value === "") return null;
  return String(value);
}

export function mapLastHpp(raw: unknown): LastHpp | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  const unitCost = typeof row.unitCost === "number" ? row.unitCost : Number(row.unitCost);
  if (!Number.isFinite(unitCost)) return null;
  return {
    unitCost,
    source: row.source === "manual" ? "manual" : "accurate",
    periodMonth: String(row.periodMonth ?? "").slice(0, 10),
    fetchedAt: textOrNull(row.fetchedAt),
    inclusive: hppInclusive(unitCost),
  };
}

/** Maps `product_detail` JSON. Returns null when the SKU is missing. */
export function mapProductDetail(raw: unknown): ProductDetail | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  if (row.found !== true) return null;
  const sku = textOrNull(row.sku);
  if (!sku) return null;
  const rates = Array.isArray(row.rates) ? row.rates.map(mapFeeRateRow).filter((item) => item != null) : [];
  const split = splitFeeRates(rates);
  const accurate = row.accurateFound === "true" || row.accurateFound === "false" ? row.accurateFound : "unknown";
  return {
    found: true,
    feesAvailable: row.feesAvailable !== false,
    sku,
    name: row.name == null ? "" : String(row.name),
    categoryId: textOrNull(row.categoryId),
    categoryName: textOrNull(row.categoryName),
    brandId: textOrNull(row.brandId),
    brandName: textOrNull(row.brandName),
    active: row.active !== false,
    accurateFound: accurate,
    firstSoldAt: textOrNull(row.firstSoldAt)?.slice(0, 10) ?? null,
    from: String(row.from ?? "").slice(0, 10),
    to: String(row.to ?? "").slice(0, 10),
    lastHpp: mapLastHpp(row.lastHpp),
    channels: split.channels,
    stores: split.stores,
    channelMargins: split.channelMargins,
    storeMargins: split.storeMargins,
    totalAverage: split.totalAverage,
    totalMargin: split.totalMargin,
  };
}
