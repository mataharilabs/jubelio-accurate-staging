import type { SyncJob, SyncJobItem, SyncJobItemStatus } from "@/lib/sync-jobs/store";

/** AJ-43: pure texts for the background sync jobs card on the Sinkron page. */

export type SyncJobsResponse = { jobs: SyncJob[]; items: SyncJobItem[]; openNos: string[]; openCount?: number; total?: number; page?: number; pageSize?: number; serverTime?: string };

export function isOpenJob(job: Pick<SyncJob, "status">): boolean {
  return job.status === "queued" || job.status === "running";
}

export function jobProgressText(job: Pick<SyncJob, "total" | "doneCount" | "successCount" | "failCount" | "skippedCount">): string {
  const parts = [`${job.doneCount} dari ${job.total} selesai`, `${job.successCount} berhasil`, `${job.failCount} gagal`];
  if (job.skippedCount) parts.push(`${job.skippedCount} dilewati`);
  return parts.join(" · ");
}

export function jobStatusLabel(job: Pick<SyncJob, "status" | "leaseUntil" | "failCount">, nowMs: number): string {
  if (job.status === "queued") return "Menunggu worker";
  if (job.status === "running") {
    const leased = job.leaseUntil ? Date.parse(job.leaseUntil) > nowMs : false;
    return leased ? "Sedang diproses" : "Menunggu giliran berikutnya";
  }
  if (job.status === "failed") return "Gagal";
  return job.failCount ? "Selesai, ada yang gagal" : "Selesai";
}

export const ITEM_STATUS_LABEL: Record<SyncJobItemStatus, string> = {
  queued: "Menunggu",
  running: "Diproses",
  berhasil: "Berhasil",
  gagal: "Gagal",
  dilewati: "Dilewati",
};

/** Poll fast while something is open, slowly otherwise. openCount covers jobs that are not on this page. */
export function pollDelayMs(jobs: Pick<SyncJob, "status">[], openCount?: number): number {
  if (typeof openCount === "number") return openCount > 0 ? 4_000 : 30_000;
  return jobs.some(isOpenJob) ? 4_000 : 30_000;
}

/** Jobs that were open in the previous poll and are finished now (the queue should reload). */
export function newlyFinished(before: Pick<SyncJob, "id" | "status">[], after: Pick<SyncJob, "id" | "status">[]): string[] {
  const wasOpen = new Set(before.filter(isOpenJob).map((job) => job.id));
  return after.filter((job) => wasOpen.has(job.id) && !isOpenJob(job)).map((job) => job.id);
}

export function enqueueMessage(result: { jobId: string | null; accepted: string[]; alreadyQueued: string[]; notSent: string[] }): string {
  if (!result.jobId) {
    return result.alreadyQueued.length
      ? `Semua pesanan yang dipilih sudah ada di job sync yang sedang berjalan. Tidak ada job baru.`
      : "Tidak ada pesanan yang bisa dikirim.";
  }
  const parts = [`Job sync dibuat: ${result.accepted.length} pesanan diproses di server (background). Halaman ini boleh ditutup; progres tampil di kartu Job sync.`];
  if (result.alreadyQueued.length) parts.push(`${result.alreadyQueued.length} pesanan sudah ada di job lain dan tidak dimasukkan lagi.`);
  if (result.notSent.length) parts.push(`${result.notSent.length} pesanan tidak dikirim (tutup buku / tidak dikirim ke Accurate).`);
  return parts.join(" ");
}
