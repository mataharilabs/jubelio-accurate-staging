import { after, NextResponse } from "next/server";
import { fail, requirePermission } from "@/lib/http";
import { getSyncJobStore } from "@/lib/sync-jobs/store";
import { runSyncWorker } from "@/lib/sync-jobs/worker";

// AJ-43: status of recent background sync jobs for the Sinkron page (polled every few seconds while a job is open).
// When an open job has no live lease (never started, or its worker died), this request also runs a worker round
// in after(), so an open Sinkron page keeps things moving between cron ticks. The lease prevents double work.
export const maxDuration = 300;

export async function GET() {
  try {
    await requirePermission("sync.view");
    const jobs = getSyncJobStore();
    const [recent, openNos, claimable] = await Promise.all([jobs.recent(10), jobs.openNos(), jobs.hasClaimable()]);
    if (claimable) after(runSyncWorker().then(() => undefined).catch((error: unknown) => console.error("sync worker (poll)", error)));
    return NextResponse.json({ ...recent, openNos, serverTime: new Date().toISOString() });
  } catch (error) {
    return fail(error);
  }
}
