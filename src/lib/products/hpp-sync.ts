import { publishNotice, recordAudit } from "@/lib/access/store";
import { accurateApiConfigured, accurateApiEnv, fetchNearestCost, openAccurateHost } from "@/lib/accurate/api-token";
import { AppError } from "@/lib/errors";
import { accurateTransDate, decodePending, encodePending, syncWork } from "@/lib/products/cost";
import { applyHppMultiplier, resolveSkuMap, usableAccurateCost } from "@/lib/products/sku-sync-map";
import { loadSkuSyncMapIndex } from "@/lib/products/sku-sync-map-store";
import {
  autoRefreshMonths,
  buildRefreshPlan,
  checkRefreshMonth,
  dailyRefreshDone,
  dailyRefreshWork,
  isMonthClosed,
  manualSavedAfter,
  PREVIEW_TTL_MS,
  type HppReading,
} from "@/lib/products/hpp-refresh";
import {
  getHppRun,
  latestHppRun,
  listHppRuns,
  listCostCoverage,
  listCostRows,
  listProducts,
  recordAccurateCost,
  saveHppRun,
  writeAccurateCosts,
  wibDay,
  type HppRun,
} from "@/lib/products/service";

const LEASE_MS = 45_000;
const CHUNK = 25;
export const NO_GAPS = "Snapshot bulan ini sudah lengkap.";

/** Tutup buku, from the same setting the sync queue uses (ppnReportDate). Empty means nothing is closed. */
export async function hppCloseDate(): Promise<string> {
  const { getStore } = await import("@/lib/db");
  const settings = await (await getStore()).getSettings();
  return String(settings.ppnReportDate ?? "").slice(0, 10);
}

async function queueFor(asked: "cron" | "gaps" | "refresh", now = new Date()): Promise<{ pending: string[]; months: string[] }> {
  const today = wibDay(now);
  const closeDate = await hppCloseDate();
  // A closed month is never read again, so the "refresh this month" button falls back to filling gaps.
  const mode = asked === "refresh" && isMonthClosed(today, closeDate) ? "gaps" : asked;
  const products = (await listProducts()).filter((row) => row.active);
  const covered = await listCostCoverage();
  const work = syncWork(today, products.map((row) => ({ sku: row.sku, accurateFound: row.accurateFound })), covered, mode);
  if (mode === "cron" && !dailyRefreshDone(await listHppRuns(20), today)) {
    // AJ-40: last month and this month are read again once a day until tutup buku. Manual rows stay.
    const seen = new Set(work.map(encodePending));
    const rows = await listCostRows(autoRefreshMonths(today, closeDate));
    for (const item of dailyRefreshWork(today, closeDate, products.map((row) => row.sku), rows)) {
      if (!seen.has(encodePending(item))) work.push(item);
    }
  }
  const months = [...new Set(work.map((row) => row.periodMonth))];
  return { pending: work.map(encodePending), months };
}

export async function hppSyncNeeded(now = new Date()): Promise<boolean> {
  return (await planHppContinue(now.getTime())) === "resume";
}

/** A running HPP step with a fresh lease is busy. Gaps, including a run already queued, are resume. */
export async function planHppContinue(now = Date.now()): Promise<"idle" | "busy" | "resume"> {
  if (!accurateApiConfigured()) return "idle";
  const current = await latestHppRun();
  if (current?.status === "running") {
    if (current.leaseUntil && Date.parse(current.leaseUntil) > now && current.pendingSkus.length) return "busy";
    return current.pendingSkus.length ? "resume" : "idle";
  }
  const queued = await queueFor("cron", new Date(now));
  return queued.pending.length ? "resume" : "idle";
}

