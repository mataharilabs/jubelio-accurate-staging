import { findCategoryFee, type CategoryFeeRow } from "@/lib/calculator/category-fees";
import { HPP_PPN_FACTOR } from "@/lib/domain/phase3";
import {
  DEFAULT_TARGET_MARGIN_PCT,
  simulateChannel,
  type AmountInput,
  type CalculatorInput,
  type ChannelFeeInput,
  type ChannelSimulation,
} from "@/lib/domain/profit-calculator";

/**
 * Price List and Calculator (AJ-34): one model. A Price List entry is a product that is already sold
 * (Single = one product from the master, Bundle = several products with qty), a Calculator entry is a
 * product idea (no komponen, no SKU, HPP typed by hand). Both price every active sales channel from
 * the SRP minus the channel's discount, and estimate profit with the Calculator engine, using the
 * platform fee of the entry's category for channels that have a platform fee.
 */

export type PriceListType = "price_list" | "calculator";
export type ComponentType = "single" | "bundle";
export type QtyMode = "manual" | "moq";

export const PRICE_LIST_TYPES: readonly PriceListType[] = ["price_list", "calculator"];

export type SalesChannel = {
  id: string;
  name: string;
  note: string;
  sortOrder: number;
  hasPlatformFee: boolean;
  active: boolean;
  updatedAt?: string | null;
};

export type PriceListComponent = { sku: string; qty: number; name?: string; hpp?: number | null };
export type PriceListChannelRow = {
  channelId: string;
  sold: boolean;
  discountPct: number;
  moq: number;
  /** ACOS for this channel. Missing on older rows: use the entry-level ACOS. */
  acos?: AmountInput;
  /** Units for this channel. Missing on older rows: use the entry-level quantity. */
  quantity?: number;
  /** Apply the shared co-funded voucher. Missing on older rows: !ignoreVoucher. */
  useVoucher?: boolean;
};

export type PriceListVoucher = {
  discountPct: number;
  maxDiscount: number | null;
  minSpend: number | null;
  platformPct: number;
  sellerPct: number;
};

export type PriceListInput = {
  id?: string | null;
  type: PriceListType;
  name: string;
  componentType: ComponentType | null;
  sku: string;
  categoryId: string | null;
  /** HPP per unit as typed. hppIncludesPpn says whether it includes PPN. */
  hpp: number | null;
  hppIncludesPpn: boolean;
  srp: number | null;
  targetMarginPct: number;
  note: string;
  storeDiscount: AmountInput;
  acos: AmountInput;
  affiliatePct: number;
  packingPerOrder: number;
  voucher: PriceListVoucher;
  ignoreVoucher: boolean;
  qtyMode: QtyMode;
  quantity: number;
  excludePpn: boolean;
  components: PriceListComponent[];
  channels: PriceListChannelRow[];
};

export type PriceListEntry = PriceListInput & {
  id: string;
  categoryName: string | null;
  active: boolean;
  createdBy: string;
  createdAt: string | null;
  updatedAt: string | null;
  updatedBy: string;
};

/** A list row (search results). */
export type PriceListSummary = {
  id: string;
  type: PriceListType;
  name: string;
  note: string;
  sku: string;
  componentType: ComponentType | null;
  categoryId: string | null;
  categoryName: string | null;
  active: boolean;
  updatedAt: string | null;
  updatedBy: string;
  createdBy: string;
};

export function typeLabel(type: PriceListType): string {
  return type === "calculator" ? "Calculator" : "Price List";
}

/** Every active channel ticked Dijual, Disc 0%, MoQ 1. ACOS, Qty, and voucher fall back to the entry. */
export function defaultChannelRows(channels: readonly SalesChannel[]): PriceListChannelRow[] {
  return channels.filter((channel) => channel.active).map((channel) => ({ channelId: channel.id, sold: true, discountPct: 0, moq: 1 }));
}

/** Fill missing per-channel ACOS, qty, and voucher toggle from the older entry-level fields. */
export function resolveChannelRow(
  row: PriceListChannelRow,
  fallback: Pick<PriceListInput, "acos" | "quantity" | "ignoreVoucher">,
): PriceListChannelRow & { acos: AmountInput; quantity: number; useVoucher: boolean } {
  return {
    ...row,
    acos: row.acos ?? fallback.acos,
    quantity: row.quantity != null && row.quantity >= 1 ? Math.round(row.quantity) : Math.max(1, Math.round(fallback.quantity || 1)),
    useVoucher: row.useVoucher ?? fallback.ignoreVoucher !== true,
  };
}

