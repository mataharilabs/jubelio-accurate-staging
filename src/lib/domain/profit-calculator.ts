import { round2 } from "@/lib/fees/money";

/**
 * Campaign / new-product profit simulation.
 *
 * Harga bersih (revenue simulasi) = harga jual − diskon penjual − bagian voucher yang ditanggung penjual.
 * Subsidi platform tidak mengurangi harga bersih.
 * Biaya % (admin, pembayaran, layanan, afiliasi) dihitung dari harga bersih.
 * Biaya tetap adalah per pesanan. Jumlah unit 1 memakai biaya itu per unit; jumlah di atas 1 membaginya ke unit (satu pesanan).
 * Marketing persen dihitung dari harga jual. Laba produk di dashboard tidak memasukkan marketing.
 * Margin = laba per unit / harga bersih. Layak bila margin ≥ target (bawaan 10%).
 */

export const CALCULATOR_CHANNELS = ["Shopee", "TikTok Shop", "Tokopedia", "Lazada", "Blibli"] as const;

export const DEFAULT_TARGET_MARGIN_PCT = 10;

/** A fee month is usable when settlement rows cover at least this share of orders. */
export const FEE_COVERAGE_MIN = 0.5;

export const FEE_LOOKBACK_MONTHS = 6;

export type AmountMode = "percent" | "nominal";

export type AmountInput = { mode: AmountMode; value: number };

export type VoucherInput = {
  discount: AmountInput;
  /** Rupiah cap. Null means no cap. */
  maxDiscount: number | null;
  /** Minimum price after the seller discount. Null or 0 means no minimum. */
  minSpend: number | null;
  platformPct: number;
  sellerPct: number;
};

export type ChannelFeeInput = {
  channel: string;
  adminPct: number;
  paymentPct: number;
  servicePct: number;
  fixedPerOrder: number;
};

export type CalculatorInput = {
  hpp: number;
  sellingPrice: number;
  marketing: AmountInput;
  discount: AmountInput;
  voucher: VoucherInput;
  affiliatePct: number;
  channels: ChannelFeeInput[];
  quantity: number;
  targetMarginPct: number;
};

export type ChannelSimulation = {
  channel: string;
  sellingPrice: number;
  sellerDiscount: number;
  priceAfterDiscount: number;
  voucherDiscount: number;
  sellerVoucher: number;
  platformVoucher: number;
  buyerPays: number;
  netPrice: number;
  hpp: number;
  adminFee: number;
  paymentFee: number;
  serviceFee: number;
  fixedFee: number;
  platformFee: number;
  affiliateFee: number;
  marketing: number;
  profitPerUnit: number;
  marginPct: number | null;
  quantity: number;
  totalProfit: number;
  breakEvenPrice: number | null;
  targetMarginPct: number;
  feasible: boolean;
  verdict: "Layak" | "Tidak layak";
};

export type HistoryChannel = {
  channel: string;
  adminPct: number;
  paymentPct: number;
  servicePct: number;
  fixedPerOrder: number;
  orders: number;
  revenue: number;
  /** False when this month has sales but not enough settlement rows to prefill. */
  covered?: boolean;
  month?: string | null;
  /** Share of orders that have a settlement/fee row, 0–1. */
  coverage?: number | null;
  ordersWithFees?: number;
};

/** One channel-month of raw fee totals. The picker, not SQL, decides which month is used. */
export type FeeMonthStat = {
  channel: string;
  month: string;
  orders: number;
  ordersWithFees: number;
  revenue: number;
  adminRp: number;
  paymentRp: number;
  serviceRp: number;
  fixedRp: number;
  affiliateRp: number;
};

export type CalculatorHistory = {
  sku: string;
  name: string;
  hpp: number | null;
  dpp: number | null;
  hppPeriod: string | null;
  hppCarried: boolean;
  avgSellingPrice: number | null;
  avgDiscountPct: number | null;
  avgMarketingPct: number | null;
  affiliatePct: number | null;
  windowFrom: string | null;
  windowTo: string | null;
  windowFallback: boolean;
  qty: number;
  orders: number;
  channels: HistoryChannel[];
  warnings: string[];
  note: string;
};

