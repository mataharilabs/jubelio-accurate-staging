/**
 * Loss-order cause and the minimum safe selling price.
 *
 * Canonical rule for Master Pesanan (kolom Penyebab, when the Rugi filter is on)
 * and for the loss-analysis panel. `public.loss_analysis` only supplies the
 * rupiah inputs below. It does not pick the label. Keep this file and
 * supabase/migrations/0030_aj24_exclude_ppn_loss_orders.sql on the same basis.
 *
 * Profit basis — the same formula as orders_page and dashboard_report.
 * Marketing is not subtracted.
 *
 *   profit = revenue − HPP − platform fees
 *   revenue = Σ line_revenue, divided by 1.11 when Exclude PPN is on
 *   gross   = Σ sub_total, divided by 1.11 when Exclude PPN is on
 *   HPP     = Σ round(unit_cost × hpp_mult) × qty
 *             hpp_mult is 1 when Exclude PPN is on, otherwise 1.11
 *             a missing unit cost contributes 0
 *   fees    = platform fees that reduce profit (PPh and GMV Max ads do not)
 *             fees are never divided by 1.11
 *
 * When a SKU or brand filter is set, revenue, gross, HPP, fees, and profit are
 * the kept lines only (each line's fee share, not the whole-order fee). That is
 * the profit orders_page uses for special = loss / profit / zero. Otherwise the
 * figures are the whole order (order fee, not the sum of line shares).
 * A cancelled order is never a loss order. A loss order has profit < 0.
 *
 * Discount and the other rupiah contributors
 *
 *   discount_rp   = max(0, gross − revenue)
 *   discount_ratio = discount_rp / gross when gross > 0, else 0
 *   fee_ratio     = fee / revenue when revenue > 0
 *                   when revenue ≤ 0 and fee > 0 the ratio is treated as high
 *   price_gap     = max(0, HPP − gross)
 *                   the part of HPP that gross sales do not cover, before
 *                   discount and before fees
 *
 * Compared in rupiah: discount_rp, fee, and price_gap.
 * "Largest" means strictly greater than each of the other two.
 *
 * One dominant label. First match wins.
 *
 *   1. HPP belum lengkap
 *      Any in-scope line has unit cost NULL or 0. That cost is booked as 0, so
 *      the other labels are not reliable and this one wins even if the discount
 *      is above 20% or the fee ratio is high.
 *   2. Diskon besar
 *      discount_ratio > 20%, OR discount_rp is the largest contributor.
 *      A discount above 20% wins even when the fee or the price gap is a
 *      larger rupiah amount.
 *   3. Biaya platform tinggi
 *      fee_ratio > 20% (the same bar as a large discount), OR revenue ≤ 0 while
 *      fee > 0, OR fee is the largest contributor.
 *   4. Harga jual di bawah HPP
 *      price_gap is the largest contributor, OR revenue < HPP.
 *   5. Tie-break, when none of the above matched (equal contributors, both
 *      ratios at or below 20%, and revenue still covers HPP):
 *      Diskon besar if discount_rp > 0 and discount_rp ≥ fee,
 *      else Biaya platform tinggi if fee > 0,
 *      else Harga jual di bawah HPP.
 *
 * Minimum safe selling price (harga jual aman), per SKU
 *
 *   The channel is the one where this SKU's negative line profit sums to the
 *   biggest loss. Line profit is revenue − HPP − the line's fee share.
 *   fee_ratio for that channel is Σ class fee / Σ class revenue over
 *   non-cancelled orders in the current filter (not only loss orders). If every
 *   order in the filter is cancelled, the cancelled orders are used instead.
 *   unit_hpp is Σ HPP / Σ qty on in-filter lines of the SKU whose unit cost is
 *   not NULL and not 0, on the same Exclude PPN basis as profit.
 *   break_even = ceil(unit_hpp / (1 − fee_ratio))
 *   when unit_hpp > 0 and 0 ≤ fee_ratio < 1.
 *   This is the minimum net revenue per unit after discount, not the list price
 *   before discount. Null when HPP is unknown or the fee ratio is missing,
 *   negative, or at least 100%.
 *
 * Loss orders as a share of the group use every order that passes the current
 * filters, including cancelled orders. Cancelled orders are not themselves
 * counted as loss orders.
 */

export const LOSS_CAUSES = [
  "Diskon besar",
  "Biaya platform tinggi",
  "HPP belum lengkap",
  "Harga jual di bawah HPP",
] as const;

export type LossCause = (typeof LOSS_CAUSES)[number];

/** Discount above this ratio is always "Diskon besar", even if another contributor is larger in rupiah. */
export const LARGE_DISCOUNT_RATIO = 0.2;

