import { after, NextResponse } from "next/server";
import { recordAudit } from "@/lib/access/store";
import { fail, requirePermission } from "@/lib/http";
import { checkSyncSelection } from "@/lib/sync-service";
import { getSyncJobStore } from "@/lib/sync-jobs/store";
import { runSyncWorker } from "@/lib/sync-jobs/worker";

// AJ-43: Sync now runs in the background. This route only checks the selection (no Accurate call), queues a job
// and returns at once; the first worker round runs in after() within this invocation's maxDuration. The Vercel
// cron (/api/cron/sync-jobs) and the status poll continue it. Closing the page or losing internet does not stop it.
export const maxDuration = 300;

export async function POST(request: Request) {
  try {
    const session = await requirePermission("sync.execute");
    const body = (await request.json()) as { nos?: string[]; confirmVoid?: boolean };
    const nos = [...new Set((body.nos ?? []).filter((no) => typeof no === "string" && no))];
    const confirmVoid = body.confirmVoid === true;
    // Same rules as before (tutup buku, Retur Case, hapus/retur confirmation, ACCURATE_SALES_PUSH, Accurate connected).
    const checked = await checkSyncSelection(nos, session.email, { confirmVoid });
    const items = checked.actionable.map((row) => ({ noPesanan: row.item.row.noPesanan, plannedAction: row.intent.label }));
    const jobs = getSyncJobStore();
    const { jobId, accepted } = await jobs.enqueue(session.email, items, confirmVoid);
    const acceptedSet = new Set(accepted);
    const alreadyQueued = items.map((item) => item.noPesanan).filter((no) => !acceptedSet.has(no));
    const actionable = new Set(items.map((item) => item.noPesanan));
    const notSent = nos.filter((no) => !actionable.has(no));
    await recordAudit({
      actorEmail: session.email,
      action: "sync.enqueue",
      entity: "sync_job",
      entityId: jobId,
      before: null,
      after: { requested: nos.length, accepted: accepted.length, alreadyQueued: alreadyQueued.length, notSent: notSent.length, confirmVoid },
    });
    if (jobId) after(runSyncWorker().then(() => undefined).catch((error: unknown) => console.error("sync worker (enqueue)", error)));
    return NextResponse.json({ jobId, accepted, alreadyQueued, notSent });
  } catch (error) {
    return fail(error);
  }
}