type Econ = {
  hpp: number;
  fixed: number;
  feeRate: number;
  affiliateRate: number;
  marketingPerPrice: number;
  marketingFixed: number;
  discountMode: AmountMode;
  keep: number;
  discountNominal: number;
  voucherMode: AmountMode;
  voucherPct: number;
  voucherNominal: number;
  maxDiscount: number | null;
  minSpend: number;
  sellerFrac: number;
  platformFrac: number;
};

function money(value: number): number {
  const rounded = round2(value);
  return rounded === 0 ? 0 : rounded;
}

function nonneg(value: number): number {
  if (!Number.isFinite(value) || value < 0) return 0;
  return value;
}

function pctPoints(value: number): number {
  if (!Number.isFinite(value) || value < 0) return 0;
  return value > 100 ? 100 : value;
}

function amount(value: AmountInput | undefined, fallback: AmountMode = "percent"): AmountInput {
  const mode = value?.mode === "nominal" ? "nominal" : value?.mode === "percent" ? "percent" : fallback;
  return { mode, value: nonneg(value?.value ?? 0) };
}

export function defaultChannelFees(): ChannelFeeInput[] {
  return CALCULATOR_CHANNELS.map((channel) => ({
    channel,
    adminPct: 0,
    paymentPct: 0,
    servicePct: 0,
    fixedPerOrder: 0,
  }));
}

export function defaultCalculatorInput(): CalculatorInput {
  return {
    hpp: 0,
    sellingPrice: 0,
    marketing: { mode: "percent", value: 0 },
    discount: { mode: "percent", value: 0 },
    voucher: {
      discount: { mode: "percent", value: 0 },
      maxDiscount: null,
      minSpend: null,
      platformPct: 0,
      sellerPct: 100,
    },
    affiliatePct: 0,
    channels: defaultChannelFees(),
    quantity: 1,
    targetMarginPct: DEFAULT_TARGET_MARGIN_PCT,
  };
}

export function voucherShares(voucher: VoucherInput): { seller: number; platform: number } {
  let seller = nonneg(voucher.sellerPct);
  let platform = nonneg(voucher.platformPct);
  const sum = seller + platform;
  if (sum <= 0) return { seller: 0, platform: 0 };
  if (sum > 100) {
    seller = (seller / sum) * 100;
    platform = (platform / sum) * 100;
  }
  return { seller: seller / 100, platform: platform / 100 };
}

function econFor(input: CalculatorInput, channel: ChannelFeeInput): Econ {
  const discount = amount(input.discount);
  const marketing = amount(input.marketing);
  const voucher = input.voucher?.discount ? amount(input.voucher.discount) : { mode: "percent" as const, value: 0 };
  const shares = voucherShares(input.voucher ?? defaultCalculatorInput().voucher);
  const maxRaw = input.voucher?.maxDiscount;
  const minRaw = input.voucher?.minSpend;
  const affiliateRate = nonneg(input.affiliatePct) / 100;
  const feeRate = (nonneg(channel.adminPct) + nonneg(channel.paymentPct) + nonneg(channel.servicePct)) / 100 + affiliateRate;
  return {
    hpp: nonneg(input.hpp),
    fixed: fixedPerUnit(channel.fixedPerOrder, input.quantity),
    feeRate,
    affiliateRate,
    marketingPerPrice: marketing.mode === "percent" ? nonneg(marketing.value) / 100 : 0,
    marketingFixed: marketing.mode === "nominal" ? nonneg(marketing.value) : 0,
    discountMode: discount.mode,
    keep: discount.mode === "percent" ? 1 - pctPoints(discount.value) / 100 : 1,
    discountNominal: discount.mode === "nominal" ? nonneg(discount.value) : 0,
    voucherMode: voucher.mode,
    voucherPct: voucher.mode === "percent" ? pctPoints(voucher.value) / 100 : 0,
    voucherNominal: voucher.mode === "nominal" ? nonneg(voucher.value) : 0,
    maxDiscount: maxRaw == null || !Number.isFinite(maxRaw) ? null : Math.max(0, maxRaw),
    minSpend: minRaw == null || !Number.isFinite(minRaw) || minRaw <= 0 ? 0 : minRaw,
    sellerFrac: shares.seller,
    platformFrac: shares.platform,
  };
}