/**
 * Fee / revenue above this ratio is "Biaya platform tinggi".
 * Same 20% bar as a large discount, so "tinggi" is not a separate unspoken cutoff.
 */
export const HIGH_FEE_RATIO = 0.2;

export type LossInputs = {
  /** Σ sub_total on the profit basis (÷ 1.11 when Exclude PPN is on). */
  gross: number;
  /** Σ line revenue on the profit basis. */
  revenue: number;
  /** Σ round(unit cost × hpp multiplier) × qty. Missing unit cost contributes 0. */
  hpp: number;
  /** Platform fees that reduce profit. Not divided by 1.11. */
  fee: number;
  /** Any in-scope line has unit cost NULL or 0. */
  hppMissing: boolean;
};

export type LossOrderFact = LossInputs & {
  /** Class profit from SQL: revenue − HPP − fees. Not recomputed, so rounding stays with Postgres. */
  profit: number;
};

export type LossGroupFact = {
  lossOrders: number;
  allOrders: number;
  /** Sum of the negative profits in the group. Zero or negative. */
  loss: number;
};

export type LossStoreChannelFact = LossGroupFact & {
  store: string;
  channel: string;
};

export type LossSkuFact = LossGroupFact & {
  sku: string;
  name: string;
  /** Quantity-weighted unit HPP on the profit basis. Null when no line has a real unit cost. */
  unitHpp: number | null;
  hppMissing: boolean;
  /** Channel whose loss for this SKU is the largest. */
  channel: string;
  /** That channel's average fee / revenue. Null when the channel has no revenue. */
  feeRatio: number | null;
};

export type LossAnalysisFacts = {
  allOrders: number;
  orders: LossOrderFact[];
  byStoreChannel: LossStoreChannelFact[];
  bySku: LossSkuFact[];
};

export type LossCauseRow = {
  cause: LossCause;
  orders: number;
  loss: number;
  /** Share of the absolute total loss. 0–1. */
  share: number;
};

export type LossStoreChannelRow = LossStoreChannelFact & {
  share: number;
  /** Loss orders / all orders in this store and channel. 0–1. */
  lossPct: number;
};

export type LossSkuRow = LossSkuFact & {
  share: number;
  lossPct: number;
  /** Minimum net revenue per unit. Null when it cannot be priced. */
  breakEven: number | null;
};

export type LossAnalysis = {
  orders: number;
  /** Sum of loss-order profits. Zero or negative. */
  loss: number;
  allOrders: number;
  causes: LossCauseRow[];
  byStoreChannel: LossStoreChannelRow[];
  bySku: LossSkuRow[];
};

/** One order that passed every filter except the Rugi cut. The local list and the tests build facts from these. */
export type LossPopulationOrder = {
  store: string;
  channel: string;
  cancelled: boolean;
  gross: number;
  revenue: number;
  hpp: number;
  fee: number;
  hppMissing: boolean;
  profit: number;
  skus: LossPopulationSku[];
};

export type LossPopulationSku = {
  sku: string;
  name: string;
  qty: number;
  /** HPP of lines whose unit cost is present and not zero. */
  hppKnown: number;
  qtyKnown: number;
  hppMissing: boolean;
  /** This SKU's line profit on the order: revenue − HPP − line fee share. */
  profit: number;
};

function num(value: number): number {
  return Number.isFinite(value) ? value : 0;
}

function discountRp(input: LossInputs): number {
  return Math.max(0, num(input.gross) - num(input.revenue));
}

function priceGap(input: LossInputs): number {
  return Math.max(0, num(input.hpp) - num(input.gross));
}

/** Discount and fee ratios on a 0–1 scale. Fee is null when revenue is 0 (the classifier treats a positive fee as high). */
export function lossRatios(input: LossInputs): { discountRatio: number; feeRatio: number | null } {
  const gross = num(input.gross);
  const revenue = num(input.revenue);
  const fee = num(input.fee);
  return {
    discountRatio: gross > 0 ? discountRp(input) / gross : 0,
    feeRatio: revenue > 0 ? fee / revenue : null,
  };
}

/** Same ratios as percentages for the order columns. Null when the denominator is 0. */
export function lossPercents(input: LossInputs): { discountPct: number | null; feePct: number | null } {
  const ratios = lossRatios(input);
  return {
    discountPct: num(input.gross) > 0 ? ratios.discountRatio * 100 : null,
    feePct: ratios.feeRatio == null ? null : ratios.feeRatio * 100,
  };
}