export function blankPriceList(type: PriceListType, channels: readonly SalesChannel[]): PriceListInput {
  return {
    id: null,
    type,
    name: "",
    componentType: type === "price_list" ? "single" : null,
    sku: "",
    categoryId: null,
    hpp: null,
    hppIncludesPpn: true,
    srp: null,
    targetMarginPct: DEFAULT_TARGET_MARGIN_PCT,
    note: "",
    storeDiscount: { mode: "percent", value: 0 },
    acos: { mode: "percent", value: 0 },
    affiliatePct: 0,
    packingPerOrder: 0,
    voucher: { discountPct: 0, maxDiscount: null, minSpend: null, platformPct: 0, sellerPct: 100 },
    ignoreVoucher: false,
    qtyMode: "manual",
    quantity: 1,
    excludePpn: false,
    components: [],
    channels: defaultChannelRows(channels),
  };
}

/** Channel rows for the form: one per active channel in channel order. Saved values win, new channels get the default. */
export function channelRowsFor(
  channels: readonly SalesChannel[],
  saved: readonly PriceListChannelRow[],
  fallback?: Pick<PriceListInput, "acos" | "quantity" | "ignoreVoucher">,
): PriceListChannelRow[] {
  const byId = new Map(saved.map((row) => [row.channelId, row]));
  return channels.filter((channel) => channel.active).map((channel) => {
    const row = byId.get(channel.id) ?? { channelId: channel.id, sold: true, discountPct: 0, moq: 1 };
    return fallback ? resolveChannelRow(row, fallback) : row;
  });
}

/** Nilai jual = SRP − disc, rounded to the rupiah. */
export function channelSellingPrice(srp: number | null, discountPct: number): number {
  if (srp == null || !(srp > 0)) return 0;
  const pct = Math.min(100, Math.max(0, discountPct || 0));
  return Math.round(srp * (1 - pct / 100));
}

/** HPP from the components: sum of HPP × qty. Null when a component has no HPP or there is none. */
export function componentHpp(components: readonly PriceListComponent[]): number | null {
  if (!components.length) return null;
  let total = 0;
  for (const component of components) {
    if (component.hpp == null || !(component.hpp > 0)) return null;
    total += component.hpp * component.qty;
  }
  return Math.round(total * 100) / 100;
}

/** HPP inkl. PPN for the engine (it divides by 1,11 itself when Exclude PPN is on). */
export function hppInclusiveOf(hpp: number | null, includesPpn: boolean): number | null {
  if (hpp == null || !(hpp >= 0)) return null;
  return includesPpn ? hpp : Math.round(hpp * HPP_PPN_FACTOR * 100) / 100;
}

export type ChannelResultStatus = "ok" | "belowMoq" | "noCategory" | "noFee" | "noPrice" | "noHpp";

export type ChannelResult = {
  channel: SalesChannel;
  row: PriceListChannelRow;
  price: number;
  quantity: number;
  status: ChannelResultStatus;
  simulation: ChannelSimulation | null;
  /** Margin under the target margin (only when calculated). */
  belowTarget: boolean;
};

export const STATUS_LABEL: Record<ChannelResultStatus, string> = {
  ok: "",
  belowMoq: "Tidak berlaku (di bawah MoQ)",
  noCategory: "Tentukan kategori dulu",
  noFee: "Biaya platform belum diisi",
  noPrice: "SRP belum diisi",
  noHpp: "HPP belum diisi",
};

/**
 * Profit per channel. Only channels ticked Dijual (and still active) are returned, in channel order.
 * categoryFees: the fee rows of the entry's category, or null when the entry has no category.
 */
