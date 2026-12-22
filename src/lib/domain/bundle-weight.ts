import type { BundleComponent, BundleDefinition, BundleWeightBasis } from "@/lib/db/types";

export type WeightPart = { sku: string; qty: number; weightPct: number };

export type AllocatedPart = WeightPart & { amount: number; unitPrice: number };

/** HPP of an exploded component line stays the component cost times its quantity. */
export function componentExtendedCost(unitCost: number, qty: number): number {
  return unitCost * qty;
}

export function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

/**
 * Percentage weights for a paket. Qty mode splits by component quantity.
 * Equal mode (and qty mode when a qty is missing) splits evenly.
 * The last component absorbs the rounding difference so the total is 100.
 */
/**
 * Independent rounding can push the running total past 100, which makes the
 * last share negative. Walk cumulative rounded shares instead, and cap each
 * target at 100 so every share stays nonnegative and the parts still total 100.
 */
function splitCumulative(basis: number[], total: number): number[] {
  let cumulative = 0;
  let used = 0;
  return basis.map((value, index) => {
    if (index === basis.length - 1) return round4(Math.max(0, 100 - used));
    cumulative += value;
    const target = Math.min(100, round4((100 * cumulative) / total));
    const pct = round4(Math.max(0, target - used));
    used = round4(used + pct);
    return pct;
  });
}

export function splitWeights(rows: { qty: number }[], mode: "qty" | "equal" = "qty"): number[] {
  if (!rows.length) return [];
  const byQty = mode === "qty" && rows.every((row) => row.qty > 0);
  const basis = rows.map((row) => (byQty ? row.qty : 1));
  const total = basis.reduce((sum, value) => sum + value, 0);
  if (!(total > 0)) return basis.map(() => 0);
  let used = 0;
  const weights = basis.map((value, index) => {
    if (index === basis.length - 1) return round4(100 - used);
    const pct = round4((100 * value) / total);
    used = round4(used + pct);
    return pct;
  });
  if (weights[weights.length - 1] >= 0) return weights;
  return splitCumulative(basis, total);
}

/** True when a legacy bundle_weights key already defines this paket, so auto rows must not replace it. */
export function coveredByLegacyWeight(bundleSku: string, componentSkus: readonly string[], keys: readonly string[]): boolean {
  const sku = bundleSku.trim();
  if (!sku) return false;
  const components = componentSkus.map((item) => item.trim()).filter(Boolean);
  for (const raw of keys) {
    const key = raw.trim();
    if (!key) continue;
    if (key === sku) return true;
    if (components.some((component) => parentFromBundleKey(key, component) === sku)) return true;
  }
  return false;
}

export function weightTotalError(rows: { sku?: string; qty?: number; weightPct: number }[]): string | null {
  if (!rows.length) return "Paket harus punya minimal satu komponen.";
  const seen = new Set<string>();
  for (const row of rows) {
    const sku = row.sku?.trim() ?? "";
    if (row.sku != null && !sku) return "SKU komponen wajib diisi.";
    if (sku) {
      if (seen.has(sku)) return `SKU ${sku} dobel di paket yang sama.`;
      seen.add(sku);
    }
    if (row.qty != null && !(row.qty > 0)) return "Qty komponen harus lebih dari 0.";
    if (!Number.isFinite(row.weightPct) || row.weightPct < 0) return "Bobot tidak boleh negatif.";
  }
  const total = round4(rows.reduce((sum, row) => sum + row.weightPct, 0));
  if (Math.abs(total - 100) > 0.0001) return `Total bobot harus tepat 100%. Sekarang ${total}%.`;
  return null;
}

/**
 * Split a bundle line amount by component percentages.
 * Amounts are rounded to `places` decimal digits (default: sen).
 * A 0% component always receives 0. The last component with weight > 0
 * receives the remainder so the parts sum to the line amount after that
 * same rounding, and no share is negative.
 */
