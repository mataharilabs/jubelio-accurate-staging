import type { FeeStatus } from "@/lib/calculator/category-fees";
import {
  defaultCalculatorInput,
  simulateChannel,
  type ChannelFeeInput,
} from "@/lib/domain/profit-calculator";

/**
 * Price List: one SRP per product, a discount per channel, and the profit margin per channel.
 *
 * Marketplace price = SRP (no discount, no rounding). Every other channel price is
 * SRP × (1 − discount%), rounded with a visible setting (step and direction).
 * Margin uses the Calculator formula (simulateChannel) with the channel price, the HPP inkl. PPN
 * of the product master, the platform fee of that channel for the product's category
 * (category_channel_fees, AJ-32/AJ-33; no default fees any more),
 * one unit per order, and no marketing, voucher, affiliate, or packing. Exclude PPN is the same
 * rule as Dashboard and Kategori: price and HPP ÷ 1,11, fees untouched.
 */

export const PRICE_LIST_CHANNELS = [
  { id: "marketplace", label: "Marketplace", short: "Marketplace" },
  { id: "website", label: "Website", short: "Website" },
  { id: "pos", label: "POS", short: "POS" },
  { id: "internal", label: "Internal", short: "Internal" },
  { id: "tier1", label: "Offline Tier 1", short: "Tier 1" },
  { id: "tier2", label: "Offline Tier 2", short: "Tier 2" },
  { id: "distributor", label: "Offline Distributor", short: "Distributor" },
] as const;

export type PriceListChannelId = (typeof PRICE_LIST_CHANNELS)[number]["id"];

export const PRICE_LIST_CHANNEL_IDS: PriceListChannelId[] = PRICE_LIST_CHANNELS.map((channel) => channel.id);

export function isPriceListChannel(value: unknown): value is PriceListChannelId {
  return typeof value === "string" && (PRICE_LIST_CHANNEL_IDS as string[]).includes(value);
}

export function channelLabel(id: PriceListChannelId): string {
  return PRICE_LIST_CHANNELS.find((channel) => channel.id === id)?.label ?? id;
}

/**
 * Discount off SRP per channel (AJ-32 defaults). Marketplace is SRP itself, so it is always 0.
 * A saved row in price_list_settings always wins over these.
 */
export const DEFAULT_CHANNEL_DISCOUNTS: Record<PriceListChannelId, number> = {
  marketplace: 0,
  website: 5,
  pos: 10,
  internal: 12,
  tier1: 20,
  tier2: 25,
  distributor: 30,
};

/** Price list channel whose price a fee channel sells at: marketplaces at SRP, POS and Website at their own price. */
export function priceChannelForFee(channel: string): PriceListChannelId | null {
  const text = channel.trim().toLowerCase();
  if (!text) return null;
  if (/\bpos\b/.test(text)) return "pos";
  if (text.includes("website") || text.includes("webstore")) return "website";
  if (/shopee|tiktok|tokopedia|lazada|blibli|bli bli/.test(text)) return "marketplace";
  return null;
}

export type RoundingMode = "nearest" | "up" | "down";
export const ROUNDING_MODES: { id: RoundingMode; label: string }[] = [
  { id: "nearest", label: "Terdekat" },
  { id: "up", label: "Ke atas" },
  { id: "down", label: "Ke bawah" },
];
export const ROUNDING_STEPS = [1, 100, 500, 1000] as const;
export const DEFAULT_ROUNDING_STEP = 100;
export const DEFAULT_PRICE_LIST_TARGET_MARGIN = 10;

/** The marketplaces whose fees are in the shared fee table. */
export const MARKETPLACE_FEE_CHANNELS = ["Shopee", "TikTok Shop", "Tokopedia", "Lazada", "Blibli"] as const;
export type MarketplaceFeeChoice = "highest" | "average" | (typeof MARKETPLACE_FEE_CHANNELS)[number];
export const MARKETPLACE_FEE_CHOICES: { id: MarketplaceFeeChoice; label: string }[] = [
  { id: "highest", label: "Tertinggi (paling hati-hati)" },
  { id: "average", label: "Rata-rata marketplace yang biayanya sudah diisi" },
  ...MARKETPLACE_FEE_CHANNELS.map((channel) => ({ id: channel, label: channel })),
];

