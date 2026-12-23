import { describe, expect, it } from "vitest";
import { otherActiveJobCount, otherActiveJobsHint, openJobsDropped, parseSyncJobsQuery } from "@/lib/sync-jobs/query";
import { pollDelayMs } from "@/lib/sync-jobs/view";
import { MemorySyncJobs } from "@/lib/sync-jobs/store";

describe("sync jobs query", () => {
  it("asks the Pesanan page for one newest job and paginates the full list", () => {
    expect(parseSyncJobsQuery(new URLSearchParams("limit=1"))).toEqual({ kind: "latest", limit: 1 });
    expect(parseSyncJobsQuery(new URLSearchParams("page=2&pageSize=25"))).toEqual({ kind: "page", page: 2, pageSize: 25 });
    expect(parseSyncJobsQuery(new URLSearchParams())).toEqual({ kind: "recent", limit: 10 });
  });

  it("counts other active jobs that are not on the preview", () => {
    expect(otherActiveJobCount(2, [{ status: "running" }])).toBe(1);
    expect(otherActiveJobCount(2, [{ status: "done" }])).toBe(2);
    expect(otherActiveJobsHint(1)).toBe("Masih ada 1 job aktif lain");
    expect(otherActiveJobsHint(0)).toBeNull();
    expect(openJobsDropped(2, 1)).toBe(true);
    expect(pollDelayMs([{ status: "done" }], 1)).toBe(4_000);
  });

  it("pages jobs newest first and only returns items for that page", async () => {
    let clock = Date.parse("2026-12-20T00:00:00.000Z");
    const store = new MemorySyncJobs(() => clock);
    await store.enqueue("a", [{ noPesanan: "SO-1", plannedAction: "Buat penjualan" }], false);
    clock += 1000;
    await store.enqueue("a", [{ noPesanan: "SO-2", plannedAction: "Buat penjualan" }], false);
    clock += 1000;
    await store.enqueue("a", [{ noPesanan: "SO-3", plannedAction: "Buat penjualan" }], false);
    const latest = await store.recent(1);
    expect(latest.jobs).toHaveLength(1);
    expect(latest.items.map((item) => item.noPesanan)).toEqual(["SO-3"]);
    const page = await store.listPage(1, 1);
    expect(page.total).toBe(3);
    expect(page.jobs).toHaveLength(1);
    expect(page.items.map((item) => item.noPesanan)).toEqual(["SO-2"]);
    expect(await store.openCount()).toBe(3);
  });
});
