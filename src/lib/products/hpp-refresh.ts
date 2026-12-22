import { AppError } from "@/lib/errors";
import { HPP_BACKFILL_MONTHS, monthStart, type CostPoint, type CostSource } from "@/lib/products/cost";

/** What a run does. preview reads one month from Accurate and writes nothing until the user applies it. */
export type HppMode = "cron" | "gaps" | "refresh" | "preview";

/** One Accurate answer for one SKU in the previewed month. */
export type HppReading = { sku: string; itemId: string | null; found: boolean; unitCost: number | null };

/** A row the apply step will write. before/beforeSource are the values shown in the preview. */
export type HppWrite = { sku: string; itemId: string | null; unitCost: number; before: number | null; beforeSource: CostSource | null };

export type HppManualRow = { sku: string; manual: number; accurate: number };
export type HppChangeRow = { sku: string; before: number | null; after: number; source: CostSource | null };

export type HppSummary = {
  month: string;
  /** SKUs asked from Accurate. */
  skus: number;
  /** SKUs Accurate answered with a cost. */
  read: number;
  notFound: number;
  errors: number;
  /** Rows whose value differs from what the web shows now (including rows that did not exist). */
  changed: number;
  added: number;
  unchanged: number;
  /** Manual HPP rows the refresh replaces with the Accurate value. */
  manualReplaced: number;
  /** Rows the apply step writes. */
  toWrite: number;
  /** Sum of HPP per unit over the SKUs Accurate answered, before and after. */
  totalBefore: number;
  totalAfter: number;
  manualRows: HppManualRow[];
  topChanges: HppChangeRow[];
  appliedAt: string | null;
  appliedBy: string | null;
  written: number;
  skippedNewManual: number;
};

export const PREVIEW_TTL_MS = 6 * 60 * 60 * 1000;
const MANUAL_ROWS_SHOWN = 300;
const TOP_CHANGES_SHOWN = 30;