export type PriceListSettings = {
  discounts: Record<PriceListChannelId, number>;
  roundingStep: number;
  roundingMode: RoundingMode;
  marketplaceFee: MarketplaceFeeChoice;
};

export function defaultPriceListSettings(): PriceListSettings {
  return {
    discounts: { ...DEFAULT_CHANNEL_DISCOUNTS },
    roundingStep: DEFAULT_ROUNDING_STEP,
    roundingMode: "nearest",
    marketplaceFee: "highest",
  };
}

function finite(value: unknown): number | null {
  if (value == null || value === "") return null;
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function clampDiscount(value: unknown, fallback = 0): number {
  const parsed = finite(value);
  if (parsed == null) return fallback;
  return Math.min(100, Math.max(0, Math.round(parsed * 100) / 100));
}

/** Accepts the stored or posted shape. Anything missing or invalid falls back to the default. */
export function normalizePriceListSettings(raw: unknown): PriceListSettings {
  const base = defaultPriceListSettings();
  if (!raw || typeof raw !== "object") return base;
  const row = raw as Record<string, unknown>;
  const stored = row.discounts && typeof row.discounts === "object" ? row.discounts as Record<string, unknown> : {};
  const discounts = { ...base.discounts };
  for (const id of PRICE_LIST_CHANNEL_IDS) {
    discounts[id] = id === "marketplace" ? 0 : clampDiscount(stored[id], base.discounts[id]);
  }
  const step = finite(row.roundingStep);
  const mode = row.roundingMode === "up" || row.roundingMode === "down" || row.roundingMode === "nearest" ? row.roundingMode : base.roundingMode;
  const fee = MARKETPLACE_FEE_CHOICES.find((choice) => choice.id === row.marketplaceFee)?.id ?? base.marketplaceFee;
  return {
    discounts,
    roundingStep: step != null && step >= 1 && step <= 100_000 ? Math.round(step) : base.roundingStep,
    roundingMode: mode,
    marketplaceFee: fee,
  };
}

export function roundPrice(value: number, step: number, mode: RoundingMode): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  const size = Number.isFinite(step) && step >= 1 ? step : 1;
  // 1e-9 keeps 0.1 + 0.2 style float noise from flipping a clean multiple.
  const units = value / size;
  const rounded = mode === "up" ? Math.ceil(units - 1e-9) : mode === "down" ? Math.floor(units + 1e-9) : Math.round(units + 1e-9);
  return rounded * size;
}

/** Marketplace is SRP. Other channels: SRP × (1 − discount%), rounded. */
export function channelPrice(srp: number, channel: PriceListChannelId, settings: PriceListSettings): number {
  if (!Number.isFinite(srp) || srp <= 0) return 0;
  if (channel === "marketplace") return srp;
  const discount = clampDiscount(settings.discounts[channel], 0);
  return roundPrice(srp * (1 - discount / 100), settings.roundingStep, settings.roundingMode);
}

export type PriceListFees = readonly ChannelFeeInput[];

function zeroFee(channel: string): ChannelFeeInput {
  return { channel, adminPct: 0, paymentPct: 0, servicePct: 0, fixedPerOrder: 0 };
}

function hasFee(row: ChannelFeeInput): boolean {
  return row.adminPct > 0 || row.paymentPct > 0 || row.servicePct > 0 || row.fixedPerOrder > 0;
}

function findFee(fees: PriceListFees, name: string): ChannelFeeInput | undefined {
  return fees.find((row) => row.channel.toLowerCase() === name.toLowerCase());
}

function sharedFee(fees: PriceListFees, name: string): ChannelFeeInput {
  return findFee(fees, name) ?? zeroFee(name);
}

