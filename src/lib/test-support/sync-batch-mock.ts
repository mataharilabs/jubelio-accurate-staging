import { vi } from "vitest";
import type { SyncWrite } from "@/lib/db/store";
import type { SyncBatch } from "@/lib/db/types";

/** AJ-43 test double for the incremental batch API (beginSyncBatch / recordSyncItem / finishSyncBatch). Counters behave like the real stores. */
export function syncBatchMock(options: { failItemSaves?: (item: SyncWrite) => boolean } = {}) {
  const saved: SyncWrite[] = [];
  const beginSyncBatch = vi.fn(async (by: string, orderCount: number): Promise<SyncBatch> => ({
    id: "batch", createdAt: "2026-12-14T00:00:00.000Z", createdBy: by, orderCount, successCount: 0, failCount: 0, totalNilai: 0, revenue: 0, note: "Berjalan",
  }));
  const recordSyncItem = vi.fn(async (batch: SyncBatch, _by: string, item: SyncWrite) => {
    if (options.failItemSaves?.(item)) throw new Error("db putus");
    saved.push(item);
    if (item.status === "berhasil") batch.successCount += 1;
    else batch.failCount += 1;
  });
  const finishSyncBatch = vi.fn(async (batch: SyncBatch, note: string) => {
    batch.note = note;
    batch.orderCount = Math.max(batch.orderCount, batch.successCount + batch.failCount);
    return batch;
  });
  return { beginSyncBatch, recordSyncItem, finishSyncBatch, saved };
}
