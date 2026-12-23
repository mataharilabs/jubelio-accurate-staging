import { clampPageSize } from "@/lib/page-size";
import { isOpenJob } from "@/lib/sync-jobs/view";
import type { SyncJob } from "@/lib/sync-jobs/store";

export type SyncJobsQuery =
  | { kind: "latest"; limit: number }
  | { kind: "page"; page: number; pageSize: number }
  | { kind: "recent"; limit: number };

/** Pesanan asks for the newest job only. The full jobs page asks for a page. Default stays the old recent list. */
export function parseSyncJobsQuery(params: URLSearchParams): SyncJobsQuery {
  if (params.has("page") || params.has("pageSize")) {
    return {
      kind: "page",
      page: Math.max(0, Number(params.get("page") ?? 0) || 0),
      pageSize: clampPageSize(params.get("pageSize"), 25),
    };
  }
  if (params.has("limit")) {
    const limit = Math.min(10, Math.max(1, Number(params.get("limit") ?? 1) || 1));
    return { kind: "latest", limit };
  }
  return { kind: "recent", limit: 10 };
}

export function otherActiveJobCount(openCount: number, shown: Pick<SyncJob, "status">[]): number {
  const shownOpen = shown.filter(isOpenJob).length;
  return Math.max(0, openCount - shownOpen);
}

export function otherActiveJobsHint(count: number): string | null {
  if (count <= 0) return null;
  return count === 1 ? "Masih ada 1 job aktif lain" : `Masih ada ${count} job aktif lain`;
}

export function openJobsDropped(before: number, after: number): boolean {
  return after < before;
}
