import { splitLegacyBundleKey } from "@/lib/domain/bundle-weight";

/**
 * Catalog paket that may receive automatic bobot.
 * A SKU counts when it is already a web order line, or it is the parent of a
 * bundle_key on those lines. Web lines were imported with the location filter.
 */
export function catalogSkusOnWebOrders(input: {
  catalogSkus: readonly string[];
  orderSkus: readonly string[];
  bundleKeys: readonly string[];
  componentSkus: readonly string[];
}): Set<string> {
  const catalog = new Set(input.catalogSkus.map((sku) => sku.trim()).filter(Boolean));
  const allowed = new Set<string>();
  for (const sku of input.orderSkus) {
    const clean = sku.trim();
    if (catalog.has(clean)) allowed.add(clean);
  }
  const known = [...new Set([...input.orderSkus, ...input.componentSkus].map((sku) => sku.trim()).filter(Boolean))];
  for (const key of input.bundleKeys) {
    const split = splitLegacyBundleKey(key, known);
    if (split && catalog.has(split.bundleSku)) allowed.add(split.bundleSku);
  }
  return allowed;
}
