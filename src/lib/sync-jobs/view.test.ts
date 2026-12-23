import { describe, expect, it } from "vitest";
import { enqueueMessage, jobProgressText, jobStatusLabel, newlyFinished, pollDelayMs } from "@/lib/sync-jobs/view";

describe("AJ-43 job texts", () => {
  it("shows X dari Y selesai with berhasil/gagal", () => {
    expect(jobProgressText({ total: 25, doneCount: 12, successCount: 11, failCount: 1, skippedCount: 0 })).toBe("12 dari 25 selesai · 11 berhasil · 1 gagal");
    expect(jobProgressText({ total: 3, doneCount: 3, successCount: 2, failCount: 0, skippedCount: 1 })).toBe("3 dari 3 selesai · 2 berhasil · 0 gagal · 1 dilewati");
  });

  it("labels a running job by its lease", () => {
    const now = Date.parse("2026-12-14T03:00:00.000Z");
    expect(jobStatusLabel({ status: "running", leaseUntil: "2026-12-14T03:01:00.000Z", failCount: 0 }, now)).toBe("Sedang diproses");
    expect(jobStatusLabel({ status: "running", leaseUntil: null, failCount: 0 }, now)).toBe("Menunggu giliran berikutnya");
    expect(jobStatusLabel({ status: "done", leaseUntil: null, failCount: 2 }, now)).toBe("Selesai, ada yang gagal");
  });

  it("polls fast only while a job is open and notices finished jobs", () => {
    expect(pollDelayMs([{ status: "running" }])).toBe(4_000);
    expect(pollDelayMs([{ status: "done" }])).toBe(30_000);
    expect(pollDelayMs([{ status: "done" }], 2)).toBe(4_000);
    expect(newlyFinished([{ id: "a", status: "running" }, { id: "b", status: "done" }], [{ id: "a", status: "done" }, { id: "b", status: "done" }])).toEqual(["a"]);
  });

  it("explains what was queued", () => {
    expect(enqueueMessage({ jobId: "j", accepted: ["a", "b"], alreadyQueued: ["c"], notSent: [] })).toMatch(/2 pesanan diproses di server.*1 pesanan sudah ada di job lain/);
    expect(enqueueMessage({ jobId: null, accepted: [], alreadyQueued: ["a"], notSent: [] })).toMatch(/sudah ada di job sync/);
  });
});
