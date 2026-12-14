import { recordAudit } from "@/lib/access/store";
import { getStore } from "@/lib/db";
import type { DataStore } from "@/lib/db/store";
import type { SyncBatch } from "@/lib/db/types";
import { AppError } from "@/lib/errors";
import { executeSync } from "@/lib/sync-service";
import { getSyncJobStore, type SyncJob, type SyncJobStore } from "@/lib/sync-jobs/store";

/**
 * AJ-43 background worker for "Sync ke Accurate".
 * One invocation (enqueue route after(), the Vercel cron, or the status poll) claims the oldest open job with a
 * free lease, pushes its orders in chunks through executeSync (each order saved right after its Accurate call),
 * renews the lease before every order, and stops before its time budget is gone. The next invocation continues.
 */

/** Whole invocation. The routes allow 300 s (maxDuration); this leaves room for one slow order and the release. */
export const WORKER_BUDGET_MS = 220_000;
/** Do not start a chunk (or an order) with less than this left. */
export const MIN_START_MS = 30_000;
/** A killed invocation stops renewing; another worker may take the job after this. Longer than one slow order. */
export const LEASE_SECONDS = 90;
export const CHUNK_SIZE = 5;
/** An order that was started this many times without a result is marked gagal (check Accurate, then re-sync). */
export const MAX_ITEM_ATTEMPTS = 3;
export const NOT_IN_QUEUE_NOTE = "Tidak diproses: pesanan sudah tidak ada di antrean Sinkron (sudah tersinkron, diabaikan, atau tidak dikirim ke Accurate).";

/** Invocations a job may use before its leftovers are failed, so a permanent error cannot retry forever. */
export function maxInvocations(total: number): number {
  return 5 + Math.ceil(Math.max(total, 0) / 10);
}

export type WorkerDeps = {
  jobs: SyncJobStore;
  data: Pick<DataStore, "beginSyncBatch" | "loadSyncBatch" | "finishSyncBatch">;
  execute: typeof executeSync;
  audit: (entry: Parameters<typeof recordAudit>[0]) => Promise<void>;
  now: () => number;
  token: string;
};

export type JobOutcome = "done" | "more" | "lease-lost" | "error";
export type WorkerReport = { jobs: { id: string; outcome: JobOutcome; processed: number }[] };

export async function runSyncWorker(overrides: Partial<WorkerDeps> = {}, budgetMs = WORKER_BUDGET_MS): Promise<WorkerReport> {
  const deps: WorkerDeps = {
    jobs: overrides.jobs ?? getSyncJobStore(),
    data: overrides.data ?? await getStore(),
    execute: overrides.execute ?? executeSync,
    audit: overrides.audit ?? (async (entry) => { await recordAudit(entry); }),
    now: overrides.now ?? Date.now,
    token: overrides.token ?? crypto.randomUUID(),
  };
  const deadline = deps.now() + budgetMs;
  const report: WorkerReport = { jobs: [] };
  while (deadline - deps.now() >= MIN_START_MS) {
    const job = await deps.jobs.claim(deps.token, LEASE_SECONDS, MAX_ITEM_ATTEMPTS);
    if (!job) break;
    const result = await runJob(deps, job, deadline);
    report.jobs.push({ id: job.id, ...result });
    if (result.outcome !== "done") break;
  }
  return report;
}

