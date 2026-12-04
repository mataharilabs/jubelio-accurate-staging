import { parentFromBundleKey } from "@/lib/domain/bundle-weight";

export type WebOrderLineRef = { sku?: string | null; bundleKey?: string | null };

/** Current order versions only. A missing flag still counts; only an explicit false is historical. */
export function webOrderLinesFromVersions(
  versions: readonly { isCurrent?: boolean; lines?: readonly WebOrderLineRef[] | null }[],
): WebOrderLineRef[] {
  const lines: WebOrderLineRef[] = [];
  for (const version of versions) {
    if (version.isCurrent === false) continue;
    for (const line of version.lines ?? []) lines.push(line);
  }
  return lines;
}

/**
 * Catalog paket that may receive automatic bobot.
 * A SKU counts when it is already a web order line, or it is the parent left
 * after removing that same line's component SKU from its bundle_key.
 * Web lines were imported with the location filter.
 */
export function catalogSkusOnWebOrders(input: {
  catalogSkus: readonly string[];
  lines: readonly WebOrderLineRef[];
}): Set<string> {
  const catalog = new Set(input.catalogSkus.map((sku) => sku.trim()).filter(Boolean));
  const allowed = new Set<string>();
  for (const line of input.lines) {
    const sku = (line.sku ?? "").trim();
    if (sku && catalog.has(sku)) allowed.add(sku);
    const key = (line.bundleKey ?? "").trim();
    if (!sku || !key) continue;
    const parent = parentFromBundleKey(key, sku);
    if (parent && catalog.has(parent)) allowed.add(parent);
  }
  return allowed;
}
