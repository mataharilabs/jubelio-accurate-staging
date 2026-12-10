/**
 * Master Produk Excel import (AJ-32): set categories and brands safely.
 * An empty or unknown Kategori or Merek keeps what the product already has (unknown names are reported);
 * "-" clears it on purpose. An empty Nama keeps the current name. New SKUs start without a category.
 */

export type ImportCatalog = { id: string; name: string; active?: boolean };
export type ImportExisting = { sku: string; name: string; categoryId: string | null; brandId: string | null; active: boolean };

export type ProductImportItem = {
  sku: string;
  name: string;
  /** undefined keeps the current value. */
  categoryId: string | null | undefined;
  brandId: string | null | undefined;
  active: boolean;
  /** DPP from the HPP column, when filled. */
  hpp: number | null;
};

export type ProductImportPlan = {
  items: ProductImportItem[];
  skipped: number;
  unknownCategories: string[];
  unknownBrands: string[];
};

const CLEAR = new Set(["-", "(tanpa kategori)", "(tanpa merek)", "tanpa kategori", "tanpa merek"]);

function cellText(row: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    const value = row[key];
    if (value != null && String(value).trim() !== "") return String(value).trim();
  }
  return "";
}

function pick(name: string, list: readonly ImportCatalog[], isNew: boolean, unknown: Set<string>): string | null | undefined {
  if (!name) return isNew ? null : undefined;
  if (CLEAR.has(name.toLowerCase())) return null;
  const found = list.find((item) => item.active !== false && item.name.trim().toLowerCase() === name.toLowerCase())
    ?? list.find((item) => item.name.trim().toLowerCase() === name.toLowerCase());
  if (found) return found.id;
  unknown.add(name);
  return isNew ? null : undefined;
}

export function planProductImport(
  rows: readonly Record<string, unknown>[],
  context: { categories: readonly ImportCatalog[]; brands: readonly ImportCatalog[]; existing: readonly ImportExisting[]; skipExisting: boolean },
): ProductImportPlan {
  const bySku = new Map(context.existing.map((row) => [row.sku, row]));
  const unknownCategories = new Set<string>();
  const unknownBrands = new Set<string>();
  const items = new Map<string, ProductImportItem>();
  let skipped = 0;
  for (const row of rows) {
    const sku = cellText(row, "SKU", "sku", "Sku");
    if (!sku) continue;
    const current = bySku.get(sku);
    if (current && context.skipExisting) {
      skipped += 1;
      continue;
    }
    const isNew = !current;
    const hppText = cellText(row, "HPP", "hpp");
    const hpp = hppText === "" ? null : Number(hppText);
    items.set(sku, {
      sku,
      name: cellText(row, "Nama", "nama") || current?.name || sku,
      categoryId: pick(cellText(row, "Kategori", "kategori"), context.categories, isNew, unknownCategories),
      brandId: pick(cellText(row, "Merek", "merek", "Brand", "brand"), context.brands, isNew, unknownBrands),
      active: current?.active ?? true,
      hpp: hpp != null && Number.isFinite(hpp) && hpp >= 0 ? hpp : null,
    });
  }
  return { items: [...items.values()], skipped, unknownCategories: [...unknownCategories], unknownBrands: [...unknownBrands] };
}