/**
 * Fee rows to try for a channel. The margin is the lowest one, so "highest" is the most careful.
 *   Marketplace: the chosen marketplace, the average of the configured ones, or all configured ones.
 *   POS, Website: the shared fee of that channel.
 *   Internal, Offline Tier 1/2, Offline Distributor: no fee (there is no platform for them).
 *
 * strict (AJ-39, the fees of a product's category): a channel with no fee row has NO candidates (empty list =
 * "Biaya platform belum diisi", no margin) instead of a zero fee, and a row with explicit zeros counts as filled.
 * The marketplace uses the marketplaces that have a row; it is empty only when none of them has one (or the
 * chosen marketplace has none). Not strict (list-wide fees of the old shared table) keeps the zero fallback.
 */
export function channelFeeCandidates(channel: PriceListChannelId, settings: PriceListSettings, fees: PriceListFees, options: { strict?: boolean } = {}): ChannelFeeInput[] {
  const strict = options.strict === true;
  const label = channelLabel(channel);
  if (channel === "pos" || channel === "website") {
    const name = channel === "pos" ? "POS" : "Website";
    const found = findFee(fees, name);
    if (strict) return found ? [{ ...found, channel: label }] : [];
    return [{ ...sharedFee(fees, name), channel: label }];
  }
  if (channel !== "marketplace") return [zeroFee(label)];
  const none = (): ChannelFeeInput[] => (strict ? [] : [zeroFee(label)]);
  const configured = strict
    ? MARKETPLACE_FEE_CHANNELS.flatMap((name) => { const found = findFee(fees, name); return found ? [found] : []; })
    : MARKETPLACE_FEE_CHANNELS.map((name) => sharedFee(fees, name)).filter(hasFee);
  const choice = settings.marketplaceFee;
  if (choice === "highest") return configured.length ? configured.map((row) => ({ ...row, channel: label })) : none();
  if (choice === "average") {
    if (!configured.length) return none();
    const mean = (pick: (row: ChannelFeeInput) => number) => configured.reduce((total, row) => total + pick(row), 0) / configured.length;
    return [{
      channel: label,
      adminPct: mean((row) => row.adminPct),
      paymentPct: mean((row) => row.paymentPct),
      servicePct: mean((row) => row.servicePct),
      fixedPerOrder: mean((row) => row.fixedPerOrder),
    }];
  }
  if (strict) {
    const chosen = findFee(fees, choice);
    return chosen ? [{ ...chosen, channel: label }] : [];
  }
  return [{ ...sharedFee(fees, choice), channel: label }];
}

export type PriceListProduct = {
  sku: string;
  name: string;
  brandId: string | null;
  brandName: string | null;
  categoryId: string | null;
  categoryName: string | null;
  /** HPP inkl. PPN from the product master. Null when the product has no HPP. */
  hpp: number | null;
  /** Saved SRP. Null when none. */
  srp: number | null;
  /**
   * Platform fees for this product: the saved rows of its category (only channels that have one, AJ-39).
   * Missing means the list-wide fees given to the row function.
   */
  fees?: ChannelFeeInput[];
  /**
   * "noCategory" (Tentukan kategori dulu) means the margin cannot be estimated: prices still show, margin is empty.
   * Missing or "ok" means margin is calculated per channel; a channel without a fee row has no margin
   * (PriceListCell.feeMissing) while the others do.
   */
  feeStatus?: FeeStatus;
};

export type PriceListCell = {
  channel: PriceListChannelId;
  price: number;
  discountPct: number;
  /** True when the channel has no fee row in the product's category ("Biaya platform belum diisi"): no margin, no zero fallback. */
  feeMissing: boolean;
  /** Laba per unit. Null when the product has no HPP or no fee. */
  profit: number | null;
  marginPct: number | null;
  feasible: boolean | null;
};

export type PriceListRow = PriceListProduct & {
  /** One cell per channel, empty when there is no SRP. */
  cells: PriceListCell[];
};

