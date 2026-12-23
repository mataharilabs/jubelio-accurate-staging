import { after, NextResponse } from "next/server";
import { fail, requirePermission } from "@/lib/http";
import { parseSyncJobsQuery } from "@/lib/sync-jobs/query";
import { getSyncJobStore } from "@/lib/sync-jobs/store";
import { runSyncWorker } from "@/lib/sync-jobs/worker";

// AJ-43: status of recent background sync jobs for the Sinkron page (polled every few seconds while a job is open).
// When an open job has no live lease (never started, or its worker died), this request also runs a worker round
// in after(), so an open Sinkron page keeps things moving between cron ticks. The lease prevents double work.
export const maxDuration = 300;

export async function GET(request: Request) {
  try {
    await requirePermission("sync.view");
    const query = parseSyncJobsQuery(new URL(request.url).searchParams);
    const jobs = getSyncJobStore();
    const listed = query.kind === "page"
      ? await jobs.listPage(query.page, query.pageSize)
      : { ...(await jobs.recent(query.limit)), total: undefined as number | undefined };
    const [openNos, claimable, openCount] = await Promise.all([jobs.openNos(), jobs.hasClaimable(), jobs.openCount()]);
    if (claimable) after(runSyncWorker().then(() => undefined).catch((error: unknown) => console.error("sync worker (poll)", error)));
    return NextResponse.json({
      jobs: listed.jobs,
      items: listed.items,
      total: listed.total,
      page: query.kind === "page" ? query.page : 0,
      pageSize: query.kind === "page" ? query.pageSize : listed.jobs.length,
      openNos,
      openCount,
      serverTime: new Date().toISOString(),
    });
  } catch (error) {
    return fail(error);
  }
}