export function classifyLossCause(input: LossInputs): LossCause {
  if (input.hppMissing) return "HPP belum lengkap";

  const discounted = discountRp(input);
  const gap = priceGap(input);
  const fee = num(input.fee);
  const ratios = lossRatios(input);
  const feeHigh = (ratios.feeRatio != null && ratios.feeRatio > HIGH_FEE_RATIO) || (num(input.revenue) <= 0 && fee > 0);
  const discountLargest = discounted > fee && discounted > gap;
  const feeLargest = fee > discounted && fee > gap;
  const gapLargest = gap > discounted && gap > fee;

  if (ratios.discountRatio > LARGE_DISCOUNT_RATIO || discountLargest) return "Diskon besar";
  if (feeHigh || feeLargest) return "Biaya platform tinggi";
  if (gapLargest || num(input.revenue) < num(input.hpp)) return "Harga jual di bawah HPP";
  if (discounted > 0 && discounted >= fee) return "Diskon besar";
  if (fee > 0) return "Biaya platform tinggi";
  return "Harga jual di bawah HPP";
}

/**
 * Minimum net revenue per unit so that revenue − unit HPP − fee_ratio × revenue = 0.
 * Rounded up to the next rupiah. An exact integer stays on that rupiah.
 * Null when HPP is missing or zero, or when the fee ratio is missing, negative, or at least 100%.
 */
export function breakEvenUnitPrice(unitHpp: number | null | undefined, feeRatio: number | null | undefined): number | null {
  if (unitHpp == null || !Number.isFinite(unitHpp) || unitHpp <= 0) return null;
  if (feeRatio == null || !Number.isFinite(feeRatio) || feeRatio < 0 || feeRatio >= 1) return null;
  const raw = unitHpp / (1 - feeRatio);
  const nearest = Math.round(raw);
  if (Math.abs(raw - nearest) < 1e-6) return nearest;
  return Math.ceil(raw);
}

/** Unit HPP on the profit basis: round(unit cost) when Exclude PPN is on, otherwise round(unit cost × 1.11). */
export function unitHppAmount(unitCost: number, excludePpn: boolean): number {
  if (!Number.isFinite(unitCost)) return 0;
  return Math.round(unitCost * (excludePpn ? 1 : 1.11));
}

function shareOf(loss: number, totalLoss: number): number {
  if (totalLoss === 0) return 0;
  return Math.abs(loss) / Math.abs(totalLoss);
}

function lossPct(lossOrders: number, allOrders: number): number {
  if (allOrders <= 0) return 0;
  return lossOrders / allOrders;
}

function byLossThen<T extends { loss: number }>(name: (row: T) => string) {
  return (a: T, b: T) => a.loss - b.loss || name(a).localeCompare(name(b), "id");
}

/**
 * Turn the filtered population into the facts the panel renders.
 * Loss orders are profit < 0 and not cancelled. SKU rows keep only SKUs whose
 * own line profit on a loss order is negative. The safe price uses the channel
 * with the most negative line-profit sum for that SKU.
 */