export type PriceListOptions = { excludePpn: boolean; targetMarginPct: number };

function cellFor(product: PriceListProduct, srp: number, channel: PriceListChannelId, settings: PriceListSettings, fees: PriceListFees, options: PriceListOptions): PriceListCell {
  const price = channelPrice(srp, channel, settings);
  const discountPct = channel === "marketplace" ? 0 : clampDiscount(settings.discounts[channel], 0);
  const hasHpp = product.hpp != null && product.hpp > 0;
  const hasFees = product.feeStatus == null || product.feeStatus === "ok";
  if (!hasHpp || !hasFees) return { channel, price, discountPct, feeMissing: false, profit: null, marginPct: null, feasible: null };
  const candidates = channelFeeCandidates(channel, settings, product.fees ?? fees, { strict: product.fees != null });
  if (!candidates.length) return { channel, price, discountPct, feeMissing: true, profit: null, marginPct: null, feasible: null };
  let worst: { profit: number; marginPct: number | null; feasible: boolean } | null = null;
  for (const fee of candidates) {
    const row = simulateChannel({
      ...defaultCalculatorInput(),
      hpp: product.hpp ?? 0,
      sellingPrice: price,
      quantity: 1,
      targetMarginPct: options.targetMarginPct,
      channels: [fee],
      excludePpn: options.excludePpn,
    }, fee);
    if (worst == null || row.profitPerUnit < worst.profit) worst = { profit: row.profitPerUnit, marginPct: row.marginPct, feasible: row.feasible };
  }
  return { channel, price, discountPct, feeMissing: false, profit: worst?.profit ?? null, marginPct: worst?.marginPct ?? null, feasible: worst?.feasible ?? null };
}

export function priceListRow(product: PriceListProduct, settings: PriceListSettings, fees: PriceListFees, options: PriceListOptions): PriceListRow {
  const srp = product.srp;
  if (srp == null || !(srp > 0)) return { ...product, cells: [] };
  return { ...product, cells: PRICE_LIST_CHANNEL_IDS.map((channel) => cellFor(product, srp, channel, settings, fees, options)) };
}

export function priceListRows(products: readonly PriceListProduct[], settings: PriceListSettings, fees: PriceListFees, options: PriceListOptions): PriceListRow[] {
  return [...products]
    .sort((a, b) => (a.brandName ?? "").localeCompare(b.brandName ?? "", "id") || a.sku.localeCompare(b.sku))
    .map((product) => priceListRow(product, settings, fees, options));
}

export type PriceListFilter = { brandId: string; categoryId: string; q: string; missingSrpOnly?: boolean };

export const NO_BRAND = "none";

function matchesGroup(rowId: string | null, wanted: string): boolean {
  if (!wanted) return true;
  if (wanted === NO_BRAND) return !rowId;
  return rowId === wanted;
}

export function filterPriceListProducts<T extends PriceListProduct>(rows: readonly T[], filter: PriceListFilter): T[] {
  const term = filter.q.trim().toLowerCase();
  return rows.filter((row) => {
    if (!matchesGroup(row.brandId, filter.brandId)) return false;
    if (!matchesGroup(row.categoryId, filter.categoryId)) return false;
    if (filter.missingSrpOnly && row.srp != null && row.srp > 0) return false;
    if (!term) return true;
    return row.sku.toLowerCase().includes(term) || row.name.toLowerCase().includes(term) || (row.brandName ?? "").toLowerCase().includes(term);
  });
}

/** Price of one SRP draft typed in the table. Empty is "no SRP"; anything else must be a number ≥ 0. */
export function parseSrpInput(value: string): { ok: true; srp: number | null } | { ok: false } {
  const text = value.trim();
  if (!text) return { ok: true, srp: null };
  const parsed = Number(text);
  if (!Number.isFinite(parsed) || parsed < 0) return { ok: false };
  return { ok: true, srp: parsed === 0 ? null : Math.round(parsed * 100) / 100 };
}
