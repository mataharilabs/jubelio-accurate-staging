import {
  CALCULATOR_CHANNELS,
  defaultCalculatorInput,
  simulateChannel,
  type CalculatorInput,
  type ChannelFeeInput,
  type ChannelSimulation,
} from "@/lib/domain/profit-calculator";

/**
 * Kategori: profit margin per channel for a product that already has a category.
 * Only data the app already holds is used:
 *   HPP         = HPP inkl. PPN from the product master (DPP × 1,11, the same figure the Dashboard uses).
 *   Harga jual  = harga jual per unit from order history, see category_margin_prices().
 * There is no marketing, discount, voucher, affiliate, or packing here: they are all 0,
 * one unit per order. The formula is the Calculator's (simulateChannel), so the two screens agree.
 */

export type CategoryMarginProduct = {
  sku: string;
  name: string;
  categoryId: string;
  categoryName: string;
  /** HPP inkl. PPN. Null when the product has no HPP yet. */
  hpp: number | null;
  /** Harga jual per unit. Null when there was no sale in the price window. */
  price: number | null;
  /** First day of the month the price comes from. */
  priceMonth: string | null;
};

export type CategoryMarginStatus = "ok" | "noHpp" | "noPrice" | "noBoth";

export type CategoryMarginCell = {
  channel: string;
  profit: number;
  marginPct: number | null;
  feasible: boolean;
};

export type CategoryMarginRow = CategoryMarginProduct & {
  status: CategoryMarginStatus;
  /** One cell per channel, empty unless status is "ok". */
  cells: CategoryMarginCell[];
};

export type CategoryMarginOptions = { excludePpn: boolean; targetMarginPct: number };

export function categoryMarginInput(product: Pick<CategoryMarginProduct, "hpp" | "price">, fees: readonly ChannelFeeInput[], options: CategoryMarginOptions): CalculatorInput {
  const base = defaultCalculatorInput();
  return {
    ...base,
    hpp: product.hpp ?? 0,
    sellingPrice: product.price ?? 0,
    quantity: 1,
    targetMarginPct: options.targetMarginPct,
    channels: fees.map((fee) => ({ ...fee })),
    excludePpn: options.excludePpn,
  };
}

export function categoryMarginStatus(product: Pick<CategoryMarginProduct, "hpp" | "price">): CategoryMarginStatus {
  const noHpp = product.hpp == null || !(product.hpp > 0);
  const noPrice = product.price == null || !(product.price > 0);
  if (noHpp && noPrice) return "noBoth";
  if (noHpp) return "noHpp";
  if (noPrice) return "noPrice";
  return "ok";
}

export function categoryMarginRow(product: CategoryMarginProduct, fees: readonly ChannelFeeInput[], options: CategoryMarginOptions): CategoryMarginRow {
  const status = categoryMarginStatus(product);
  if (status !== "ok") return { ...product, status, cells: [] };
  const input = categoryMarginInput(product, fees, options);
  const cells = fees
    .filter((fee) => fee.channel.trim())
    .map((fee) => {
      const row: ChannelSimulation = simulateChannel(input, fee);
      return { channel: fee.channel, profit: row.profitPerUnit, marginPct: row.marginPct, feasible: row.feasible };
    });
  return { ...product, status, cells };
}

export function categoryMarginRows(products: readonly CategoryMarginProduct[], fees: readonly ChannelFeeInput[], options: CategoryMarginOptions): CategoryMarginRow[] {
  return [...products]
    .sort((a, b) => a.categoryName.localeCompare(b.categoryName, "id") || a.sku.localeCompare(b.sku))
    .map((product) => categoryMarginRow(product, fees, options));
}

export type CategoryMarginFilter = { categoryId: string; q: string };

export function filterCategoryMarginRows(rows: readonly CategoryMarginRow[], filter: CategoryMarginFilter): CategoryMarginRow[] {
  const term = filter.q.trim().toLowerCase();
  return rows.filter((row) => {
    if (filter.categoryId && row.categoryId !== filter.categoryId) return false;
    if (!term) return true;
    return row.sku.toLowerCase().includes(term) || row.name.toLowerCase().includes(term);
  });
}

export type CategorySummary = {
  categoryId: string;
  categoryName: string;
  products: number;
  simulated: number;
  /** Simple average margin per channel over the products that can be simulated. Null without any. */
  averageMargin: Record<string, number | null>;
};

export function summarizeCategories(rows: readonly CategoryMarginRow[], channels: readonly string[] = CALCULATOR_CHANNELS): CategorySummary[] {
  const groups = new Map<string, CategorySummary & { sums: Record<string, { total: number; n: number }> }>();
  for (const row of rows) {
    let group = groups.get(row.categoryId);
    if (!group) {
      group = { categoryId: row.categoryId, categoryName: row.categoryName, products: 0, simulated: 0, averageMargin: {}, sums: {} };
      groups.set(row.categoryId, group);
    }
    group.products += 1;
    if (row.status !== "ok") continue;
    group.simulated += 1;
    for (const cell of row.cells) {
      if (cell.marginPct == null) continue;
      const sum = group.sums[cell.channel] ?? { total: 0, n: 0 };
      sum.total += cell.marginPct;
      sum.n += 1;
      group.sums[cell.channel] = sum;
    }
  }
  return [...groups.values()]
    .sort((a, b) => a.categoryName.localeCompare(b.categoryName, "id"))
    .map(({ sums, ...group }) => ({
      ...group,
      averageMargin: Object.fromEntries(channels.map((channel) => {
        const sum = sums[channel];
        return [channel, sum && sum.n > 0 ? Math.round((sum.total / sum.n) * 100) / 100 : null];
      })),
    }));
}

export function parseCategoryPrices(raw: unknown): Map<string, { price: number; month: string | null }> {
  const out = new Map<string, { price: number; month: string | null }>();
  if (!Array.isArray(raw)) return out;
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const sku = typeof row.sku === "string" ? row.sku : "";
    const price = typeof row.price === "number" ? row.price : Number(row.price);
    if (!sku || !Number.isFinite(price) || price <= 0) continue;
    out.set(sku, { price, month: typeof row.month === "string" && row.month ? row.month.slice(0, 10) : null });
  }
  return out;
}
