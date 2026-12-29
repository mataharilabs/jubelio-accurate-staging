import { NextResponse } from "next/server";
import { AppError } from "@/lib/errors";
import { fail, requirePermission } from "@/lib/http";
import { advanceHppSync, applyHppPreview, beginHppPreview, beginHppSync, hppCloseDate } from "@/lib/products/hpp-sync";
import { autoRefreshMonths, selectableMonths } from "@/lib/products/hpp-refresh";
import { listHppRuns, pageHppRuns, wibDay } from "@/lib/products/service";
import { parseListPage } from "@/lib/list-page";

export const maxDuration = 300;

export async function GET(request: Request) {
  try {
    await requirePermission("products.view");
    const url = new URL(request.url);
    if (url.searchParams.has("page") || url.searchParams.has("pageSize") || url.searchParams.has("limit")) {
      const paging = parseListPage(url.searchParams, 25);
      const page = await pageHppRuns(paging.page, paging.pageSize);
      return NextResponse.json({
        run: page.rows[0] ?? null,
        runs: page.rows,
        total: page.total,
        page: page.page,
        pageSize: page.pageSize,
        configured: Boolean(process.env.ACCURATE_API_TOKEN?.trim() && process.env.ACCURATE_SIGNATURE_KEY?.trim()),
      });
    }
    const runs = await listHppRuns();
    const today = wibDay();
    const closedThrough = await hppCloseDate();
    return NextResponse.json({
      run: runs[0] ?? null,
      runs,
      configured: Boolean(process.env.ACCURATE_API_TOKEN?.trim() && process.env.ACCURATE_SIGNATURE_KEY?.trim()),
      // AJ-40: months the picker offers (open months only), months the daily job refreshes, and tutup buku.
      refresh: { today, closedThrough: closedThrough || null, months: selectableMonths(today, closedThrough), autoMonths: autoRefreshMonths(today, closedThrough) },
    });
  } catch (error) {
    return fail(error);
  }
}

type PostBody = { refreshAll?: boolean; action?: string; month?: string; runId?: string };

export async function POST(request: Request) {
  try {
    const session = await requirePermission("hpp.sync");
    const body = await request.json().catch(() => ({})) as PostBody;
    // AJ-40: refresh a chosen month. "preview" only reads Accurate. "apply" writes what the preview showed.
    if (body.action === "preview") {
      const run = await beginHppPreview(body.month, session.email);
      const step = await advanceHppSync();
      return NextResponse.json({ run: step.run.id === run.id ? step.run : run });
    }
    if (body.action === "apply") {
      if (!body.runId) throw new AppError("Pratinjau belum dipilih.");
      const run = await applyHppPreview(String(body.runId), session.email);
      return NextResponse.json({ run: { ...run, readings: [], writes: [] } });
    }
    const run = await beginHppSync("manual", session.email, { refreshAll: body.refreshAll === true });
    if (run.status !== "running") return NextResponse.json({ run });
    // One step here. The 5-minute continue route takes the rest when no Jubelio job is open.
    const step = await advanceHppSync();
    return NextResponse.json({ run: step.run });
  } catch (error) {
    return fail(error);
  }
}
