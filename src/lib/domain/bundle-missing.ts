import type { BundleAffectedOrders, BundlePlaceholder } from "@/lib/db/types";
import { parentFromBundleKey } from "@/lib/domain/bundle-weight";

export type MissingBundleLine = {
  bundleKey: string | null;
  sku: string;
  missingWeight: boolean;
  versionId: string;
  day: string | null;
};

/** Paket pada baris current yang missing_weight dan belum punya bundle_components. */
export function summarizeMissingBundles(lines: readonly MissingBundleLine[], existing: ReadonlySet<string>): BundlePlaceholder[] {
  const groups = new Map<string, { skus: Set<string>; orders: Set<string>; first: string | null; last: string | null }>();
  for (const line of lines) {
    if (!line.missingWeight || !line.bundleKey) continue;
    const bundleSku = parentFromBundleKey(line.bundleKey, line.sku);
    if (!bundleSku || existing.has(bundleSku)) continue;
    const group = groups.get(bundleSku) ?? { skus: new Set<string>(), orders: new Set<string>(), first: null, last: null };
    const sku = line.sku.trim();
    if (sku) group.skus.add(sku);
    group.orders.add(line.versionId);
    const day = line.day?.slice(0, 10) || null;
    if (day) {
      if (!group.first || day < group.first) group.first = day;
      if (!group.last || day > group.last) group.last = day;
    }
    groups.set(bundleSku, group);
  }
  return [...groups.entries()]
    .map(([bundleSku, group]) => ({
      bundleSku,
      componentSkus: [...group.skus].sort((a, b) => a.localeCompare(b, "id")),
      orders: group.orders.size,
      firstDay: group.first,
      lastDay: group.last,
    }))
    .sort((a, b) => a.bundleSku.localeCompare(b.bundleSku, "id"));
}

export type AffectedBundleLine = {
  bundleKey: string | null;
  versionId: string;
  day: string | null;
};

/** Current lines whose bundle_key starts with `sku-` (bundle_key like sku || '-%'). */
export function affectedBundleOrders(lines: readonly AffectedBundleLine[], bundleSkus: readonly string[]): BundleAffectedOrders {
  const prefixes = [...new Set(bundleSkus.map((sku) => sku.trim()).filter(Boolean))].map((sku) => `${sku}-`);
  if (!prefixes.length) return { orders: 0, firstDay: null, lastDay: null };
  const orders = new Set<string>();
  let first: string | null = null;
  let last: string | null = null;
  for (const line of lines) {
    const key = line.bundleKey ?? "";
    if (!key || !prefixes.some((prefix) => key.startsWith(prefix))) continue;
    if (orders.has(line.versionId)) continue;
    orders.add(line.versionId);
    const day = line.day?.slice(0, 10) || null;
    if (!day) continue;
    if (!first || day < first) first = day;
    if (!last || day > last) last = day;
  }
  return { orders: orders.size, firstDay: first, lastDay: last };
}