export async function beginHppSync(trigger: "manual" | "cron", by: string | null, options: { refreshAll?: boolean } = {}): Promise<HppRun> {
  const current = await latestHppRun();
  if (current?.status === "running" && current.leaseUntil && Date.parse(current.leaseUntil) > Date.now()) return current;
  const mode = trigger === "manual" && options.refreshAll ? "refresh" : trigger === "manual" ? "gaps" : "cron";
  const resuming = current?.status === "running" ? current : null;
  const queued = resuming
    ? { pending: resuming.pendingSkus, months: resuming.months }
    : await queueFor(mode);
  const run: HppRun = {
    id: current?.status === "running" ? current.id : crypto.randomUUID(),
    status: "running",
    trigger,
    startedBy: by,
    startedAt: current?.status === "running" ? current.startedAt : new Date().toISOString(),
    finishedAt: null,
    skuCount: current?.status === "running" ? current.skuCount : queued.pending.length,
    okCount: current?.status === "running" ? current.okCount : 0,
    notFoundCount: current?.status === "running" ? current.notFoundCount : 0,
    errorCount: current?.status === "running" ? current.errorCount : 0,
    error: queued.pending.length ? null : NO_GAPS,
    pendingSkus: queued.pending,
    months: queued.months,
    leaseToken: null,
    leaseUntil: null,
    mode: resuming ? resuming.mode : mode,
    targetMonth: resuming ? resuming.targetMonth : null,
    summary: resuming ? resuming.summary : null,
    readings: resuming ? resuming.readings : [],
    writes: resuming ? resuming.writes : [],
  };
  if (!queued.pending.length) {
    run.status = "done";
    run.finishedAt = new Date().toISOString();
    await saveHppRun(run);
    return run;
  }
  if (!accurateApiConfigured()) {
    run.status = "failed";
    run.error = "Accurate belum terhubung.";
    run.finishedAt = new Date().toISOString();
    run.pendingSkus = [];
    await saveHppRun(run);
    return run;
  }
  await saveHppRun(run);
  return run;
}

/**
 * AJ-40. Starts a read-only preview of one month: every active SKU is asked from Accurate and the
 * answers are kept on the run. Nothing is written to product_costs until applyHppPreview.
 */
export async function beginHppPreview(rawMonth: unknown, by: string | null, now = new Date()): Promise<HppRun> {
  const month = checkRefreshMonth(rawMonth, wibDay(now), await hppCloseDate());
  if (!accurateApiConfigured()) throw new AppError("Accurate belum terhubung.");
  const current = await latestHppRun();
  if (current?.status === "running" && current.pendingSkus.length) {
    throw new AppError(current.mode === "preview" ? "Pratinjau HPP lain masih berjalan. Tunggu sampai selesai." : "Sync HPP lain masih berjalan. Coba lagi setelah selesai.");
  }
  const skus = (await listProducts()).filter((row) => row.active).map((row) => row.sku);
  if (!skus.length) throw new AppError("Belum ada produk aktif.");
  const run: HppRun = {
    id: crypto.randomUUID(),
    status: "running",
    trigger: "manual",
    startedBy: by,
    startedAt: now.toISOString(),
    finishedAt: null,
    skuCount: skus.length,
    okCount: 0,
    notFoundCount: 0,
    errorCount: 0,
    error: null,
    pendingSkus: skus.map((sku) => encodePending({ periodMonth: month, sku })),
    months: [month],
    leaseToken: null,
    leaseUntil: null,
    mode: "preview",
    targetMonth: month,
    summary: null,
    readings: [],
    writes: [],
  };
  await saveHppRun(run);
  return run;
}

/**
 * AJ-40. Writes a finished preview: Accurate values replace the month's snapshot, manual rows included.
 * The old manual values stay in the run summary and the audit log. Manual rows saved after the preview
 * was read are skipped, because the user never saw them. Closed months are refused again here.
 */
export async function applyHppPreview(runId: string, by: string | null, now = new Date()): Promise<HppRun> {
  const run = await getHppRun(runId);
  if (!run || run.mode !== "preview" || !run.targetMonth) throw new AppError("Pratinjau tidak ditemukan.", 404);
  if (run.status !== "done" || !run.summary) throw new AppError("Pratinjau belum selesai dibaca dari Accurate.");
  if (run.summary.appliedAt) throw new AppError("Pratinjau ini sudah diterapkan.");
  const finished = Date.parse(run.finishedAt ?? run.startedAt);
  if (now.getTime() - finished > PREVIEW_TTL_MS) throw new AppError("Pratinjau sudah lebih dari 6 jam. Baca ulang dari Accurate supaya angkanya terbaru.");
  const month = checkRefreshMonth(run.targetMonth, wibDay(now), await hppCloseDate());
  const existing = await listCostRows([month]);
  const newer = manualSavedAfter(existing, month, run.finishedAt ?? run.startedAt);
  const rows = run.writes.filter((row) => !newer.has(row.sku));
  const written = await writeAccurateCosts(rows, run.id, month);
  run.summary = {
    ...run.summary,
    appliedAt: now.toISOString(),
    appliedBy: by,
    written,
    skippedNewManual: run.writes.length - rows.length,
  };
  await saveHppRun(run);
  await recordAudit({
    actorEmail: by ?? "sistem",
    action: "hpp.refresh",
    entity: "product_costs",
    entityId: month,
    before: { totalBefore: run.summary.totalBefore, manualRows: run.summary.manualRows },
    after: { totalAfter: run.summary.totalAfter, written, skippedNewManual: run.summary.skippedNewManual, runId: run.id },
  });
  return run;
}

