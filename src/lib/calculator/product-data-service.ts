import { feeStatusFor } from "@/lib/calculator/category-fees";
import { readCategoryFees } from "@/lib/calculator/category-fee-service";
import type { CalculatorProductData } from "@/lib/calculator/product-prefill";
import { AppError } from "@/lib/errors";
import { loadPriceListState } from "@/lib/pricelist/service";

/** One product for the Calculator: HPP, SRP, category fees, price list settings. Read only. */
export async function calculatorProductData(sku: string): Promise<CalculatorProductData> {
  const clean = sku.trim();
  if (!clean) throw new AppError("Pilih produk.");
  const [state, categoryFees] = await Promise.all([
    loadPriceListState(),
    readCategoryFees().catch(() => ({ rows: new Map(), missing: true })),
  ]);
  const product = state.products.find((row) => row.sku === clean);
  if (!product) throw new AppError("SKU " + clean + " tidak ada di Master Produk (aktif).");
  const resolved = feeStatusFor(product.categoryId, categoryFees.rows);
  return {
    sku: product.sku,
    name: product.name,
    categoryId: product.categoryId,
    categoryName: product.categoryName,
    hpp: product.hpp,
    srp: product.srp,
    fees: resolved.set?.fees ?? [],
    feeMissingChannels: resolved.set?.missing ?? [],
    feeStatus: resolved.status,
    settings: state.settings,
    srpMissing: state.tablesMissing,
    categoryFeesMissing: categoryFees.missing,
  };
}
