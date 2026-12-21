import { HPP_PPN_FACTOR } from "@/lib/domain/phase3";
import { round2 } from "@/lib/fees/money";

/**
 * Campaign / new-product profit simulation. One order, one formula for the
 * summary and the full simulation.
 *
 * Diskon toko persen: persen dari subtotal harga jual × jumlah unit.
 * Diskon toko nominal (Rp): dipotong sekali per pesanan, bukan per unit.
 * Nilai pembelian = max(0, harga jual × unit − diskon toko).
 * Voucher co-funded berlaku hanya bila nilai pembelian ≥ min. belanja
 * (kosong atau 0 = tanpa minimum). Diskon voucher dihitung sekali per pesanan
 * dari nilai pembelian, lalu dipotong maks. diskon.
 * Yang dibayar pembeli = nilai pembelian − diskon voucher penuh (termasuk
 * porsi platform).
 *
 * Gross Revenue Seller = nilai pembelian − porsi voucher yang ditanggung
 * penjual. Porsi voucher platform tidak mengurangi dasar ini.
 * Biaya persen (admin, pembayaran, layanan, afiliasi, dan marketing/ACOS
 * persen) dihitung dari Gross Revenue Seller, seragam di semua channel.
 * Marketing nominal tetap rupiah per unit.
 * Biaya tetap platform dan biaya packing masing-masing sekali per pesanan.
 *
 * Profit penjual = Gross Revenue Seller − HPP × unit − biaya platform −
 * biaya packing − marketing − afiliasi (setelah PPN bila Exclude PPN aktif).
 * Subsidi platform tidak mengurangi profit. Revenue per unit = Gross Revenue
 * Seller / unit. Margin = profit / Gross Revenue Seller. Layak bila margin ≥ target.
 *
 * Abaikan voucher co-funded: voucher dianggap tidak ada (diskon pembeli, bagian
 * penjual, dan bagian platform semuanya 0). Bisa diatur per channel.
 *
 * Exclude PPN memakai aturan yang sama dengan Dashboard dan Master Pesanan
 * (AJ-24): Gross Revenue Seller dibagi 1,11 dan HPP tanpa PPN (HPP inkl. PPN
 * dibagi 1,11, sama dengan DPP). Biaya platform, packing, marketing, dan
 * afiliasi tidak dibagi 1,11 dan tetap dihitung dari Gross Revenue Seller
 * (termasuk PPN).
 */

export const CALCULATOR_CHANNELS = ["Shopee", "TikTok Shop", "Tokopedia", "Lazada", "Blibli", "POS", "Website"] as const;

export const DEFAULT_TARGET_MARGIN_PCT = 10;

/** A fee month is usable when settlement rows cover at least this share of orders. */
export const FEE_COVERAGE_MIN = 0.5;

export const FEE_LOOKBACK_MONTHS = 3;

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
  /**
   * Harga jual for this channel only (AJ-32, from the price list: SRP for marketplaces, SRP minus the
   * channel discount elsewhere). Missing or 0 means the main harga jual of the simulation.
   */
  sellingPrice?: number;
  /** ACOS / marketing for this channel. Missing on older saved data: use the simulation-level marketing. */
  marketing?: AmountInput;
  /** Units for this channel. Missing on older saved data: use the simulation-level quantity. */
  quantity?: number;
  /**
   * Apply the shared co-funded voucher on this channel. Missing on older saved data:
   * follow ignoreVoucher (true → voucher off on every channel).
   */
  useVoucher?: boolean;
};

/** Where the Calculator took its numbers from. Kept in saved scenarios. */
export type CalculatorSource = "product" | "history" | "manual";

export type CalculatorInput = {
  hpp: number;
  sellingPrice: number;
  marketing: AmountInput;
  discount: AmountInput;
  voucher: VoucherInput;
  affiliatePct: number;
  /** Rupiah once per order. Missing on older saved scenarios, treated as 0. */
  packingPerOrder: number;
  channels: ChannelFeeInput[];
  quantity: number;
  targetMarginPct: number;
  /** Abaikan voucher co-funded. Missing on older saved scenarios, treated as false. */
  ignoreVoucher?: boolean;
  /** Exclude PPN: revenue and HPP ÷ 1,11 as on the Dashboard. Missing on older scenarios, treated as false. */
  excludePpn?: boolean;
  /** Sumber data (AJ-32). Missing on older scenarios. */
  source?: CalculatorSource;
};

