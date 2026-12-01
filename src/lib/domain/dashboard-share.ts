/** How many named slices a contribution donut keeps before folding the rest into Lainnya. */
export const PIE_TOP_N = 8;

export const PIE_OTHERS_KEY = "__lainnya__";
export const PIE_OTHERS_LABEL = "Lainnya";

/**
 * Dashboard Produk, after the KPI row. The page renders these in this order.
 * Tren is the selected product set. The rank cards are scoped to that set
 * (empty selection means every sales-line SKU).
 */
export const PRODUK_SECTIONS = [
  "Tren Penjualan",
  "Top 10 Produk",
  "Top 10 Provinsi/Kota",
  "Top 10 Toko",
  "Top 10 Channel",
] as const;

export type ProdukSection = (typeof PRODUK_SECTIONS)[number];

/** Toko cards that show a contribution donut. Order lists and marketing stay as lists. */
export const TOKO_PIE_SECTIONS = [
  "Top 10 toko",
  "Top 10 channel",
  "Top 10 Provinsi/Kota",
  "Top 10 Brand",
] as const;

export type ShareInput = {
  key: string;
  label: string;
  /** Signed metric. Only positive amounts become slices. */
  value: number;
  href?: string;
};

export type ShareSlice = {
  key: string;
  label: string;
  value: number;
  /** Fraction of the positive total. Slices sum to 1. */
  share: number;
  href?: string;
  others: boolean;
};

export type ShareChart = {
  slices: ShareSlice[];
  /** Rows with a negative metric. They stay in the list and are left out of the donut. */
  omittedNegative: number;
};

/**
 * Trim the product picker to the sales-line SKUs the report should filter on.
 * Empty means every product. Duplicates and blanks are dropped; order is kept.
 */
export function normalizeProductSkus(skus: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of skus) {
    const sku = raw.trim();
    if (!sku || seen.has(sku)) continue;
    seen.add(sku);
    out.push(sku);
  }
  return out;
}

export function formatSharePct(share: number): string {
  if (!Number.isFinite(share)) return "—";
  return `${(share * 100).toFixed(1).replace(".", ",")}%`;
}

function mergeRows(rows: readonly ShareInput[]): ShareInput[] {
  const map = new Map<string, ShareInput>();
  for (const row of rows) {
    if (!Number.isFinite(row.value)) continue;
    const key = row.key || row.label;
    const prev = map.get(key);
    if (!prev) {
      map.set(key, { ...row, key, label: row.label || key || "—" });
      continue;
    }
    prev.value += row.value;
    if (!prev.href && row.href) prev.href = row.href;
  }
  return [...map.values()];
}

/**
 * Top N positive contributions plus one Lainnya slice for the rest.
 * A pie cannot show a negative share, so negative rows are counted and omitted.
 * Zero rows are dropped. Lainnya is omitted when nothing positive is left over.
 */
export function shareSlices(rows: readonly ShareInput[], options?: { topN?: number; othersHref?: string }): ShareChart {
  const topN = Math.max(1, options?.topN ?? PIE_TOP_N);
  const merged = mergeRows(rows);
  const omittedNegative = merged.filter((row) => row.value < 0).length;
  const positive = merged
    .filter((row) => row.value > 0)
    .sort((a, b) => (b.value - a.value) || a.label.localeCompare(b.label, "id"));
  const total = positive.reduce((sum, row) => sum + row.value, 0);
  if (!(total > 0)) return { slices: [], omittedNegative };
  const head = positive.slice(0, topN);
  const rest = positive.slice(topN);
  const slices: ShareSlice[] = head.map((row) => ({
    key: row.key,
    label: row.label,
    value: row.value,
    share: row.value / total,
    href: row.href,
    others: false,
  }));
  const restValue = rest.reduce((sum, row) => sum + row.value, 0);
  if (restValue > 0) {
    slices.push({
      key: PIE_OTHERS_KEY,
      label: PIE_OTHERS_LABEL,
      value: restValue,
      share: restValue / total,
      href: options?.othersHref,
      others: true,
    });
  }
  return { slices, omittedNegative };
}