export async function advanceHppSync(budgetMs = 250_000, fetchImpl: typeof fetch = fetch): Promise<{ run: HppRun; busy: boolean }> {
  const token = crypto.randomUUID();
  let run = await latestHppRun();
  if (!run || run.status !== "running") run = await beginHppSync("cron", null);
  if (run.status !== "running") {
    if (run.error && run.error !== NO_GAPS) {
      await publishNotice({ kind: "hpp", title: "Sync HPP", body: run.error, data: { runId: run.id } });
    }
    return { run, busy: false };
  }
  if (run.leaseUntil && Date.parse(run.leaseUntil) > Date.now() && run.leaseToken && run.leaseToken !== token) return { run, busy: true };
  if (!accurateApiConfigured()) {
    run.status = "failed";
    run.error = "Accurate belum terhubung.";
    run.finishedAt = new Date().toISOString();
    await saveHppRun(run);
    return { run, busy: false };
  }
  run.leaseToken = token;
  run.leaseUntil = new Date(Date.now() + LEASE_MS).toISOString();
  await saveHppRun(run);
  const deadline = Date.now() + budgetMs;
  try {
    const env = accurateApiEnv();
    const host = await openAccurateHost(fetchImpl, env.token, env.signatureKey);
    const skuMaps = await loadSkuSyncMapIndex();
    while (run.pendingSkus.length && Date.now() < deadline) {
      const slice = run.pendingSkus.slice(0, CHUNK);
      run.pendingSkus = run.pendingSkus.slice(slice.length);
      for (const encoded of slice) {
        const item = decodePending(encoded);
        if (!item) continue;
        try {
          const mapped = resolveSkuMap(item.sku, skuMaps);
          const cost = await fetchNearestCost(fetchImpl, host, env.token, env.signatureKey, mapped.costSourceSku, accurateTransDate(item.periodMonth));
          const rawCost = usableAccurateCost(cost.unitCost) ? cost.unitCost : null;
          const unitCost = rawCost == null ? null : applyHppMultiplier(rawCost, mapped.hppUnitMultiplier);
          const found = cost.found && usableAccurateCost(unitCost);
          if (run.mode === "preview") {
            // Preview only remembers the answer. product_costs and products stay as they are.
            run.readings.push({ sku: item.sku, itemId: cost.itemId, found, unitCost: found ? unitCost : null });
          } else {
            await recordAccurateCost(item.sku, found ? unitCost! : 0, run.id, found, cost.itemId, item.periodMonth, { keepManual: run.mode === "cron", itemFound: cost.found });
          }
          if (found) run.okCount += 1;
          else run.notFoundCount += 1;
        } catch (error) {
          run.errorCount += 1;
          run.error = error instanceof Error ? error.message : "Gagal membaca HPP.";
        }
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      run.leaseUntil = new Date(Date.now() + LEASE_MS).toISOString();
      await saveHppRun(run);
    }
    if (!run.pendingSkus.length) {
      if (run.mode === "preview" && run.targetMonth) {
        const plan = buildRefreshPlan(run.targetMonth, run.skuCount, run.errorCount, run.readings as HppReading[], await listCostRows([run.targetMonth]));
        run.summary = plan.summary;
        run.writes = plan.writes;
        run.readings = [];
      }
      run.status = "done";
      run.finishedAt = new Date().toISOString();
      run.error = run.errorCount ? run.error : null;
    }
  } catch (error) {
    run.status = "failed";
    run.error = error instanceof AppError ? error.message : "Accurate belum terhubung.";
    run.finishedAt = new Date().toISOString();
  } finally {
    run.leaseToken = null;
    run.leaseUntil = null;
    await saveHppRun(run);
    if (run.status !== "running") {
      const preview = run.mode === "preview" && run.summary;
      const body = run.status === "done"
        ? preview
          ? `HPP ${run.summary!.month.slice(0, 7)}: ${run.summary!.changed} berubah, ${run.summary!.manualReplaced} HPP manual akan diganti. Belum ada yang ditulis, buka Produk untuk menerapkan.`
          : `${run.okCount} HPP diperbarui, ${run.notFoundCount} tidak ada di Accurate, ${run.errorCount} gagal.`
        : (run.error || "Sync HPP gagal.");
      const title = run.status !== "done" ? "Sync HPP gagal" : preview ? "Pratinjau HPP siap" : "Sync HPP selesai";
      await publishNotice({ kind: "hpp", title, body, data: { runId: run.id } });
    }
  }
  return { run, busy: false };
}