export function allocateBundleAmounts(lineAmount: number, components: WeightPart[], places = 2): AllocatedPart[] {
  if (!components.length) return [];
  const weight = components.reduce((sum, row) => sum + row.weightPct, 0);
  const factor = 10 ** places;
  const target = Math.round(lineAmount * factor);
  if (!(weight > 0) || !Number.isFinite(lineAmount)) {
    return components.map((row) => ({ ...row, amount: 0, unitPrice: 0 }));
  }
  const units = components.map(() => 0);
  const positive = components.flatMap((row, index) => (row.weightPct > 0 ? [index] : []));
  let used = 0;
  for (let k = 0; k < positive.length; k += 1) {
    const index = positive[k];
    if (k === positive.length - 1) {
      units[index] = target - used;
    } else {
      const share = Math.round(lineAmount * (components[index].weightPct / weight) * factor);
      units[index] = share;
      used += share;
    }
  }
  const lastIndex = positive[positive.length - 1];
  // Negative parent amounts stay negative so invoice validation can reject them.
  if (target >= 0 && lastIndex != null && units[lastIndex] < 0) {
    let deficit = -units[lastIndex];
    units[lastIndex] = 0;
    for (let k = positive.length - 2; k >= 0 && deficit > 0; k -= 1) {
      const index = positive[k];
      const take = Math.min(Math.max(units[index], 0), deficit);
      units[index] -= take;
      deficit -= take;
    }
  }
  return components.map((row, index) => {
    const amount = units[index] / factor;
    return {
      sku: row.sku,
      qty: row.qty,
      weightPct: row.weightPct,
      amount,
      unitPrice: row.qty ? amount / row.qty : 0,
    };
  });
}

export function parentFromBundleKey(bundleKey: string, componentSku: string): string | null {
  const key = bundleKey.trim();
  const sku = componentSku.trim();
  const suffix = `-${sku}`;
  if (!sku || !key.endsWith(suffix) || key.length <= suffix.length) return null;
  return key.slice(0, -suffix.length);
}

/** Longest known SKU that is a hyphen-suffix of the legacy bundle key. */
export function splitLegacyBundleKey(bundleKey: string, knownSkus: readonly string[]): { bundleSku: string; componentSku: string } | null {
  const key = bundleKey.trim();
  let best: string | null = null;
  for (const sku of knownSkus) {
    const component = sku.trim();
    if (!component || component.length >= key.length) continue;
    if (!key.endsWith(`-${component}`)) continue;
    if (!best || component.length > best.length) best = component;
  }
  if (!best) return null;
  return { bundleSku: key.slice(0, -(best.length + 1)), componentSku: best };
}

/**
 * Legacy bobot rows have no component qty. Group by a known SKU suffix when possible
 * and assign an equal split (qty unknown, so proportional-by-qty is the same).
 * A key that cannot be split becomes its own paket at 100%.
 */
export function bundlesFromLegacyWeights(
  rows: { bundleKey: string }[],
  knownSkus: readonly string[],
): { bundleSku: string; components: WeightPart[] }[] {
  const groups = new Map<string, Map<string, number>>();
  for (const row of rows) {
    const key = row.bundleKey.trim();
    if (!key) continue;
    const split = splitLegacyBundleKey(key, knownSkus);
    const bundleSku = split?.bundleSku ?? key;
    const sku = split?.componentSku ?? key;
    const components = groups.get(bundleSku) ?? new Map<string, number>();
    if (!components.has(sku)) components.set(sku, 1);
    groups.set(bundleSku, components);
  }
  return [...groups.entries()].map(([bundleSku, components]) => {
    const parts = [...components.entries()].map(([sku, qty]) => ({ sku, qty }));
    const weights = splitWeights(parts, "equal");
    return {
      bundleSku,
      components: parts.map((part, index) => ({ ...part, weightPct: weights[index] ?? 0 })),
    };
  });
}

export type CatalogComponentInput = { sku?: string | null; qty?: number | null; price?: number | null };

export type AutoBundleDraft = {
  bundleSku: string;
  basis: BundleWeightBasis;
  components: WeightPart[];
};

export type PricedComponent = { sku: string; qty: number; price: number | null };

/**
 * Default bobot for a paket that has no rows yet.
 *
 * When every component has a positive catalog price, the split follows extended
 * price (price × qty). That tracks revenue better than quantity alone: a cheap
 * refill with a high qty would otherwise take most of the paket.
 * If any price is missing, zero, or not finite, every component gets an equal
 * share. Qty is still stored; it is not the weight basis in that case.
 * The last component absorbs rounding so the parts total 100.
 */