function afterDiscount(e: Econ, price: number): number {
  const selling = nonneg(price);
  if (selling <= 0) return 0;
  if (e.discountMode === "nominal") return Math.max(0, selling - e.discountNominal);
  return selling * e.keep;
}

function marketingAmount(e: Econ, price: number): number {
  return nonneg(price) * e.marketingPerPrice + e.marketingFixed;
}

/** Fixed platform fee is once per order. More than one unit shares that one charge. */
export function fixedPerUnit(fixedPerOrder: number, quantity: number): number {
  const fixed = nonneg(fixedPerOrder);
  const qty = nonneg(quantity);
  if (qty > 1) return fixed / qty;
  return fixed;
}

export function feeCoverageRatio(orders: number, ordersWithFees: number): number {
  if (!(orders > 0) || !(ordersWithFees > 0)) return 0;
  return Math.min(1, ordersWithFees / orders);
}

export function feeMonthCovered(orders: number, ordersWithFees: number): boolean {
  return orders > 0 && ordersWithFees > 0 && feeCoverageRatio(orders, ordersWithFees) >= FEE_COVERAGE_MIN;
}

/** Percent of harga jual. Null when there is no price base, so the form is not overwritten with zero. */
export function marketingPercentOfSellingPrice(spend: number | null, priceBase: number | null): number | null {
  if (spend == null || priceBase == null) return null;
  if (!Number.isFinite(spend) || !Number.isFinite(priceBase) || priceBase <= 0) return null;
  return Math.round((Math.max(0, spend) / priceBase) * 100 * 10000) / 10000;
}

function roundedQuote(e: Econ, price: number) {
  const selling = money(nonneg(price));
  const sellerDiscount = e.discountMode === "nominal"
    ? money(Math.min(e.discountNominal, selling))
    : money(Math.min(selling, selling * (1 - e.keep)));
  const priceAfterDiscount = money(Math.max(0, selling - sellerDiscount));
  let voucher = 0;
  if (!(e.minSpend > 0 && priceAfterDiscount + 1e-9 < e.minSpend)) {
    const raw = e.voucherMode === "nominal" ? e.voucherNominal : priceAfterDiscount * e.voucherPct;
    voucher = raw;
    if (e.maxDiscount != null) voucher = Math.min(voucher, e.maxDiscount);
    voucher = money(Math.min(Math.max(0, voucher), priceAfterDiscount));
  }
  const sellerVoucher = money(voucher * e.sellerFrac);
  const platformVoucher = money(voucher * e.platformFrac);
  const buyerPays = money(Math.max(0, priceAfterDiscount - voucher));
  const netPrice = money(Math.max(0, priceAfterDiscount - sellerVoucher));
  return { selling, sellerDiscount, priceAfterDiscount, voucher, sellerVoucher, platformVoucher, buyerPays, netPrice };
}

function feeParts(e: Econ, channel: ChannelFeeInput, netPrice: number, price: number) {
  const adminFee = money(netPrice * nonneg(channel.adminPct) / 100);
  const paymentFee = money(netPrice * nonneg(channel.paymentPct) / 100);
  const serviceFee = money(netPrice * nonneg(channel.servicePct) / 100);
  const fixedFee = money(e.fixed);
  const affiliateFee = money(netPrice * e.affiliateRate);
  const marketing = money(marketingAmount(e, price));
  return { adminFee, paymentFee, serviceFee, fixedFee, affiliateFee, marketing };
}

function simulateAt(input: CalculatorInput, channel: ChannelFeeInput, price: number) {
  const e = econFor(input, channel);
  const quote = roundedQuote(e, price);
  const parts = feeParts(e, channel, quote.netPrice, quote.selling);
  const platformFee = money(parts.adminFee + parts.paymentFee + parts.serviceFee + parts.fixedFee);
  const profitPerUnit = money(quote.netPrice - e.hpp - platformFee - parts.affiliateFee - parts.marketing);
  return { e, quote, parts, platformFee, profitPerUnit };
}

function roundedProfit(input: CalculatorInput, channel: ChannelFeeInput, price: number): number {
  return simulateAt(input, channel, price).profitPerUnit;
}

