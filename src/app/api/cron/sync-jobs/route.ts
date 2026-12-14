import { after, NextResponse } from "next/server";
import { getSyncJobStore } from "@/lib/sync-jobs/store";
import { runSyncWorker } from "@/lib/sync-jobs/worker";

// AJ-43: safety net for background sync jobs. Vercel cron calls this every minute with
// "Authorization: Bearer <CRON_SECRET>". Not public: anything else gets 401. When no open job has a free
// lease it returns at once without touching Accurate.
export const maxDuration = 300;

function authorized(request: Request): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return false;
  const header = request.headers.get("authorization") ?? "";
  return header === `Bearer ${secret}`;
}

export async function GET(request: Request) {
  if (!authorized(request)) return NextResponse.json({ error: "Cron tidak diizinkan." }, { status: 401 });
  try {
    if (!(await getSyncJobStore().hasClaimable())) return NextResponse.json({ status: "idle" });
  } catch (error) {
    console.error("sync jobs cron", error instanceof Error ? error.message : error);
    return NextResponse.json({ status: "unavailable" });
  }
  after(runSyncWorker().then(() => undefined).catch((error: unknown) => console.error("sync worker (cron)", error)));
  return NextResponse.json({ accepted: true });
}
