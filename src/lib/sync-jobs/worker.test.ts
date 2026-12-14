import { describe, expect, it, vi } from "vitest";
import type { SyncWrite } from "@/lib/db/store";
import type { SyncBatch } from "@/lib/db/types";
import { AppError } from "@/lib/errors";
import type { executeSync, ExecuteSyncOptions } from "@/lib/sync-service";
import { MemorySyncJobs } from "@/lib/sync-jobs/store";
import { LEASE_SECONDS, maxInvocations, MIN_START_MS, NOT_IN_QUEUE_NOTE, runSyncWorker, type WorkerDeps } from "@/lib/sync-jobs/worker";

// AJ-43 background worker. Offline: a fake executeSync with the same budget/beforeOrder/onItem contract.

const NOS = Array.from({ length: 25 }, (_, index) => `SO-${String(index + 1).padStart(3, "0")}`);
const ORDER_MS = 8_000;

type Outcome = "berhasil" | "gagal" | "missing";

function harness(options: { outcome?: (no: string) => Outcome; chunkError?: (nos: string[]) => Error | null } = {}) {
  let clock = Date.parse("2026-12-14T03:00:00.000Z");
  const now = () => clock;
  const advance = (ms: number) => { clock += ms; };
  const jobs = new MemorySyncJobs(now);
  const accurateCalls: string[] = [];
  const batches: SyncBatch[] = [];
  const data: WorkerDeps["data"] = {
    beginSyncBatch: vi.fn(async (by: string, orderCount: number) => {
      const batch: SyncBatch = { id: `batch-${batches.length + 1}`, createdAt: new Date(clock).toISOString(), createdBy: by, orderCount, successCount: 0, failCount: 0, totalNilai: 0, revenue: 0, note: "Berjalan" };
      batches.push(batch);
      return batch;
    }),
    loadSyncBatch: vi.fn(async (id: string) => batches.find((batch) => batch.id === id) ?? null),
    finishSyncBatch: vi.fn(async (batch: SyncBatch, note: string) => { batch.note = note; return batch; }),
  };
  const execute = vi.fn(async (nos: string[], _by: string, opts: ExecuteSyncOptions = {}) => {
    const error = options.chunkError?.(nos) ?? null;
    if (error) throw error;
    const started = now();
    const items: SyncWrite[] = [];
    const remaining: string[] = [];
    let stop = false;
    for (const no of nos) {
      const outcome = options.outcome?.(no) ?? "berhasil";
      if (outcome === "missing") continue; // not in the queue any more: executeSync leaves it out
      if (stop || (items.length > 0 && now() - started >= (opts.budgetMs ?? Infinity))) { remaining.push(no); continue; }
      if (opts.beforeOrder && !(await opts.beforeOrder(no))) { stop = true; remaining.push(no); continue; }
      accurateCalls.push(no);
      advance(ORDER_MS);
      const write: SyncWrite = {
        noPesanan: no, versionId: `v-${no}`, category: "Baru", action: "create", status: outcome, accurateId: outcome === "berhasil" ? `id-${no}` : null,
        accurateNumber: outcome === "berhasil" ? no : null, error: outcome === "gagal" ? "Accurate menolak" : null,
      };
      if (opts.batch) {
        if (outcome === "berhasil") opts.batch.successCount += 1;
        else opts.batch.failCount += 1;
      }
      items.push(write);
      if (opts.onItem) await opts.onItem(write);
    }
    return { batch: opts.batch as SyncBatch, items, remaining };
  }) as unknown as typeof executeSync;
  const audit = vi.fn(async () => undefined);
  const deps = (token: string): Partial<WorkerDeps> => ({ jobs, data, execute, audit, now, token });
  return { jobs, data, execute, audit, deps, advance, now, accurateCalls, batches };
}

function enqueueAll(jobs: MemorySyncJobs, nos = NOS, by = "gio@test") {
  return jobs.enqueue(by, nos.map((no) => ({ noPesanan: no, plannedAction: "Buat penjualan" })), false);
}

describe("AJ-43 enqueue", () => {
  it("queues the selection once and ignores a double click", async () => {
    const { jobs } = harness();
    const first = await enqueueAll(jobs, [...NOS, NOS[0]]);
    expect(first.jobId).toBeTruthy();
    expect(first.accepted).toEqual(NOS);
    const again = await enqueueAll(jobs);
    expect(again).toEqual({ jobId: null, accepted: [] });
    const overlap = await enqueueAll(jobs, ["SO-001", "SO-999"], "fitri@test");
    expect(overlap.accepted).toEqual(["SO-999"]);
    expect((await jobs.openNos()).sort()).toEqual([...NOS, "SO-999"].sort());
    expect(await jobs.hasClaimable()).toBe(true);
  });
});