export function simulatePriceList(
  entry: Pick<PriceListInput, "hpp" | "hppIncludesPpn" | "srp" | "targetMarginPct" | "storeDiscount" | "acos" | "affiliatePct" | "packingPerOrder" | "voucher" | "ignoreVoucher" | "qtyMode" | "quantity" | "excludePpn" | "channels" | "categoryId">,
  channels: readonly SalesChannel[],
  categoryFees: readonly CategoryFeeRow[] | null,
): ChannelResult[] {
  const rows = channelRowsFor(channels, entry.channels, entry);
  const hpp = hppInclusiveOf(entry.hpp, entry.hppIncludesPpn);
  const out: ChannelResult[] = [];
  for (const raw of rows) {
    const row = resolveChannelRow(raw, entry);
    if (!row.sold) continue;
    const channel = channels.find((item) => item.id === row.channelId);
    if (!channel) continue;
    const price = channelSellingPrice(entry.srp, row.discountPct);
    const moq = Math.max(1, Math.round(row.moq || 1));
    const quantity = entry.qtyMode === "moq" ? moq : Math.max(1, Math.round(row.quantity || 1));
    const base = { channel, row, price, quantity, simulation: null, belowTarget: false };
    if (entry.qtyMode === "manual" && quantity < moq) {
      out.push({ ...base, status: "belowMoq" });
      continue;
    }
    let fee: ChannelFeeInput = { channel: channel.name, adminPct: 0, paymentPct: 0, servicePct: 0, fixedPerOrder: 0 };
    if (channel.hasPlatformFee) {
      if (!entry.categoryId || categoryFees == null) {
        out.push({ ...base, status: "noCategory" });
        continue;
      }
      const found = findCategoryFee(categoryFees, channel);
      if (!found) {
        // AJ-39: this channel has no fee row in the category. No margin for it, no zero fallback; other channels are unaffected.
        out.push({ ...base, status: "noFee" });
        continue;
      }
      fee = { channel: channel.name, adminPct: found.adminPct, paymentPct: found.paymentPct, servicePct: found.servicePct, fixedPerOrder: found.fixedPerOrder };
    }
    if (!(price > 0)) {
      out.push({ ...base, status: "noPrice" });
      continue;
    }
    if (hpp == null) {
      out.push({ ...base, status: "noHpp" });
      continue;
    }
    const input: CalculatorInput = {
      hpp,
      sellingPrice: price,
      marketing: row.acos,
      discount: entry.storeDiscount,
      voucher: {
        discount: { mode: "percent", value: entry.voucher.discountPct },
        maxDiscount: entry.voucher.maxDiscount,
        minSpend: entry.voucher.minSpend,
        platformPct: entry.voucher.platformPct,
        sellerPct: entry.voucher.sellerPct,
      },
      affiliatePct: entry.affiliatePct,
      packingPerOrder: entry.packingPerOrder,
      channels: [{ ...fee, marketing: row.acos, quantity, useVoucher: row.useVoucher }],
      quantity,
      targetMarginPct: entry.targetMarginPct,
      ...(row.useVoucher ? {} : { ignoreVoucher: true }),
      ...(entry.excludePpn ? { excludePpn: true } : {}),
    };
    const simulation = simulateChannel(input, fee);
    out.push({ ...base, status: "ok", simulation, belowTarget: simulation.marginPct == null || simulation.marginPct < entry.targetMarginPct });
  }
  return out;
}

// ---------- input parsing (API) ----------

function num(value: unknown): number | null {
  if (value == null) return null;
  if (typeof value === "string" && !value.trim()) return null;
  const parsed = typeof value === "number" ? value : Number(String(value).trim().replace(",", "."));
  return Number.isFinite(parsed) ? parsed : null;
}

function text(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().replace(/\s+/g, " ").slice(0, max) : "";
}

function amount(raw: unknown, label: string): AmountInput {
  const entry = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  const mode = entry.mode === "nominal" ? "nominal" : "percent";
  const value = num(entry.value) ?? 0;
  if (value < 0) throw new PriceListInputError(label + " tidak boleh negatif.");
  if (mode === "percent" && value > 100) throw new PriceListInputError(label + " maksimal 100%.");
  return { mode, value };
}

export class PriceListInputError extends Error {}

function nonneg(raw: unknown, label: string, options: { max?: number; nullable?: boolean } = {}): number | null {
  const value = num(raw);
  if (value == null) {
    if (options.nullable) return null;
    return 0;
  }
  if (value < 0) throw new PriceListInputError(label + " tidak boleh negatif.");
  if (options.max != null && value > options.max) throw new PriceListInputError(label + " maksimal " + options.max + ".");
  return value;
}

