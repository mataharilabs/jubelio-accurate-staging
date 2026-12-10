import { feesForCategory } from "@/lib/calculator/category-fees";
import { readCategoryFees } from "@/lib/calculator/category-fee-service";
import { normalizeChannelFees } from "@/lib/calculator/channel-fees";
import { readSharedChannelFees } from "@/lib/calculator/channel-fee-service";
import type { CalculatorProductData } from "@/lib/calculator/product-prefill";
import { AppError } from "@/lib/errors";
import { loadPriceListState } from "@/lib/pricelist/service";

/** One product for the Calculator: HPP, SRP, category fees, price list settings. Read only. */
export async function calculatorProductData(sku: string): Promise<CalculatorProductData> {
  const clean = sku.trim();
  if (!clean) throw new AppError("Pilih produk.");
  const [state, defaults, overrides] = await Promise.all([
    loadPriceListState(),
    readSharedChannelFees().catch(() => ({ fees: normalizeChannelFees([]), missing: true })),
    readCategoryFees().catch(() => ({ overrides: new Map(), missing: true })),
  ]);
  const product = state.products.find((row) => row.sku === clean);
  if (!product) throw new AppError("SKU " + clean + " tidak ada di Master Produk (aktif).");
  const resolved = feesForCategory(product.categoryId, defaults.fees, overrides.overrides);
  return {
    sku: product.sku,
    name: product.name,
    categoryId: product.categoryId,
    categoryName: product.categoryName,
    hpp: product.hpp,
    srp: product.srp,
    fees: resolved.fees,
    feeSource: resolved.overridden ? "category" : "default",
    settings: state.settings,
    srpMissing: state.tablesMissing,
    categoryFeesMissing: overrides.missing,
  };
}
