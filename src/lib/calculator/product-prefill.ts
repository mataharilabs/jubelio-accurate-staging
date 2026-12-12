import type { FeeStatus } from "@/lib/calculator/category-fees";
import type { ChannelFeeRow } from "@/lib/calculator/channel-fees";
import { channelKey, type CalculatorInput, type ChannelFeeInput } from "@/lib/domain/profit-calculator";
import {
  channelLabel,
  channelPrice,
  PRICE_LIST_CHANNELS,
  priceChannelForFee,
  type PriceListChannelId,
  type PriceListSettings,
} from "@/lib/pricelist/pricing";

/**
 * Calculator "Data produk" (AJ-32): HPP from the product master, harga jual from the price list
 * (SRP for marketplaces, SRP minus the channel discount for Website, POS, Internal and Offline),
 * and the platform fees of the product's category (AJ-33: no default fees; without a category there is no fee data). Marketing, discount, voucher, affiliate,
 * packing and quantity stay as the admin typed them: those are the campaign assumptions.
 */

export type CalculatorProductData = {
  sku: string;
  name: string;
  categoryId: string | null;
  categoryName: string | null;
  /** HPP inkl. PPN. Null without HPP. */
  hpp: number | null;
  /** Saved SRP. Null without one. */
  srp: number | null;
  /** Saved fees of the category: only the channels that have a row (AJ-39). Empty without a category. Never zero-filled. */
  fees: ChannelFeeRow[];
  /** Fee channels of the category without a row ("Belum diisi"). They get no row in the Calculator and no margin. */
  feeMissingChannels: string[];
  /** "noCategory": Tentukan kategori dulu. "ok": margin is calculated for every channel in `fees`. */
  feeStatus: FeeStatus;
  settings: PriceListSettings;
  srpMissing: boolean;
  categoryFeesMissing: boolean;
};

/** Channels without a platform: priced from SRP, no fee. */
export const OFFLINE_PRICE_CHANNELS: PriceListChannelId[] = ["internal", "tier1", "tier2", "distributor"];

/** Price list channel for a Calculator row name: marketplaces, POS, Website, or an Offline/Internal label. */
export function priceChannelForName(name: string): PriceListChannelId | null {
  const byFee = priceChannelForFee(name);
  if (byFee) return byFee;
  const text = name.trim().toLowerCase();
  const found = PRICE_LIST_CHANNELS.find((channel) => channel.label.toLowerCase() === text);
  return found ? found.id : null;
}

/**
 * Channel prices from the main harga jual (treated as SRP). Marketplaces follow the main price
 * (no own price). Website, POS, Internal and Offline get SRP minus their discount, rounded.
 * Rows that are not price list channels keep what they had.
 */
export function applyPriceListPrices(channels: readonly ChannelFeeInput[], srp: number, settings: PriceListSettings): ChannelFeeInput[] {
  return channels.map((row) => {
    const id = priceChannelForName(row.channel);
    if (!id) return { ...row };
    const rest: ChannelFeeInput = { ...row };
    delete rest.sellingPrice;
    if (id === "marketplace" || !(srp > 0)) return rest;
    return { ...rest, sellingPrice: channelPrice(srp, id, settings) };
  });
}

/** The category's channels that have a saved fee row, then Internal and the Offline channels with no fee. A channel without a row is left out (no 0 fee). */
export function productChannels(fees: readonly ChannelFeeRow[]): ChannelFeeInput[] {
  const rows: ChannelFeeInput[] = fees.map((fee) => ({
    channel: fee.channel,
    adminPct: fee.adminPct,
    paymentPct: fee.paymentPct,
    servicePct: fee.servicePct,
    fixedPerOrder: fee.fixedPerOrder,
  }));
  const have = new Set(rows.map((row) => channelKey(row.channel)));
  for (const id of OFFLINE_PRICE_CHANNELS) {
    const label = channelLabel(id);
    if (have.has(channelKey(label))) continue;
    rows.push({ channel: label, adminPct: 0, paymentPct: 0, servicePct: 0, fixedPerOrder: 0 });
  }
  return rows;
}

export type ProductPrefill = {
  input: CalculatorInput;
  /** "srp" when the saved SRP is used, "history" when a history price stands in for it, null when no price. */
  basis: "srp" | "history" | null;
  notes: string[];
};

/**
 * Fill a Calculator input from product data. historyPrice stands in for SRP when the product has none.
 * Only HPP, harga jual, the channel list and their prices and fees change.
 */
export function productPrefill(current: CalculatorInput, data: CalculatorProductData, historyPrice: number | null = null): ProductPrefill {
  const notes: string[] = [];
  const srp = data.srp != null && data.srp > 0 ? data.srp : null;
  const fallback = historyPrice != null && historyPrice > 0 ? historyPrice : null;
  const base = srp ?? fallback;
  const basis = srp ? "srp" : fallback ? "history" : null;
  if (!data.categoryId) notes.push("Tentukan kategori dulu di Master Produk. Biaya platform belum ada, jadi margin belum bisa dihitung.");
  else if (data.feeMissingChannels.length) notes.push("Biaya platform belum diisi untuk: " + data.feeMissingChannels.join(", ") + " (kategori " + (data.categoryName ?? "") + "). Channel itu tidak dihitung marginnya dan tidak ditampilkan; channel lain tetap dihitung. Isi lewat Ubah di menu Kategori.");
  if (basis === "history") notes.push("SRP belum diisi di Price List. Harga jual tertinggi 3 bulan terakhir dipakai sebagai SRP.");
  if (basis == null) notes.push("SRP belum diisi dan tidak ada penjualan 3 bulan terakhir. Isi harga jual manual.");
  if (data.hpp == null) notes.push("Produk ini belum punya HPP di master. Isi HPP manual.");
  const channels = productChannels(data.fees);
  return {
    input: {
      ...current,
      hpp: data.hpp ?? current.hpp,
      sellingPrice: base ?? current.sellingPrice,
      channels: base ? applyPriceListPrices(channels, base, data.settings) : channels,
      source: "product",
    },
    basis,
    notes,
  };
}