function voucherFlatAfter(e: Econ): number | null {
  if (e.voucherMode === "nominal") {
    const cap = e.maxDiscount == null ? e.voucherNominal : Math.min(e.voucherNominal, e.maxDiscount);
    return cap > 0 ? cap : null;
  }
  if (e.voucherPct <= 0 || e.maxDiscount == null) return null;
  if (e.voucherPct >= 1) return e.maxDiscount > 0 ? e.maxDiscount : null;
  return e.maxDiscount / e.voucherPct;
}

function priceForAfter(e: Econ, after: number): number | null {
  if (e.discountMode === "nominal") return e.discountNominal + after;
  if (e.keep <= 0) return null;
  return after / e.keep;
}

type Region = {
  start: number;
  end: number | null;
  kind: "dead" | "off" | "variable" | "flat";
};

function regions(e: Econ): Region[] {
  if (e.discountMode === "percent" && e.keep <= 0) return [{ start: 0, end: null, kind: "dead" }];
  const minPrice = e.minSpend > 0 ? priceForAfter(e, e.minSpend) : null;
  const flatAfter = voucherFlatAfter(e);
  const flatPrice = flatAfter != null ? priceForAfter(e, flatAfter) : null;
  const nominalStart = e.discountMode === "nominal" ? e.discountNominal : 0;
  const cuts = [0, nominalStart, minPrice ?? 0, flatPrice ?? 0].filter((value) => Number.isFinite(value) && value > 0);
  const points = [0, ...new Set(cuts.map((value) => Math.round(value * 1e8) / 1e8))].sort((a, b) => a - b);
  const out: Region[] = [];
  for (let index = 0; index < points.length; index += 1) {
    const start = points[index];
    const end = index + 1 < points.length ? points[index + 1] : null;
    out.push({ start, end, kind: regionKind(e, start, end) });
  }
  return out;
}

function regionKind(e: Econ, start: number, end: number | null): Region["kind"] {
  const probe = end == null ? start + 1 : start + (end - start) / 2;
  const after = afterDiscount(e, Math.max(probe, 0));
  if (after <= 1e-9) return "dead";
  if (e.minSpend > 0 && after + 1e-9 < e.minSpend) return "off";
  const flatAfter = voucherFlatAfter(e);
  if (flatAfter != null && after + 1e-9 >= flatAfter) return "flat";
  return "variable";
}

function solveLinear(e: Econ, region: Region): number | null {
  const m = e.marketingPerPrice;
  const constant = e.hpp + e.fixed + e.marketingFixed;
  if (region.kind === "dead") {
    return constant === 0 && m === 0 ? 0 : null;
  }
  const vRate = region.kind === "off" ? 0 : region.kind === "flat" ? 0 : e.voucherMode === "nominal" ? 1 : e.voucherPct;
  const sellerOnVariable = region.kind === "variable" ? vRate * e.sellerFrac : 0;
  const flatSeller = region.kind === "flat" ? (voucherFlatAfter(e) ?? 0) * e.sellerFrac : 0;
  let numerator = constant + flatSeller * (1 - e.feeRate);
  let slope = 0;
  if (e.discountMode === "percent") {
    const netPerPrice = e.keep * (1 - sellerOnVariable);
    if (region.kind === "flat") {
      slope = e.keep * (1 - e.feeRate) - m;
      numerator = constant + flatSeller * (1 - e.feeRate);
    } else {
      slope = netPerPrice * (1 - e.feeRate) - m;
    }
  } else {
    const shift = e.discountNominal + flatSeller;
    if (region.kind === "flat") {
      slope = 1 - e.feeRate - m;
      numerator = constant + shift * (1 - e.feeRate);
    } else {
      const netFactor = 1 - sellerOnVariable;
      slope = netFactor * (1 - e.feeRate) - m;
      numerator = constant + e.discountNominal * netFactor * (1 - e.feeRate);
    }
  }
  if (slope <= 1e-12) return null;
  const root = numerator / slope;
  if (!Number.isFinite(root) || root < 0) return null;
  const lo = region.start;
  const hi = region.end;
  if (root + 1e-6 < lo) return null;
  if (hi != null && root - 1e-6 >= hi) return null;
  return root;
}

function realize(input: CalculatorInput, channel: ChannelFeeInput, price: number): number | null {
  let cents = Math.max(0, Math.ceil(price * 100 - 1e-6));
  for (let step = 0; step < 400 && roundedProfit(input, channel, cents / 100) < 0; step += 1) cents += 1;
  if (roundedProfit(input, channel, cents / 100) < 0) return null;
  for (let step = 0; step < 400 && cents > 0 && roundedProfit(input, channel, (cents - 1) / 100) >= 0; step += 1) cents -= 1;
  return cents / 100;
}