export function defaultComponentWeights(rows: readonly { qty: number; price?: number | null }[]): { weights: number[]; basis: BundleWeightBasis } {
  if (!rows.length) return { weights: [], basis: "equal" };
  const priced = rows.every((row) => typeof row.price === "number" && Number.isFinite(row.price) && row.price > 0 && row.qty > 0);
  if (!priced) return { weights: splitWeights(rows.map(() => ({ qty: 1 })), "equal"), basis: "equal" };
  return {
    weights: splitWeights(rows.map((row) => ({ qty: (row.price as number) * row.qty })), "qty"),
    basis: "price",
  };
}

/** Drop blank SKUs. Duplicate SKUs keep the first positive price and sum their qty. */
export function mergeCatalogComponents(rows: readonly CatalogComponentInput[]): PricedComponent[] {
  const map = new Map<string, PricedComponent>();
  for (const row of rows) {
    const sku = row.sku?.trim() ?? "";
    if (!sku) continue;
    const qty = typeof row.qty === "number" && Number.isFinite(row.qty) && row.qty > 0 ? row.qty : 1;
    const price = typeof row.price === "number" && Number.isFinite(row.price) && row.price > 0 ? row.price : null;
    const existing = map.get(sku);
    if (!existing) {
      map.set(sku, { sku, qty, price });
      continue;
    }
    existing.qty += qty;
    if (existing.price == null && price != null) existing.price = price;
  }
  return [...map.values()];
}

/** Null when the paket has no usable component. Does not look at rows that already exist. */
export function autoBundleDraft(bundleSku: string, rows: readonly CatalogComponentInput[]): AutoBundleDraft | null {
  const sku = bundleSku.trim();
  if (!sku) return null;
  const merged = mergeCatalogComponents(rows);
  if (!merged.length) return null;
  const { weights, basis } = defaultComponentWeights(merged);
  return {
    bundleSku: sku,
    basis,
    components: merged.map((row, index) => ({ sku: row.sku, qty: row.qty, weightPct: weights[index] ?? 0 })),
  };
}

/**
 * Paket that already have any bundle_components row are left out, including
 * auto rows waiting for review. The first draft wins when the same SKU repeats.
 */
export function prepareAutoBundles(drafts: readonly AutoBundleDraft[], existing: ReadonlySet<string> = new Set()): AutoBundleDraft[] {
  const seen = new Set(existing);
  const ready: AutoBundleDraft[] = [];
  for (const draft of drafts) {
    const sku = draft.bundleSku.trim();
    if (!sku || seen.has(sku) || !draft.components.length) continue;
    if (weightTotalError(draft.components)) continue;
    seen.add(sku);
    ready.push({ ...draft, bundleSku: sku });
  }
  return ready;
}

export function groupBundles(rows: BundleComponent[]): BundleDefinition[] {
  const map = new Map<string, BundleComponent[]>();
  for (const row of rows) {
    const list = map.get(row.bundleSku) ?? [];
    list.push(row);
    map.set(row.bundleSku, list);
  }
  return [...map.entries()]
    .map(([bundleSku, components]) => {
      const ordered = components.slice().sort((a, b) => a.position - b.position || a.sku.localeCompare(b.sku, "id"));
      const pending = ordered.some((row) => row.confirmedAt === null);
      const confirmed = ordered.map((row) => row.confirmedAt).filter((value): value is string => Boolean(value));
      const updated = ordered.map((row) => row.updatedAt).filter(Boolean).sort();
      const bases = ordered.map((row) => row.weightBasis).filter((value): value is BundleWeightBasis => value === "price" || value === "equal");
      const weightBasis = bases.length === ordered.length && bases.every((value) => value === bases[0]) ? bases[0] : null;
      return {
        bundleSku,
        confirmedAt: pending ? null : confirmed.sort().at(-1) ?? null,
        updatedAt: updated.at(-1) ?? null,
        needsReview: ordered.some((row) => row.needsReview),
        weightBasis,
        components: ordered.map((row) => ({ sku: row.sku, qty: row.qty, weightPct: row.weightPct })),
      };
    })
    .sort((a, b) => a.bundleSku.localeCompare(b.bundleSku, "id"));
}

export function componentWeightMap(rows: BundleComponent[]): Map<string, WeightPart[]> | null {
  if (!rows.length) return null;
  const grouped = groupBundles(rows);
  return new Map(grouped.map((bundle) => [bundle.bundleSku, bundle.components.map((row) => ({ ...row }))]));
}