describe("AJ-43 worker", () => {
  it("finishes 25 orders across several invocations, each order sent to Accurate once, one batch per job", async () => {
    const h = harness();
    const { jobId } = await enqueueAll(h.jobs);
    let invocations = 0;
    while (await h.jobs.hasClaimable()) {
      invocations += 1;
      const report = await runSyncWorker(h.deps(`worker-${invocations}`), 100_000);
      expect(report.jobs.length).toBeGreaterThan(0);
      h.advance(60_000); // next cron tick
      if (invocations > 10) throw new Error("did not finish");
    }
    expect(invocations).toBeGreaterThan(1);
    expect(h.accurateCalls).toEqual(NOS);
    const job = await h.jobs.get(jobId!);
    expect(job).toMatchObject({ status: "done", total: 25, doneCount: 25, successCount: 25, failCount: 0 });
    expect(h.data.beginSyncBatch).toHaveBeenCalledTimes(1);
    expect(h.data.finishSyncBatch).toHaveBeenCalledTimes(1);
    expect(h.batches[0]).toMatchObject({ successCount: 25, note: "Selesai" });
    expect(h.audit).toHaveBeenCalledTimes(1);
    expect(await h.jobs.openNos()).toEqual([]);
  });

  it("saves each order's job status right after it is processed (progress is visible mid-run)", async () => {
    const h = harness();
    const { jobId } = await enqueueAll(h.jobs, NOS.slice(0, 3));
    const seen: number[] = [];
    const record = h.jobs.markItem.bind(h.jobs);
    h.jobs.markItem = async (id, token, no, patch) => {
      const ok = await record(id, token, no, patch);
      if (patch.status === "berhasil") seen.push((await h.jobs.get(id))!.doneCount);
      return ok;
    };
    await runSyncWorker(h.deps("w"), 200_000);
    expect(seen).toEqual([1, 2, 3]);
    expect((await h.jobs.get(jobId!))!.status).toBe("done");
  });

  it("never lets two workers process the same job while the lease is live", async () => {
    const h = harness();
    await enqueueAll(h.jobs, NOS.slice(0, 10));
    const [a, b] = await Promise.all([runSyncWorker(h.deps("A"), 200_000), runSyncWorker(h.deps("B"), 200_000)]);
    expect([a.jobs.length, b.jobs.length].sort()).toEqual([0, 1]);
    expect(h.accurateCalls).toEqual(NOS.slice(0, 10));
  });

  it("a worker that holds no lease cannot write to the job", async () => {
    const h = harness();
    const { jobId } = await enqueueAll(h.jobs, NOS.slice(0, 2));
    const claimed = await h.jobs.claim("A", LEASE_SECONDS, 3);
    expect(claimed?.id).toBe(jobId);
    expect(await h.jobs.claim("B", LEASE_SECONDS, 3)).toBeNull();
    expect(await h.jobs.markItem(jobId!, "B", "SO-001", { status: "berhasil" })).toBe(false);
    expect(await h.jobs.renew(jobId!, "B", LEASE_SECONDS)).toBe(false);
    h.advance(LEASE_SECONDS * 1000 + 1);
    expect((await h.jobs.claim("B", LEASE_SECONDS, 3))?.id).toBe(jobId);
    expect(await h.jobs.markItem(jobId!, "A", "SO-001", { status: "berhasil" })).toBe(false);
  });

  it("picks up a stalled job (worker killed mid-order): the started order is re-queued and finished once", async () => {
    const h = harness();
    const { jobId } = await enqueueAll(h.jobs, NOS.slice(0, 3));
    await h.jobs.claim("dead", LEASE_SECONDS, 3);
    await h.jobs.markItem(jobId!, "dead", "SO-001", { status: "running" }); // killed during this order's Accurate call
    expect(await h.jobs.hasClaimable()).toBe(false);
    h.advance(LEASE_SECONDS * 1000 + 1);
    expect(await h.jobs.hasClaimable()).toBe(true);
    await runSyncWorker(h.deps("cron"), 200_000);
    const job = await h.jobs.get(jobId!);
    expect(job).toMatchObject({ status: "done", successCount: 3 });
    expect(h.accurateCalls).toEqual(["SO-001", "SO-002", "SO-003"]);
    const items = (await h.jobs.recent(5)).items.filter((item) => item.jobId === jobId);
    expect(items.find((item) => item.noPesanan === "SO-001")?.attempts).toBe(2);
  });

  it("fails an order that was started too many times without a result", async () => {
    const h = harness();
    const { jobId } = await enqueueAll(h.jobs, ["SO-001", "SO-002"]);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await h.jobs.claim(`dead-${attempt}`, LEASE_SECONDS, 3);
      await h.jobs.markItem(jobId!, `dead-${attempt}`, "SO-001", { status: "running" });
      h.advance(LEASE_SECONDS * 1000 + 1);
    }
    await runSyncWorker(h.deps("cron"), 200_000);
    const items = (await h.jobs.recent(5)).items;
    expect(items.find((item) => item.noPesanan === "SO-001")).toMatchObject({ status: "gagal" });
    expect(items.find((item) => item.noPesanan === "SO-001")?.error).toMatch(/tidak dibuat ganda/);
    expect(h.accurateCalls).toEqual(["SO-002"]);
    expect((await h.jobs.get(jobId!))!.status).toBe("done");
  });

  it("records partial failures per order and keeps going (gagal, refused chunk, no longer in queue)", async () => {
    const h = harness({
      outcome: (no) => (no === "SO-002" ? "gagal" : no === "SO-004" ? "missing" : "berhasil"),
      chunkError: (nos) => (nos.includes("SO-006") ? new AppError("2 pesanan belum dikonfirmasi, dianggap tidak berubah, atau tidak boleh disync (Status saja / Sama).") : null),
    });
    const { jobId } = await enqueueAll(h.jobs, NOS.slice(0, 10));
    await runSyncWorker(h.deps("w"), 200_000);
    const job = await h.jobs.get(jobId!);
    expect(job).toMatchObject({ status: "done", total: 10, doneCount: 10, successCount: 3, failCount: 6, skippedCount: 1 });
    const items = (await h.jobs.recent(5)).items;
    expect(items.find((item) => item.noPesanan === "SO-002")).toMatchObject({ status: "gagal", error: "Accurate menolak" });
    expect(items.find((item) => item.noPesanan === "SO-004")).toMatchObject({ status: "dilewati", note: NOT_IN_QUEUE_NOTE });
    expect(items.find((item) => item.noPesanan === "SO-007")?.error).toMatch(/belum dikonfirmasi/);
    expect(h.batches[0].note).toBe("Sebagian gagal");
  });

  it("an unexpected error leaves the orders queued for the next invocation", async () => {
    let down = true;
    const h = harness({ chunkError: () => (down ? new Error("Accurate tidak bisa dihubungi") : null) });
    const { jobId } = await enqueueAll(h.jobs, NOS.slice(0, 3));
    const first = await runSyncWorker(h.deps("w1"), 200_000);
    expect(first.jobs[0].outcome).toBe("error");
    expect(await h.jobs.get(jobId!)).toMatchObject({ status: "running", doneCount: 0, leaseUntil: null });
    expect((await h.jobs.get(jobId!))!.error).toMatch(/Dilanjutkan otomatis/);
    down = false;
    await runSyncWorker(h.deps("w2"), 200_000);
    expect(await h.jobs.get(jobId!)).toMatchObject({ status: "done", successCount: 3 });
  });

  it("stops retrying a job forever: leftovers fail after too many invocations", async () => {
    const h = harness({ chunkError: () => new Error("selalu gagal") });
    const { jobId } = await enqueueAll(h.jobs, NOS.slice(0, 2));
    for (let round = 0; round < maxInvocations(2) + 2; round += 1) await runSyncWorker(h.deps(`r-${round}`), 200_000);
    const job = await h.jobs.get(jobId!);
    expect(job).toMatchObject({ status: "done", failCount: 2 });
    expect(h.accurateCalls).toEqual([]);
  });

  it("does not start when less than the minimum time is left", async () => {
    const h = harness();
    await enqueueAll(h.jobs, NOS.slice(0, 2));
    const report = await runSyncWorker(h.deps("late"), MIN_START_MS - 1);
    expect(report.jobs).toEqual([]);
    expect(h.accurateCalls).toEqual([]);
  });
});