/** Lowest selling price whose rounded profit is at least zero. Null when the structure never breaks even. */
export function breakEvenPrice(input: CalculatorInput, channel: ChannelFeeInput): number | null {
  if (roundedProfit(input, channel, 0) >= 0) return 0;
  const e = econFor(input, channel);
  const found: number[] = [];
  for (const region of regions(e)) {
    const edge = region.start;
    if (edge > 0 && roundedProfit(input, channel, edge) >= 0) found.push(edge);
    const justAbove = region.kind === "dead" ? 0 : round2(region.start + 0.01);
    if (region.start === 0 && roundedProfit(input, channel, justAbove) >= 0) found.push(justAbove);
    const root = solveLinear(e, region);
    if (root != null) {
      const realized = realize(input, channel, root);
      if (realized != null) found.push(realized);
    }
  }
  const viable = found.filter((price) => price >= 0 && roundedProfit(input, channel, price) >= 0);
  if (!viable.length) return null;
  return money(Math.min(...viable));
}

export function simulateChannel(input: CalculatorInput, channel: ChannelFeeInput): ChannelSimulation {
  const price = nonneg(input.sellingPrice);
  const { e, quote, parts, platformFee, profitPerUnit } = simulateAt(input, channel, price);
  const quantity = nonneg(input.quantity);
  const marginPct = quote.netPrice > 0 ? money((profitPerUnit / quote.netPrice) * 100) : null;
  const target = Number.isFinite(input.targetMarginPct) ? input.targetMarginPct : DEFAULT_TARGET_MARGIN_PCT;
  const feasible = marginPct != null && marginPct >= target;
  return {
    channel: channel.channel,
    sellingPrice: quote.selling,
    sellerDiscount: quote.sellerDiscount,
    priceAfterDiscount: quote.priceAfterDiscount,
    voucherDiscount: quote.voucher,
    sellerVoucher: quote.sellerVoucher,
    platformVoucher: quote.platformVoucher,
    buyerPays: quote.buyerPays,
    netPrice: quote.netPrice,
    hpp: e.hpp,
    adminFee: parts.adminFee,
    paymentFee: parts.paymentFee,
    serviceFee: parts.serviceFee,
    fixedFee: parts.fixedFee,
    platformFee,
    affiliateFee: parts.affiliateFee,
    marketing: parts.marketing,
    profitPerUnit,
    marginPct,
    quantity,
    totalProfit: money(profitPerUnit * quantity),
    breakEvenPrice: breakEvenPrice(input, channel),
    targetMarginPct: target,
    feasible,
    verdict: feasible ? "Layak" : "Tidak layak",
  };
}

export function simulateCalculator(input: CalculatorInput): ChannelSimulation[] {
  return (input.channels ?? [])
    .filter((channel) => channel.channel.trim())
    .map((channel) => simulateChannel(input, channel));
}

const CHANNEL_RANK: Record<string, number> = {
  shopee: 1,
  tiktok: 2,
  tokopedia: 3,
  lazada: 4,
  blibli: 5,
};