/** Validate a save from the form. Throws PriceListInputError with an Indonesian message. */
export function parsePriceListInput(raw: unknown, type: PriceListType): PriceListInput {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new PriceListInputError("Data tidak valid.");
  const body = raw as Record<string, unknown>;
  const name = text(body.name, 160);
  if (!name) throw new PriceListInputError("Nama wajib diisi.");
  const componentType: ComponentType | null = type === "calculator" ? null : body.componentType === "bundle" ? "bundle" : "single";
  const components: PriceListComponent[] = [];
  if (type === "price_list") {
    const list = Array.isArray(body.components) ? body.components : [];
    const seen = new Set<string>();
    for (const item of list) {
      const entry = item && typeof item === "object" ? item as Record<string, unknown> : {};
      const sku = text(entry.sku, 80);
      if (!sku) continue;
      if (seen.has(sku.toLowerCase())) throw new PriceListInputError("Produk " + sku + " dipilih dua kali.");
      seen.add(sku.toLowerCase());
      const qty = componentType === "single" ? 1 : num(entry.qty);
      if (qty == null || !(qty > 0)) throw new PriceListInputError("Qty " + sku + " harus lebih dari 0.");
      components.push({ sku, qty });
    }
    if (componentType === "single" && components.length !== 1) throw new PriceListInputError("Pilih satu produk untuk komponen Single.");
    if (componentType === "bundle" && components.length < 1) throw new PriceListInputError("Pilih minimal satu produk untuk komponen Bundle.");
  }
  let sku = "";
  if (type === "price_list") {
    sku = componentType === "single" ? components[0]?.sku ?? "" : text(body.sku, 80);
    if (!sku) throw new PriceListInputError("SKU bundle wajib diisi.");
  }
  const categoryId = text(body.categoryId, 64) || null;
  const voucherRaw = body.voucher && typeof body.voucher === "object" ? body.voucher as Record<string, unknown> : {};
  const channelsRaw = Array.isArray(body.channels) ? body.channels : [];
  const channels: PriceListChannelRow[] = [];
  const seenChannels = new Set<string>();
  for (const item of channelsRaw) {
    const entry = item && typeof item === "object" ? item as Record<string, unknown> : {};
    const channelId = text(entry.channelId, 64);
    if (!channelId || seenChannels.has(channelId)) continue;
    seenChannels.add(channelId);
    const discountPct = nonneg(entry.discountPct, "Disc dari SRP", { max: 100 }) ?? 0;
    const moqRaw = num(entry.moq);
    const moq = moqRaw == null ? 1 : Math.round(moqRaw);
    if (moq < 1) throw new PriceListInputError("MoQ minimal 1.");
    const quantityRaw = num(entry.quantity);
    const quantity = quantityRaw == null ? undefined : Math.round(quantityRaw);
    if (quantity != null && quantity < 1) throw new PriceListInputError("Qty channel minimal 1.");
    const acos = entry.acos == null ? undefined : amount(entry.acos, "ACOS");
    channels.push({
      channelId,
      sold: entry.sold !== false,
      discountPct,
      moq,
      ...(acos ? { acos } : {}),
      ...(quantity != null ? { quantity } : {}),
      ...(entry.useVoucher === true ? { useVoucher: true } : entry.useVoucher === false ? { useVoucher: false } : {}),
    });
  }
  const quantityRaw = num(body.quantity);
  const quantity = quantityRaw == null ? 1 : Math.round(quantityRaw);
  if (quantity < 1) throw new PriceListInputError("Jumlah qty minimal 1.");
  const target = num(body.targetMarginPct);
  return {
    id: text(body.id, 64) || null,
    type,
    name,
    componentType,
    sku,
    categoryId,
    hpp: nonneg(body.hpp, "HPP", { nullable: true }),
    hppIncludesPpn: body.hppIncludesPpn !== false,
    srp: nonneg(body.srp, "SRP", { nullable: true }),
    targetMarginPct: target == null ? DEFAULT_TARGET_MARGIN_PCT : target,
    note: typeof body.note === "string" ? body.note.trim().slice(0, 1000) : "",
    storeDiscount: amount(body.storeDiscount, "Disc toko"),
    acos: amount(body.acos, "ACOS"),
    affiliatePct: nonneg(body.affiliatePct, "Affiliate", { max: 100 }) ?? 0,
    packingPerOrder: nonneg(body.packingPerOrder, "Biaya packing") ?? 0,
    voucher: {
      discountPct: nonneg(voucherRaw.discountPct, "Diskon pembeli", { max: 100 }) ?? 0,
      maxDiscount: nonneg(voucherRaw.maxDiscount, "Maksimal diskon", { nullable: true }),
      minSpend: nonneg(voucherRaw.minSpend, "Minimal belanja", { nullable: true }),
      platformPct: nonneg(voucherRaw.platformPct, "Ditanggung platform", { max: 100 }) ?? 0,
      sellerPct: nonneg(voucherRaw.sellerPct, "Ditanggung penjual", { max: 100 }) ?? 0,
    },
    ignoreVoucher: body.ignoreVoucher === true || (channels.length > 0 && channels.every((row) => row.useVoucher === false)),
    qtyMode: body.qtyMode === "moq" ? "moq" : "manual",
    quantity,
    excludePpn: body.excludePpn === true,
    components,
    channels,
  };
}

// ---------- list filter ----------

export type PriceListFilter = { q: string; categoryId: string; status: "active" | "deleted" | "all" };

export function filterPriceLists<T extends Pick<PriceListSummary, "name" | "note" | "sku" | "categoryId" | "active">>(rows: readonly T[], filter: PriceListFilter): T[] {
  const needle = filter.q.trim().toLowerCase();
  return rows.filter((row) => {
    if (filter.status === "active" && !row.active) return false;
    if (filter.status === "deleted" && row.active) return false;
    if (filter.categoryId === "none" ? row.categoryId != null : filter.categoryId && row.categoryId !== filter.categoryId) return false;
    if (!needle) return true;
    return (row.name + " " + row.note + " " + row.sku).toLowerCase().includes(needle);
  });
}