export function lossAnalysisFacts(population: LossPopulationOrder[]): LossAnalysisFacts {
  const lossOrders = population.filter((order) => !order.cancelled && order.profit < 0);
  const feeBase = population.some((order) => !order.cancelled) ? population.filter((order) => !order.cancelled) : population;
  const channelRate = new Map<string, { net: number; fee: number }>();
  for (const order of feeBase) {
    const bucket = channelRate.get(order.channel) ?? { net: 0, fee: 0 };
    bucket.net += num(order.revenue);
    bucket.fee += num(order.fee);
    channelRate.set(order.channel, bucket);
  }

  const stores = new Map<string, LossStoreChannelFact>();
  for (const order of population) {
    const key = `${order.store}\0${order.channel}`;
    const row = stores.get(key) ?? { store: order.store, channel: order.channel, lossOrders: 0, allOrders: 0, loss: 0 };
    row.allOrders += 1;
    stores.set(key, row);
  }
  for (const order of lossOrders) {
    const row = stores.get(`${order.store}\0${order.channel}`);
    if (!row) continue;
    row.lossOrders += 1;
    row.loss += order.profit;
  }

  type SkuAcc = {
    sku: string;
    name: string;
    lossOrders: number;
    loss: number;
    hppKnown: number;
    qtyKnown: number;
    hppKnownLive: number;
    qtyKnownLive: number;
    hppMissing: boolean;
    hppMissingLive: boolean;
    sawLive: boolean;
    byChannel: Map<string, number>;
  };
  const skus = new Map<string, SkuAcc>();
  const touch = (order: LossPopulationOrder, live: boolean) => {
    const seen = new Set<string>();
    for (const line of order.skus) {
      if (!line.sku || seen.has(line.sku)) continue;
      seen.add(line.sku);
      const row = skus.get(line.sku) ?? {
        sku: line.sku,
        name: line.name,
        lossOrders: 0,
        loss: 0,
        hppKnown: 0,
        qtyKnown: 0,
        hppKnownLive: 0,
        qtyKnownLive: 0,
        hppMissing: false,
        hppMissingLive: false,
        sawLive: false,
        byChannel: new Map<string, number>(),
      };
      if (line.name) row.name = line.name;
      row.hppKnown += num(line.hppKnown);
      row.qtyKnown += num(line.qtyKnown);
      if (line.hppMissing) row.hppMissing = true;
      if (live) {
        row.sawLive = true;
        row.hppKnownLive += num(line.hppKnown);
        row.qtyKnownLive += num(line.qtyKnown);
        if (line.hppMissing) row.hppMissingLive = true;
      }
      skus.set(line.sku, row);
    }
  };
  for (const order of population) touch(order, !order.cancelled);
  for (const order of lossOrders) {
    const seen = new Set<string>();
    for (const line of order.skus) {
      if (!line.sku || seen.has(line.sku) || !(line.profit < 0)) continue;
      seen.add(line.sku);
      const row = skus.get(line.sku);
      if (!row) continue;
      row.lossOrders += 1;
      row.loss += line.profit;
      row.byChannel.set(order.channel, (row.byChannel.get(order.channel) ?? 0) + line.profit);
    }
  }

  const bySku: LossSkuFact[] = [];
  for (const row of skus.values()) {
    if (!(row.loss < 0) || row.lossOrders <= 0) continue;
    let channel = "";
    let channelLoss = 0;
    for (const [name, loss] of row.byChannel) {
      if (!channel || loss < channelLoss || (loss === channelLoss && name.localeCompare(channel, "id") < 0)) {
        channel = name;
        channelLoss = loss;
      }
    }
    const rate = channelRate.get(channel);
    const useLive = row.sawLive && row.qtyKnownLive > 0;
    const qtyKnown = useLive ? row.qtyKnownLive : row.qtyKnown;
    const hppKnown = useLive ? row.hppKnownLive : row.hppKnown;
    bySku.push({
      sku: row.sku,
      name: row.name,
      lossOrders: row.lossOrders,
      allOrders: 0,
      loss: row.loss,
      unitHpp: qtyKnown > 0 ? hppKnown / qtyKnown : null,
      hppMissing: row.sawLive ? row.hppMissingLive : row.hppMissing,
      channel,
      feeRatio: rate && rate.net > 0 ? rate.fee / rate.net : null,
    });
  }
  for (const order of population) {
    const seen = new Set<string>();
    for (const line of order.skus) {
      if (!line.sku || seen.has(line.sku)) continue;
      seen.add(line.sku);
      const row = bySku.find((item) => item.sku === line.sku);
      if (row) row.allOrders += 1;
    }
  }

  return {
    allOrders: population.length,
    orders: lossOrders.map((order) => ({
      gross: order.gross,
      revenue: order.revenue,
      hpp: order.hpp,
      fee: order.fee,
      hppMissing: order.hppMissing,
      profit: order.profit,
    })),
    byStoreChannel: [...stores.values()].filter((row) => row.lossOrders > 0),
    bySku,
  };
}

/** Add shares, cause totals, loss percentages, and the safe price. Sort every list by total loss, worst first. */
export function presentLossAnalysis(facts: LossAnalysisFacts): LossAnalysis {
  const totalLoss = facts.orders.reduce((sum, order) => sum + num(order.profit), 0);
  const causes = new Map<LossCause, LossCauseRow>();
  for (const order of facts.orders) {
    const cause = classifyLossCause(order);
    const row = causes.get(cause) ?? { cause, orders: 0, loss: 0, share: 0 };
    row.orders += 1;
    row.loss += num(order.profit);
    causes.set(cause, row);
  }
  const causeRows = [...causes.values()]
    .map((row) => ({ ...row, share: shareOf(row.loss, totalLoss) }))
    .sort(byLossThen((row) => row.cause));
  const byStoreChannel = facts.byStoreChannel
    .map((row) => ({
      ...row,
      loss: num(row.loss),
      share: shareOf(row.loss, totalLoss),
      lossPct: lossPct(row.lossOrders, row.allOrders),
    }))
    .sort(byLossThen((row) => `${row.store} ${row.channel}`));
  const bySku = facts.bySku
    .map((row) => ({
      ...row,
      loss: num(row.loss),
      share: shareOf(row.loss, totalLoss),
      lossPct: lossPct(row.lossOrders, row.allOrders),
      breakEven: breakEvenUnitPrice(row.unitHpp, row.feeRatio),
    }))
    .sort(byLossThen((row) => row.sku));
  return {
    orders: facts.orders.length,
    loss: totalLoss,
    allOrders: facts.allOrders,
    causes: causeRows,
    byStoreChannel,
    bySku,
  };
}