function money(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Tutup buku. A month is closed when its first day is on or before ppnReportDate. Empty setting means nothing is closed. */
export function isMonthClosed(month: string, closeDate: string | null | undefined): boolean {
  const close = String(closeDate ?? "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(close)) return false;
  return monthStart(month) <= close;
}

export function addMonths(month: string, delta: number): string {
  const [year, mon] = monthStart(month).split("-").map(Number);
  const index = year * 12 + (mon - 1) + delta;
  const nextYear = Math.floor(index / 12);
  const nextMonth = (index % 12) + 1;
  return `${String(nextYear).padStart(4, "0")}-${String(nextMonth).padStart(2, "0")}-01`;
}

/** Sales history starts here. Earlier months have no HPP snapshot. */
export const FIRST_HPP_MONTH = HPP_BACKFILL_MONTHS[0];

/** Months the daily job refreshes on its own: last month and this month, never a closed month. */
export function autoRefreshMonths(today: string, closeDate: string | null | undefined): string[] {
  const current = monthStart(today);
  return [addMonths(current, -1), current].filter((month) => month >= FIRST_HPP_MONTH && !isMonthClosed(month, closeDate));
}

/** Months the month picker offers, oldest first. */
export function selectableMonths(today: string, closeDate: string | null | undefined): string[] {
  const current = monthStart(today);
  const months: string[] = [];
  for (let month = FIRST_HPP_MONTH; month <= current; month = addMonths(month, 1)) {
    if (!isMonthClosed(month, closeDate)) months.push(month);
  }
  return months;
}

/** Validates a month chosen by hand. Throws AppError with a Bahasa Indonesia message. */
export function checkRefreshMonth(input: unknown, today: string, closeDate: string | null | undefined): string {
  const text = String(input ?? "").trim();
  const match = /^(\d{4})-(\d{2})(?:-01)?$/.exec(text);
  if (!match || Number(match[2]) < 1 || Number(match[2]) > 12) throw new AppError("Bulan tidak valid. Pilih bulan dari daftar.");
  const month = `${match[1]}-${match[2]}-01`;
  if (month > monthStart(today)) throw new AppError("Bulan itu belum dimulai.");
  if (isMonthClosed(month, closeDate)) throw new AppError("Bulan itu sudah tutup buku (sampai " + String(closeDate).slice(0, 10) + "), HPP-nya tidak boleh diperbarui.");
  if (month < FIRST_HPP_MONTH) throw new AppError("Belum ada penjualan sebelum Oktober 2026, jadi tidak ada HPP yang perlu diperbarui.");
  return month;
}

/** Start of the given WIB day as an epoch, so "refreshed today" can be compared with fetchedAt. */
export function wibDayStart(today: string): number {
  return Date.parse(`${today}T00:00:00+07:00`);
}

/**
 * The daily refresh runs once per WIB day: when a cron run that started today already finished, it is done,
 * even for SKUs whose read failed. Those wait for tomorrow instead of being retried every 5 minutes.
 */
export function dailyRefreshDone(runs: { mode: HppMode; status: string; startedAt: string }[], today: string): boolean {
  const since = wibDayStart(today);
  return runs.some((run) => run.mode === "cron" && run.status === "done" && Date.parse(run.startedAt) >= since);
}

/**
 * Daily refresh for last month and this month. A SKU is read again when its Accurate row for that
 * month was fetched before today. A SKU with a manual row for that month is left alone: the daily job
 * never replaces manual edits, only the explicit refresh does. SKUs with no row are gap-fill work.
 */
export function dailyRefreshWork(
  today: string,
  closeDate: string | null | undefined,
  skus: string[],
  rows: CostPoint[],
): { periodMonth: string; sku: string }[] {
  const months = autoRefreshMonths(today, closeDate);
  const since = wibDayStart(today);
  const manual = new Set<string>();
  const fresh = new Set<string>();
  const accurate = new Set<string>();
  for (const row of rows) {
    const key = `${monthStart(row.periodMonth)}|${row.sku}`;
    if (row.source === "manual") manual.add(key);
    else {
      accurate.add(key);
      if (Date.parse(row.fetchedAt) >= since) fresh.add(key);
    }
  }
  const work: { periodMonth: string; sku: string }[] = [];
  for (const periodMonth of months) {
    for (const sku of skus) {
      const key = `${periodMonth}|${sku}`;
      if (manual.has(key) || !accurate.has(key) || fresh.has(key)) continue;
      work.push({ periodMonth, sku });
    }
  }
  return work;
}

/** Turns the Accurate readings into the preview summary and the rows an apply would write. */
export function buildRefreshPlan(
  month: string,
  asked: number,
  errors: number,
  readings: HppReading[],
  existing: CostPoint[],
): { summary: HppSummary; writes: HppWrite[] } {
  const target = monthStart(month);
  const bySku = new Map<string, { manual?: CostPoint; accurate?: CostPoint }>();
  for (const row of existing) {
    if (monthStart(row.periodMonth) !== target || !Number.isFinite(row.unitCost)) continue;
    if (row.source !== "manual" && !(row.unitCost > 0)) continue;
    const entry = bySku.get(row.sku) ?? {};
    if (row.source === "manual") entry.manual = row;
    else entry.accurate = row;
    bySku.set(row.sku, entry);
  }
  const writes: HppWrite[] = [];
  const manualRows: HppManualRow[] = [];
  const changes: HppChangeRow[] = [];
  let read = 0;
  let notFound = 0;
  let changed = 0;
  let added = 0;
  let unchanged = 0;
  let manualReplaced = 0;
  let totalBefore = 0;
  let totalAfter = 0;
  for (const reading of readings) {
    if (!reading.found || reading.unitCost == null || !Number.isFinite(reading.unitCost) || !(reading.unitCost > 0)) {
      notFound += 1;
      continue;
    }
    read += 1;
    const have = bySku.get(reading.sku) ?? {};
    const current = have.manual ?? have.accurate ?? null;
    const before = current ? current.unitCost : null;
    const after = reading.unitCost;
    totalBefore += before ?? 0;
    totalAfter += after;
    const differs = before == null || Math.abs(before - after) > 0.005;
    if (before == null) added += 1;
    else if (differs) changed += 1;
    else unchanged += 1;
    if (have.manual) {
      manualReplaced += 1;
      manualRows.push({ sku: reading.sku, manual: have.manual.unitCost, accurate: after });
    }
    if (differs) changes.push({ sku: reading.sku, before, after, source: current ? current.source : null });
    if (differs || have.manual) writes.push({ sku: reading.sku, itemId: reading.itemId, unitCost: after, before, beforeSource: current ? current.source : null });
  }
  changes.sort((a, b) => Math.abs(b.after - (b.before ?? 0)) - Math.abs(a.after - (a.before ?? 0)));
  manualRows.sort((a, b) => Math.abs(b.accurate - b.manual) - Math.abs(a.accurate - a.manual));
  return {
    writes,
    summary: {
      month: target,
      skus: asked,
      read,
      notFound,
      errors,
      changed: changed + added,
      added,
      unchanged,
      manualReplaced,
      toWrite: writes.length,
      totalBefore: money(totalBefore),
      totalAfter: money(totalAfter),
      manualRows: manualRows.slice(0, MANUAL_ROWS_SHOWN),
      topChanges: changes.slice(0, TOP_CHANGES_SHOWN),
      appliedAt: null,
      appliedBy: null,
      written: 0,
      skippedNewManual: 0,
    },
  };
}

/** Manual rows saved after the preview was read were not shown to the user, so apply leaves those SKUs alone. */
export function manualSavedAfter(existing: CostPoint[], month: string, since: string): Set<string> {
  const target = monthStart(month);
  const cut = Date.parse(since);
  const skus = new Set<string>();
  for (const row of existing) {
    if (row.source === "manual" && monthStart(row.periodMonth) === target && Date.parse(row.fetchedAt) > cut) skus.add(row.sku);
  }
  return skus;
}