function monthKey(value: string | null | undefined): string {
  return (value ?? "").slice(0, 7);
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

export function pickCoveredFeeMonths(input: {
  salesMonth: string | null;
  rows: FeeMonthStat[];
}): { channels: HistoryChannel[]; warnings: string[]; affiliatePct: number | null } {
  const grouped = new Map<string, FeeMonthStat[]>();
  for (const row of input.rows) {
    const key = channelKey(row.channel);
    if (!key || !row.month) continue;
    const list = grouped.get(key) ?? [];
    list.push(row);
    grouped.set(key, list);
  }
  const keys = [...grouped.keys()].sort((a, b) => (CHANNEL_RANK[a] ?? 9) - (CHANNEL_RANK[b] ?? 9) || a.localeCompare(b));
  const channels: HistoryChannel[] = [];
  const warnings: string[] = [];
  let affiliateRp = 0;
  let affiliateRevenue = 0;
  let anyCovered = false;
  const salesLabel = input.salesMonth ? formatHistoryMonth(input.salesMonth) : "";
  for (const key of keys) {
    const rows = grouped.get(key) ?? [];
    const sorted = [...rows].sort((a, b) => monthKey(b.month).localeCompare(monthKey(a.month)));
    const latest = sorted[0];
    const chosen = sorted.find((row) => feeMonthCovered(row.orders, row.ordersWithFees));
    const label = (chosen ?? latest)?.channel || key;
    if (!chosen || !latest) {
      warnings.push(`Fee ${label} tidak diisi: tidak ada settlement yang cukup dalam ${FEE_LOOKBACK_MONTHS} bulan terakhir.`);
      channels.push({
        channel: label,
        covered: false,
        month: null,
        coverage: latest ? feeCoverageRatio(latest.orders, latest.ordersWithFees) : 0,
        orders: latest?.orders ?? 0,
        ordersWithFees: latest?.ordersWithFees ?? 0,
        revenue: latest?.revenue ?? 0,
        adminPct: 0,
        paymentPct: 0,
        servicePct: 0,
        fixedPerOrder: 0,
      });
      continue;
    }
    anyCovered = true;
    const revenue = nonneg(chosen.revenue);
    channels.push({
      channel: label,
      covered: true,
      month: chosen.month,
      coverage: feeCoverageRatio(chosen.orders, chosen.ordersWithFees),
      orders: nonneg(chosen.orders),
      ordersWithFees: nonneg(chosen.ordersWithFees),
      revenue,
      adminPct: revenue > 0 ? round4(nonneg(chosen.adminRp) / revenue * 100) : 0,
      paymentPct: revenue > 0 ? round4(nonneg(chosen.paymentRp) / revenue * 100) : 0,
      servicePct: revenue > 0 ? round4(nonneg(chosen.serviceRp) / revenue * 100) : 0,
      fixedPerOrder: chosen.orders > 0 ? money(nonneg(chosen.fixedRp) / chosen.orders) : 0,
    });
    affiliateRp += nonneg(chosen.affiliateRp);
    affiliateRevenue += revenue;
    if (input.salesMonth && monthKey(chosen.month) !== monthKey(input.salesMonth)) {
      const coveredOrders = `${chosen.ordersWithFees}/${chosen.orders}`;
      const coveredPct = Math.round(feeCoverageRatio(chosen.orders, chosen.ordersWithFees) * 1000) / 10;
      warnings.push(`Fee ${label} diambil dari ${formatHistoryMonth(chosen.month)} (cakupan ${coveredPct}%, ${coveredOrders} pesanan) karena settlement ${salesLabel} belum diimpor.`);
    }
  }
  return {
    channels,
    warnings,
    affiliatePct: anyCovered && affiliateRevenue > 0 ? round4(affiliateRp / affiliateRevenue * 100) : null,
  };
}

export function channelKey(value: string): string {
  const text = value.trim().toLowerCase();
  if (!text) return "";
  if (text.includes("tokopedia")) return "tokopedia";
  if (text.includes("tiktok")) return "tiktok";
  if (text.includes("shopee")) return "shopee";
  if (text.includes("lazada")) return "lazada";
  if (text.includes("blibli") || text.includes("bli bli")) return "blibli";
  return text;
}

function finiteOrNull(value: unknown): number | null {
  if (value == null || value === "") return null;
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function finiteOr(value: unknown, fallback: number): number {
  const parsed = finiteOrNull(value);
  return parsed == null ? fallback : parsed;
}

function parseFeeMonth(item: unknown): FeeMonthStat | null {
  if (!item || typeof item !== "object") return null;
  const row = item as Record<string, unknown>;
  const channel = typeof row.channel === "string" ? row.channel.trim() : "";
  const month = typeof row.month === "string" ? row.month : "";
  if (!channel || !month) return null;
  return {
    channel,
    month,
    orders: nonneg(finiteOr(row.orders, 0)),
    ordersWithFees: nonneg(finiteOr(row.ordersWithFees, 0)),
    revenue: finiteOr(row.revenue, 0),
    adminRp: nonneg(finiteOr(row.adminRp, 0)),
    paymentRp: nonneg(finiteOr(row.paymentRp, 0)),
    serviceRp: nonneg(finiteOr(row.serviceRp, 0)),
    fixedRp: nonneg(finiteOr(row.fixedRp, 0)),
    affiliateRp: nonneg(finiteOr(row.affiliateRp, 0)),
  };
}

function parseHistoryChannel(item: unknown): HistoryChannel | null {
  if (!item || typeof item !== "object") return null;
  const channel = item as Record<string, unknown>;
  const name = typeof channel.channel === "string" ? channel.channel.trim() : "";
  if (!name) return null;
  return {
    channel: name,
    adminPct: nonneg(finiteOr(channel.adminPct, 0)),
    paymentPct: nonneg(finiteOr(channel.paymentPct, 0)),
    servicePct: nonneg(finiteOr(channel.servicePct, 0)),
    fixedPerOrder: nonneg(finiteOr(channel.fixedPerOrder, 0)),
    orders: nonneg(finiteOr(channel.orders, 0)),
    revenue: finiteOr(channel.revenue, 0),
    covered: channel.covered === false ? false : channel.covered === true ? true : undefined,
    month: typeof channel.month === "string" && channel.month ? channel.month : null,
    coverage: finiteOrNull(channel.coverage),
    ordersWithFees: finiteOrNull(channel.ordersWithFees) ?? undefined,
  };
}

export function parseCalculatorHistory(raw: unknown): CalculatorHistory {
  const row = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  const qty = nonneg(finiteOr(row.qty, 0));
  const orders = nonneg(finiteOr(row.orders, 0));
  const from = typeof row.windowFrom === "string" && row.windowFrom ? row.windowFrom : null;
  const to = typeof row.windowTo === "string" && row.windowTo ? row.windowTo : null;
  const fallback = row.windowFallback === true;
  const feeMonths = Array.isArray(row.feeMonths) ? row.feeMonths.flatMap((item) => {
    const parsed = parseFeeMonth(item);
    return parsed ? [parsed] : [];
  }) : [];
  const picked = feeMonths.length ? pickCoveredFeeMonths({ salesMonth: from, rows: feeMonths }) : null;
  const channels = picked?.channels ?? (Array.isArray(row.channels) ? row.channels.flatMap((item) => {
    const parsed = parseHistoryChannel(item);
    return parsed ? [parsed] : [];
  }) : []);
  const extraWarnings = Array.isArray(row.warnings) ? row.warnings.filter((item): item is string => typeof item === "string" && item.trim() !== "") : [];
  const priceBase = finiteOrNull(row.marketingPriceBase);
  const spend = finiteOrNull(row.marketingSpend);
  const fromPriceBase = marketingPercentOfSellingPrice(spend, priceBase);
  return {
    sku: typeof row.sku === "string" ? row.sku : "",
    name: typeof row.name === "string" ? row.name : "",
    hpp: finiteOrNull(row.hpp),
    dpp: finiteOrNull(row.dpp),
    hppPeriod: typeof row.hppPeriod === "string" && row.hppPeriod ? row.hppPeriod : null,
    hppCarried: row.hppCarried === true,
    avgSellingPrice: finiteOrNull(row.avgSellingPrice),
    avgDiscountPct: finiteOrNull(row.avgDiscountPct),
    avgMarketingPct: fromPriceBase ?? finiteOrNull(row.avgMarketingPct),
    affiliatePct: picked ? picked.affiliatePct : finiteOrNull(row.affiliatePct),
    windowFrom: from,
    windowTo: to,
    windowFallback: fallback,
    qty,
    orders,
    channels,
    warnings: [...(picked?.warnings ?? []), ...extraWarnings],
    note: historyNote({ from, to, fallback, orders, qty, hpp: finiteOrNull(row.hpp) }),
  };
}

export function historyNote(input: {
  from: string | null;
  to: string | null;
  fallback: boolean;
  orders: number;
  qty: number;
  hpp: number | null;
}): string {
  if (!input.from) {
    return input.hpp == null
      ? "Tidak ada penjualan atau HPP untuk SKU ini."
      : "Belum ada penjualan untuk SKU ini. HPP diisi dari master.";
  }
  const month = formatHistoryMonth(input.from);
  const span = `${month} · ${input.orders} pesanan · ${input.qty} unit`;
  if (input.fallback) return `Bulan lalu tidak ada penjualan. Angka memakai ${span}.`;
  return `Rata-rata penjualan ${span}.`;
}

export function formatHistoryMonth(day: string): string {
  const [year, month] = day.split("-").map(Number);
  if (!year || !month) return day;
  return new Intl.DateTimeFormat("id-ID", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(year, month - 1, 1)));
}

export function applyHistoryPrefill(
  input: CalculatorInput,
  history: CalculatorHistory,
  scope: "all" | "fees",
): CalculatorInput {
  const next: CalculatorInput = {
    ...input,
    marketing: { ...input.marketing },
    discount: { ...input.discount },
    voucher: { ...input.voucher, discount: { ...input.voucher.discount } },
    channels: input.channels.map((row) => ({ ...row })),
  };
  if (scope === "all") {
    if (history.hpp != null) next.hpp = history.hpp;
    if (history.avgSellingPrice != null) next.sellingPrice = history.avgSellingPrice;
    if (history.avgDiscountPct != null) next.discount = { mode: "percent", value: history.avgDiscountPct };
    if (history.avgMarketingPct != null) next.marketing = { mode: "percent", value: history.avgMarketingPct };
    if (history.affiliatePct != null) next.affiliatePct = history.affiliatePct;
  }
  if (!history.channels.length) return next;
  const indexByKey = new Map(next.channels.map((row, index) => [channelKey(row.channel), index]));
  for (const row of history.channels) {
    if (row.covered === false) continue;
    const key = channelKey(row.channel);
    if (!key) continue;
    const fee: ChannelFeeInput = {
      channel: row.channel,
      adminPct: row.adminPct,
      paymentPct: row.paymentPct,
      servicePct: row.servicePct,
      fixedPerOrder: row.fixedPerOrder,
    };
    const index = indexByKey.get(key);
    if (index == null) {
      next.channels.push(fee);
      indexByKey.set(key, next.channels.length - 1);
    } else {
      next.channels[index] = { ...next.channels[index], ...fee, channel: next.channels[index].channel || fee.channel };
    }
  }
  return next;
}

function readAmount(value: unknown, fallback: AmountInput): AmountInput {
  if (!value || typeof value !== "object") return fallback;
  const row = value as Record<string, unknown>;
  return amount({ mode: row.mode === "nominal" ? "nominal" : "percent", value: finiteOr(row.value, fallback.value) });
}

export function calculatorInputFromUnknown(value: unknown): CalculatorInput | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  const base = defaultCalculatorInput();
  const voucher = row.voucher && typeof row.voucher === "object" ? row.voucher as Record<string, unknown> : {};
  const channels = Array.isArray(row.channels) ? row.channels.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const channel = item as Record<string, unknown>;
    const name = typeof channel.channel === "string" ? channel.channel.trim() : "";
    if (!name) return [];
    return [{
      channel: name,
      adminPct: nonneg(finiteOr(channel.adminPct, 0)),
      paymentPct: nonneg(finiteOr(channel.paymentPct, 0)),
      servicePct: nonneg(finiteOr(channel.servicePct, 0)),
      fixedPerOrder: nonneg(finiteOr(channel.fixedPerOrder, 0)),
    }];
  }) : base.channels;
  return {
    hpp: nonneg(finiteOr(row.hpp, 0)),
    sellingPrice: nonneg(finiteOr(row.sellingPrice, 0)),
    marketing: readAmount(row.marketing, base.marketing),
    discount: readAmount(row.discount, base.discount),
    voucher: {
      discount: readAmount(voucher.discount, base.voucher.discount),
      maxDiscount: voucher.maxDiscount == null ? null : nonneg(finiteOr(voucher.maxDiscount, 0)),
      minSpend: voucher.minSpend == null ? null : nonneg(finiteOr(voucher.minSpend, 0)),
      platformPct: nonneg(finiteOr(voucher.platformPct, base.voucher.platformPct)),
      sellerPct: nonneg(finiteOr(voucher.sellerPct, base.voucher.sellerPct)),
    },
    affiliatePct: nonneg(finiteOr(row.affiliatePct, 0)),
    channels: channels.length ? channels : base.channels,
    quantity: nonneg(finiteOr(row.quantity, 1)),
    targetMarginPct: finiteOr(row.targetMarginPct, DEFAULT_TARGET_MARGIN_PCT),
  };
}