async function runJob(deps: WorkerDeps, job: SyncJob, deadline: number): Promise<{ outcome: JobOutcome; processed: number }> {
  const { jobs, token } = deps;
  let processed = 0;
  try {
    let batch: SyncBatch | null = job.batchId ? await deps.data.loadSyncBatch(job.batchId) : null;
    if (!batch) {
      batch = await deps.data.beginSyncBatch(job.createdBy, job.total);
      if (!(await jobs.setBatch(job.id, token, batch.id))) return { outcome: "lease-lost", processed };
    }
    if (job.invocations > maxInvocations(job.total)) {
      await failLeftovers(deps, job, `Job dihentikan setelah ${job.invocations - 1} kali dilanjutkan. Sync ulang pesanan ini dari halaman Sinkron.`);
      return { outcome: await finishJob(deps, job, batch), processed };
    }
    for (;;) {
      const left = deadline - deps.now();
      if (left < MIN_START_MS) {
        await jobs.release(job.id, token, "running");
        return { outcome: "more", processed };
      }
      const items = await jobs.queuedItems(job.id, CHUNK_SIZE);
      if (!items.length) return { outcome: await finishJob(deps, job, batch), processed };
      if (!(await jobs.renew(job.id, token, LEASE_SECONDS))) return { outcome: "lease-lost", processed };
      const nos = items.map((item) => item.noPesanan);
      const handled = new Set<string>();
      let lost = false;
      try {
        const result = await deps.execute(nos, job.createdBy, {
          confirmVoid: job.confirmVoid,
          batch,
          now: deps.now,
          budgetMs: Math.max(1, left - MIN_START_MS),
          beforeOrder: async (no) => {
            if (deadline - deps.now() < MIN_START_MS / 2) return false;
            if (!(await jobs.renew(job.id, token, LEASE_SECONDS)) || !(await jobs.markItem(job.id, token, no, { status: "running" }))) {
              lost = true;
              return false;
            }
            return true;
          },
          onItem: async (write) => {
            handled.add(write.noPesanan);
            processed += 1;
            await jobs.markItem(job.id, token, write.noPesanan, {
              status: write.status,
              action: write.action,
              accurateId: write.accurateId,
              accurateNumber: write.accurateNumber,
              error: write.error,
              note: write.note ?? null,
            });
          },
        });
        if (lost) return { outcome: "lease-lost", processed };
        const remaining = new Set(result.remaining);
        for (const no of nos) {
          if (handled.has(no) || remaining.has(no)) continue;
          await jobs.markItem(job.id, token, no, { status: "dilewati", note: NOT_IN_QUEUE_NOTE });
        }
        if (remaining.size) {
          // Out of time (or nothing could start): those orders were never started and are still queued.
          // Hand the job to the next invocation instead of spinning here.
          await jobs.release(job.id, token, "running");
          return { outcome: "more", processed };
        }
      } catch (error) {
        if (!(error instanceof AppError)) throw error;
        // A rule that refuses the whole chunk before any Accurate call (not in queue, not confirmed, push disabled...).
        const skip = /tidak ada di antrian/i.test(error.message);
        for (const no of nos) {
          if (handled.has(no)) continue;
          await jobs.markItem(job.id, token, no, skip ? { status: "dilewati", note: NOT_IN_QUEUE_NOTE } : { status: "gagal", error: error.message });
        }
      }
    }
  } catch (error) {
    // Unexpected (Accurate or the database is down). Orders stay queued, a started one goes back to queued at the
    // next claim (and counts an attempt). The cron or the next poll retries.
    const message = error instanceof Error ? error.message.slice(0, 300) : "Gagal.";
    console.error("sync worker", job.id, message);
    await jobs.release(job.id, token, "running", `Terhenti sementara: ${message}. Dilanjutkan otomatis.`).catch(() => false);
    return { outcome: "error", processed };
  }
}

async function failLeftovers(deps: WorkerDeps, job: SyncJob, message: string) {
  for (;;) {
    const items = await deps.jobs.queuedItems(job.id, 100);
    if (!items.length) return;
    for (const item of items) await deps.jobs.markItem(job.id, deps.token, item.noPesanan, { status: "gagal", error: message });
  }
}

async function finishJob(deps: WorkerDeps, job: SyncJob, batch: SyncBatch): Promise<JobOutcome> {
  const fresh = (await deps.jobs.get(job.id)) ?? job;
  const note = fresh.failCount ? "Sebagian gagal" : "Selesai";
  await deps.data.finishSyncBatch(batch, note).catch((error: unknown) => console.error("finishSyncBatch gagal", error));
  if (!(await deps.jobs.release(job.id, deps.token, "done"))) return "lease-lost";
  await deps.audit({
    actorEmail: job.createdBy,
    action: "sync.execute",
    entity: "sync_batch",
    entityId: batch.id,
    before: null,
    after: { jobId: job.id, count: fresh.total, success: fresh.successCount, failed: fresh.failCount, skipped: fresh.skippedCount, background: true },
  }).catch((error: unknown) => console.error("audit sync job gagal", error));
  return "done";
}