/** Harga jual a channel sells at: its own price when set, else the main harga jual. */
export function channelSellingPrice(input: Pick<CalculatorInput, "sellingPrice">, channel: Pick<ChannelFeeInput, "sellingPrice">): number {
  const own = channel.sellingPrice;
  if (own != null && Number.isFinite(own) && own > 0) return own;
  return nonneg(input.sellingPrice);
}

export type ChannelSimulation = {
  channel: string;
  sellingPrice: number;
  /** Store discount per unit (percent) or the order-level nominal discount spread per unit. */
  sellerDiscount: number;
  /** Store discount once for the order. Nominal Rp is already per order. */
  sellerDiscountTotal: number;
  priceAfterDiscount: number;
  quantity: number;
  discountMode: AmountMode;
  /** max(0, harga jual × unit − diskon toko). Nominal diskon toko is once per order. */
  purchaseValue: number;
  voucherApplies: boolean;
  /** True when the voucher is ignored on purpose (checkbox), not because the minimum spend is missed. */
  voucherIgnored: boolean;
  /** Exclude PPN was on for this simulation. */
  excludePpn: boolean;
  /** PPN taken out of Gross Revenue Seller. 0 unless Exclude PPN is on. */
  ppnDeduction: number;
  /** Revenue base for margin: Gross Revenue Seller, divided by 1,11 when Exclude PPN is on. */
  revenueBasis: number;
  /** Order-level buyer voucher. Zero when the minimum spend is not met. */
  voucherDiscount: number;
  /** Seller share of the voucher. This is the seller-borne voucher cost. */
  sellerVoucher: number;
  platformVoucher: number;
  /** Nilai pembelian − porsi voucher ditanggung penjual. Dasar biaya persen dan margin. */
  grossRevenueSeller: number;
  /** Order total the buyer pays after the full voucher, including the platform share. */
  buyerPays: number;
  /** Same as buyerPays. Kept for older exports and screens. */
  nilaiPenjualan: number;
  /** Gross Revenue Seller / unit. */
  revenuePerUnit: number;
  /** Same as revenuePerUnit. */
  netPrice: number;
  hpp: number;
  hppTotal: number;
  adminFee: number;
  paymentFee: number;
  serviceFee: number;
  /** Fixed platform fee once per order, including ongkir ditanggung penjual. */
  fixedFee: number;
  platformFee: number;
  packingFee: number;
  affiliateFee: number;
  marketing: number;
  profitPerUnit: number;
  marginPct: number | null;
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

/** One calendar month of this SKU inside the history window. */
export type HistorySalesMonth = {
  month: string;
  qty: number;
  orders: number;
  net: number;
  gross: number;
  priceBase: number;
  /** Null when that month has no marketing rows. Zero is a real spend of zero. */
  marketingSpend: number | null;
};

export type HistoryFieldPick = {
  sellingPrice: number | null;
  sellingMonth: string | null;
  discountPct: number | null;
  discountMonth: string | null;
  marketingPct: number | null;
  marketingMonth: string | null;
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
  /** Month of the highest selling price, when history is picked per field. */
  priceMonth: string | null;
  discountMonth: string | null;
  marketingMonth: string | null;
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
  /** HPP per unit on the profit basis: already divided by ppnDivisor. */
  hpp: number;
  /** 1,11 when Exclude PPN is on, otherwise 1. */
  ppnDivisor: number;
  quantity: number;
  fixedOrder: number;
  packingOrder: number;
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

/** A cost line, always with a minus so a reduction is obvious. Zero stays "- Rp 0". */
export function formatDeduction(value: number): string {
  const amount = Math.abs(Math.round(Number.isFinite(value) ? value : 0)).toLocaleString("id-ID");
  return `- Rp ${amount}`;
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
    packingPerOrder: 0,
    channels: defaultChannelFees(),
    quantity: 1,
    targetMarginPct: DEFAULT_TARGET_MARGIN_PCT,
  };
}

export function voucherShares(voucher: VoucherInput): { seller: number; platform: number } {
  const seller = nonneg(voucher.sellerPct);
  const platform = nonneg(voucher.platformPct);
  const sum = seller + platform;
  if (sum <= 0) return { seller: 0, platform: 0 };
  return { seller: seller / sum, platform: platform / sum };
}

function econFor(input: CalculatorInput, channel: ChannelFeeInput): Econ {
  const discount = amount(input.discount);
  const marketing = amount(input.marketing);
  const voucher = input.ignoreVoucher !== true && input.voucher?.discount ? amount(input.voucher.discount) : { mode: "percent" as const, value: 0 };
  const ppnDivisor = input.excludePpn === true ? HPP_PPN_FACTOR : 1;
  const shares = voucherShares(input.voucher ?? defaultCalculatorInput().voucher);
  const maxRaw = input.voucher?.maxDiscount;
  const minRaw = input.voucher?.minSpend;
  const affiliateRate = nonneg(input.affiliatePct) / 100;
  const feeRate = (nonneg(channel.adminPct) + nonneg(channel.paymentPct) + nonneg(channel.servicePct)) / 100 + affiliateRate;
  return {
    hpp: nonneg(input.hpp) / ppnDivisor,
    ppnDivisor,
    quantity: nonneg(input.quantity),
    fixedOrder: nonneg(channel.fixedPerOrder),
    packingOrder: nonneg(input.packingPerOrder),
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

function grossOf(e: Econ, price: number): number {
  const selling = nonneg(price);
  if (selling <= 0 || !(e.quantity > 0)) return 0;
  if (e.discountMode === "nominal") return Math.max(0, selling * e.quantity - e.discountNominal);
  return selling * e.keep * e.quantity;
}

/** Apply per-channel ACOS, qty, and voucher toggle. Missing fields keep the simulation-level values. */
export function inputForChannel(input: CalculatorInput, channel: ChannelFeeInput): CalculatorInput {
  const quantity = channel.quantity != null && Number.isFinite(channel.quantity) ? nonneg(channel.quantity) : nonneg(input.quantity);
  const marketing = channel.marketing ? amount(channel.marketing) : amount(input.marketing);
  let ignoreVoucher = input.ignoreVoucher === true;
  if (channel.useVoucher === true) ignoreVoucher = false;
  if (channel.useVoucher === false) ignoreVoucher = true;
  return {
    ...input,
    sellingPrice: channelSellingPrice(input, channel),
    quantity,
    marketing,
    ignoreVoucher,
  };
}

/** Gross where a percent or nominal voucher stops growing and stays at its cap. */
function voucherFlatGross(e: Econ): number | null {
  if (e.voucherMode === "nominal") {
    const cap = e.maxDiscount == null ? e.voucherNominal : Math.min(e.voucherNominal, e.maxDiscount);
    return cap > 0 ? cap : null;
  }
  if (e.voucherPct <= 0 || e.maxDiscount == null || e.maxDiscount <= 0) return null;
  if (e.voucherPct >= 1) return e.maxDiscount;
  return e.maxDiscount / e.voucherPct;
}

function flatVoucherAmount(e: Econ): number {
  if (e.voucherMode === "nominal") return voucherFlatGross(e) ?? 0;
  return e.maxDiscount != null && e.maxDiscount > 0 ? e.maxDiscount : 0;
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
  const qty = e.quantity;
  const subtotal = money(selling * qty);
  const sellerDiscountTotal = e.discountMode === "nominal"
    ? money(Math.min(e.discountNominal, subtotal))
    : money(Math.min(subtotal, subtotal * (1 - e.keep)));
  const purchaseValue = money(Math.max(0, subtotal - sellerDiscountTotal));
  const sellerDiscount = qty > 0 ? money(sellerDiscountTotal / qty) : 0;
  const priceAfterDiscount = qty > 0 ? money(purchaseValue / qty) : 0;
  let voucher = 0;
  if (qty > 0 && !(e.minSpend > 0 && purchaseValue + 1e-9 < e.minSpend)) {
    const raw = e.voucherMode === "nominal" ? e.voucherNominal : purchaseValue * e.voucherPct;
    voucher = e.maxDiscount == null ? raw : Math.min(raw, e.maxDiscount);
    voucher = money(Math.min(Math.max(0, voucher), purchaseValue));
  }
  const sellerVoucher = money(voucher * e.sellerFrac);
  const platformVoucher = money(voucher * e.platformFrac);
  const nilaiPenjualan = money(Math.max(0, purchaseValue - voucher));
  const grossRevenueSeller = money(Math.max(0, purchaseValue - sellerVoucher));
  const revenuePerUnit = qty > 0 ? money(grossRevenueSeller / qty) : 0;
  return {
    selling,
    sellerDiscount,
    sellerDiscountTotal,
    priceAfterDiscount,
    purchaseValue,
    voucher,
    voucherApplies: voucher > 0,
    sellerVoucher,
    platformVoucher,
    grossRevenueSeller,
    buyerPays: nilaiPenjualan,
    nilaiPenjualan,
    revenuePerUnit,
    netPrice: revenuePerUnit,
  };
}

function feeParts(e: Econ, channel: ChannelFeeInput, grossRevenueSeller: number) {
  const open = e.quantity > 0;
  const adminFee = money(grossRevenueSeller * nonneg(channel.adminPct) / 100);
  const paymentFee = money(grossRevenueSeller * nonneg(channel.paymentPct) / 100);
  const serviceFee = money(grossRevenueSeller * nonneg(channel.servicePct) / 100);
  const fixedFee = open ? money(e.fixedOrder) : 0;
  const packingFee = open ? money(e.packingOrder) : 0;
  const affiliateFee = money(grossRevenueSeller * e.affiliateRate);
  const marketing = open ? money(grossRevenueSeller * e.marketingPerPrice + e.marketingFixed * e.quantity) : 0;
  return { adminFee, paymentFee, serviceFee, fixedFee, packingFee, affiliateFee, marketing };
}

function simulateAt(input: CalculatorInput, channel: ChannelFeeInput, price: number) {
  const effective = inputForChannel({ ...input, sellingPrice: price }, { ...channel, sellingPrice: price });
  const e = econFor(effective, channel);
  const quote = roundedQuote(e, price);
  const parts = feeParts(e, channel, quote.grossRevenueSeller);
  const platformFee = money(parts.adminFee + parts.paymentFee + parts.serviceFee + parts.fixedFee);
  const hppTotal = money(e.hpp * e.quantity);
  const sellerNet = quote.grossRevenueSeller;
  const ppnDeduction = e.ppnDivisor > 1 ? money(sellerNet - sellerNet / e.ppnDivisor) : 0;
  const totalProfit = money(quote.purchaseValue - ppnDeduction - hppTotal - quote.sellerVoucher - platformFee - parts.packingFee - parts.affiliateFee - parts.marketing);
  const profitPerUnit = e.quantity > 0 ? money(totalProfit / e.quantity) : 0;
  return { e, quote, parts, platformFee, hppTotal, ppnDeduction, totalProfit, profitPerUnit, effective };
}

function roundedProfit(input: CalculatorInput, channel: ChannelFeeInput, price: number): number {
  return simulateAt(input, channel, price).totalProfit;
}

function priceForGross(e: Econ, gross: number): number | null {
  if (!(e.quantity > 0) || !Number.isFinite(gross) || gross < 0) return null;
  if (e.discountMode === "nominal") return (gross + e.discountNominal) / e.quantity;
  if (e.keep <= 0) return null;
  return gross / (e.keep * e.quantity);
}

type Region = {
  start: number;
  end: number | null;
  kind: "dead" | "off" | "variable" | "flat";
};

function regions(e: Econ): Region[] {
  if (!(e.quantity > 0) || (e.discountMode === "percent" && e.keep <= 0)) return [{ start: 0, end: null, kind: "dead" }];
  const minPrice = e.minSpend > 0 ? priceForGross(e, e.minSpend) : null;
  const flatGross = voucherFlatGross(e);
  const flatPrice = flatGross != null ? priceForGross(e, flatGross) : null;
  const nominalStart = e.discountMode === "nominal" && e.quantity > 0 ? e.discountNominal / e.quantity : 0;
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
  const gross = grossOf(e, Math.max(probe, 0));
  if (gross <= 1e-9) return "dead";
  if (e.minSpend > 0 && gross + 1e-9 < e.minSpend) return "off";
  if (e.maxDiscount === 0) return "off";
  const configured = e.voucherMode === "nominal" ? e.voucherNominal > 0 : e.voucherPct > 0;
  if (!configured) return "off";
  const flatGross = voucherFlatGross(e);
  if (flatGross != null && gross + 1e-9 >= flatGross) return "flat";
  return "variable";
}

function solveLinear(e: Econ, region: Region): number | null {
  const quantity = e.quantity;
  const marketingRate = e.marketingPerPrice;
  const constant = e.hpp * quantity + e.fixedOrder + e.packingOrder + e.marketingFixed * quantity;
  if (region.kind === "dead") {
    return constant === 0 && marketingRate === 0 ? 0 : null;
  }
  if (!(quantity > 0)) return null;
  const inv = 1 / e.ppnDivisor;
  const rate = inv - e.feeRate - marketingRate;
  if (rate <= 1e-12) return null;
  const grsNeed = constant / rate;
  if (!Number.isFinite(grsNeed) || grsNeed < 0) return null;
  let grossNeed = grsNeed;
  if (region.kind === "flat") grossNeed = grsNeed + e.sellerFrac * flatVoucherAmount(e);
  else if (region.kind === "variable") {
    const voucherShare = e.voucherMode === "nominal" ? 1 : e.voucherPct;
    const keepShare = 1 - e.sellerFrac * voucherShare;
    if (keepShare <= 1e-12) return null;
    grossNeed = grsNeed / keepShare;
  }
  let root: number;
  if (e.discountMode === "percent") {
    if (e.keep <= 0) return null;
    root = grossNeed / (e.keep * quantity);
  } else {
    root = (grossNeed + e.discountNominal) / quantity;
  }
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
  const effective = inputForChannel(input, channel);
  if (roundedProfit(effective, channel, 0) >= 0) return 0;
  const e = econFor(effective, channel);
  const found: number[] = [];
  for (const region of regions(e)) {
    const edge = region.start;
    if (edge > 0) {
      const atEdge = realize(effective, channel, edge);
      if (atEdge != null) found.push(atEdge);
    }
    const justAbove = region.kind === "dead" ? 0 : round2(region.start + 0.01);
    if (region.start === 0 && roundedProfit(effective, channel, justAbove) >= 0) found.push(justAbove);
    const root = solveLinear(e, region);
    if (root != null) {
      const realized = realize(effective, channel, root);
      if (realized != null) found.push(realized);
    }
  }
  const viable = found.filter((price) => price >= 0 && roundedProfit(effective, channel, price) >= 0);
  if (!viable.length) return null;
  return money(Math.min(...viable));
}

export function simulateChannel(input: CalculatorInput, channel: ChannelFeeInput): ChannelSimulation {
  const effective = inputForChannel(input, channel);
  const price = effective.sellingPrice;
  const { e, quote, parts, platformFee, hppTotal, ppnDeduction, totalProfit, profitPerUnit } = simulateAt(effective, channel, price);
  const revenueBasis = e.ppnDivisor > 1 ? money(quote.grossRevenueSeller / e.ppnDivisor) : quote.grossRevenueSeller;
  const marginPct = revenueBasis > 0 ? money((totalProfit / revenueBasis) * 100) : null;
  const target = Number.isFinite(input.targetMarginPct) ? input.targetMarginPct : DEFAULT_TARGET_MARGIN_PCT;
  const feasible = marginPct != null && marginPct >= target;
  return {
    channel: channel.channel,
    sellingPrice: quote.selling,
    sellerDiscount: quote.sellerDiscount,
    sellerDiscountTotal: quote.sellerDiscountTotal,
    priceAfterDiscount: quote.priceAfterDiscount,
    quantity: e.quantity,
    discountMode: e.discountMode,
    purchaseValue: quote.purchaseValue,
    voucherApplies: quote.voucherApplies,
    voucherIgnored: effective.ignoreVoucher === true,
    excludePpn: e.ppnDivisor > 1,
    ppnDeduction,
    revenueBasis,
    voucherDiscount: quote.voucher,
    sellerVoucher: quote.sellerVoucher,
    platformVoucher: quote.platformVoucher,
    grossRevenueSeller: quote.grossRevenueSeller,
    buyerPays: quote.buyerPays,
    nilaiPenjualan: quote.nilaiPenjualan,
    revenuePerUnit: quote.revenuePerUnit,
    netPrice: quote.netPrice,
    hpp: e.ppnDivisor > 1 ? money(e.hpp) : e.hpp,
    hppTotal,
    adminFee: parts.adminFee,
    paymentFee: parts.paymentFee,
    serviceFee: parts.serviceFee,
    fixedFee: parts.fixedFee,
    platformFee,
    packingFee: parts.packingFee,
    affiliateFee: parts.affiliateFee,
    marketing: parts.marketing,
    profitPerUnit,
    marginPct,
    totalProfit,
    breakEvenPrice: breakEvenPrice(effective, channel),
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
  pos: 6,
  website: 7,
};

function monthKey(value: string | null | undefined): string {
  return (value ?? "").slice(0, 7);
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function monthUnitPrice(row: HistorySalesMonth): number | null {
  if (row.qty > 0 && row.priceBase > 0) return row.priceBase / row.qty;
  if (row.qty > 0 && row.gross > 0) return row.gross / row.qty;
  return null;
}

function monthDiscountPct(row: HistorySalesMonth): number | null {
  if (!(row.gross > 0)) return null;
  return Math.max(0, (row.gross - row.net) / row.gross * 100);
}

/**
 * Highest selling price, discount, and marketing, each from its own month.
 * A tie keeps the newer month.
 */
export function pickHighestHistoryFields(rows: HistorySalesMonth[]): HistoryFieldPick {
  const ordered = [...rows].filter((row) => row.month).sort((a, b) => monthKey(b.month).localeCompare(monthKey(a.month)));
  let selling: { value: number; month: string } | null = null;
  let discount: { value: number; month: string } | null = null;
  let marketing: { value: number; month: string } | null = null;
  for (const row of ordered) {
    const price = monthUnitPrice(row);
    if (price != null && (selling == null || price > selling.value)) selling = { value: price, month: row.month };
    const disc = monthDiscountPct(row);
    if (disc != null && (discount == null || disc > discount.value)) discount = { value: disc, month: row.month };
    const priceBase = row.priceBase > 0 ? row.priceBase : row.gross > 0 ? row.gross : null;
    const spend = marketingPercentOfSellingPrice(row.marketingSpend, priceBase);
    if (spend != null && (marketing == null || spend > marketing.value)) marketing = { value: spend, month: row.month };
  }
  return {
    sellingPrice: selling ? money(selling.value) : null,
    sellingMonth: selling?.month ?? null,
    discountPct: discount ? round4(discount.value) : null,
    discountMonth: discount?.month ?? null,
    marketingPct: marketing?.value ?? null,
    marketingMonth: marketing?.month ?? null,
  };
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
  if (/\bpos\b/.test(text)) return "pos";
  if (text.includes("website") || text.includes("webstore")) return "website";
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
  const salesMonths = Array.isArray(row.salesMonths) ? row.salesMonths.flatMap((item) => {
    const parsed = parseSalesMonth(item);
    return parsed ? [parsed] : [];
  }) : [];
  const picks = salesMonths.length ? pickHighestHistoryFields(salesMonths) : null;
  const perField = row.historyRule === "highest-per-field-3m" || picks != null;
  const priceBase = finiteOrNull(row.marketingPriceBase);
  const spend = finiteOrNull(row.marketingSpend);
  const fromPriceBase = picks ? picks.marketingPct : marketingPercentOfSellingPrice(spend, priceBase);
  const feePick = feeMonths.length ? pickCoveredFeeMonths({ salesMonth: perField ? null : from, rows: feeMonths }) : null;
  const channels = feePick?.channels ?? (Array.isArray(row.channels) ? row.channels.flatMap((item) => {
    const parsed = parseHistoryChannel(item);
    return parsed ? [parsed] : [];
  }) : []);
  const extraWarnings = Array.isArray(row.warnings) ? row.warnings.filter((item): item is string => typeof item === "string" && item.trim() !== "") : [];
  return {
    sku: typeof row.sku === "string" ? row.sku : "",
    name: typeof row.name === "string" ? row.name : "",
    hpp: finiteOrNull(row.hpp),
    dpp: finiteOrNull(row.dpp),
    hppPeriod: typeof row.hppPeriod === "string" && row.hppPeriod ? row.hppPeriod : null,
    hppCarried: row.hppCarried === true,
    avgSellingPrice: picks ? picks.sellingPrice : finiteOrNull(row.avgSellingPrice),
    avgDiscountPct: picks ? picks.discountPct : finiteOrNull(row.avgDiscountPct),
    avgMarketingPct: fromPriceBase ?? (picks ? null : finiteOrNull(row.avgMarketingPct)),
    priceMonth: picks?.sellingMonth ?? null,
    discountMonth: picks?.discountMonth ?? null,
    marketingMonth: picks?.marketingMonth ?? null,
    affiliatePct: feePick ? feePick.affiliatePct : finiteOrNull(row.affiliatePct),
    windowFrom: from,
    windowTo: to,
    windowFallback: fallback,
    qty,
    orders,
    channels,
    warnings: [...(feePick?.warnings ?? []), ...extraWarnings],
    note: historyNote({
      from,
      to,
      fallback,
      orders,
      qty,
      hpp: finiteOrNull(row.hpp),
      highest: perField,
      priceMonth: picks?.sellingMonth ?? null,
      discountMonth: picks?.discountMonth ?? null,
      marketingMonth: picks?.marketingMonth ?? null,
    }),
  };
}

function parseSalesMonth(item: unknown): HistorySalesMonth | null {
  if (!item || typeof item !== "object") return null;
  const row = item as Record<string, unknown>;
  const month = typeof row.month === "string" ? row.month : "";
  if (!month) return null;
  return {
    month,
    qty: nonneg(finiteOr(row.qty, 0)),
    orders: nonneg(finiteOr(row.orders, 0)),
    net: finiteOr(row.net, 0),
    gross: finiteOr(row.gross, 0),
    priceBase: finiteOr(row.priceBase, 0),
    marketingSpend: row.marketingSpend == null ? null : finiteOr(row.marketingSpend, 0),
  };
}

export function historyNote(input: {
  from: string | null;
  to: string | null;
  fallback: boolean;
  orders: number;
  qty: number;
  hpp: number | null;
  /** True when history is the highest value of each field inside 3 complete months. */
  highest?: boolean;
  priceMonth?: string | null;
  discountMonth?: string | null;
  marketingMonth?: string | null;
}): string {
  if (input.highest) {
    const parts = [
      input.priceMonth ? `Harga: ${formatHistoryMonthShort(input.priceMonth)}` : "",
      input.discountMonth ? `Diskon: ${formatHistoryMonthShort(input.discountMonth)}` : "",
      input.marketingMonth ? `Marketing: ${formatHistoryMonthShort(input.marketingMonth)}` : "",
    ].filter(Boolean);
    if (!input.from && !parts.length) {
      return input.hpp == null
        ? "Tidak ada penjualan dalam 3 bulan terakhir, dan tidak ada HPP untuk SKU ini."
        : "Tidak ada penjualan dalam 3 bulan terakhir. HPP diisi dari master.";
    }
    const where = parts.length ? ` ${parts.join(". ")}.` : "";
    return `Nilai tertinggi per isian dalam 3 bulan terakhir.${where}`;
  }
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

export function formatHistoryMonthShort(day: string): string {
  const [year, month] = day.split("-").map(Number);
  if (!year || !month) return day;
  return new Intl.DateTimeFormat("id-ID", { month: "short", timeZone: "UTC" }).format(new Date(Date.UTC(year, month - 1, 1))).replace(/\.$/, "");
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
    const own = nonneg(finiteOr(channel.sellingPrice, 0));
    const qty = finiteOrNull(channel.quantity);
    const marketing = channel.marketing && typeof channel.marketing === "object"
      ? readAmount(channel.marketing, { mode: "percent", value: 0 })
      : null;
    return [{
      channel: name,
      adminPct: nonneg(finiteOr(channel.adminPct, 0)),
      paymentPct: nonneg(finiteOr(channel.paymentPct, 0)),
      servicePct: nonneg(finiteOr(channel.servicePct, 0)),
      fixedPerOrder: nonneg(finiteOr(channel.fixedPerOrder, 0)),
      ...(own > 0 ? { sellingPrice: own } : {}),
      ...(qty != null && qty > 0 ? { quantity: qty } : {}),
      ...(marketing ? { marketing } : {}),
      ...(channel.useVoucher === true ? { useVoucher: true } : channel.useVoucher === false ? { useVoucher: false } : {}),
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
    packingPerOrder: nonneg(finiteOr(row.packingPerOrder, 0)),
    channels: channels.length ? channels : base.channels,
    quantity: nonneg(finiteOr(row.quantity, 1)),
    targetMarginPct: finiteOr(row.targetMarginPct, DEFAULT_TARGET_MARGIN_PCT),
    ...(row.ignoreVoucher === true ? { ignoreVoucher: true } : {}),
    ...(row.excludePpn === true ? { excludePpn: true } : {}),
    ...(row.source === "product" || row.source === "history" || row.source === "manual" ? { source: row.source } : {}),
  };
}
