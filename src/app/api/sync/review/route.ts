import { NextResponse } from "next/server";
import { getStore } from "@/lib/db";
import { normalizeSyncSort } from "@/lib/domain/sync-sort";
import { fail, requirePermission } from "@/lib/http";
import { clampPageSize } from "@/lib/page-size";
import { defaultLast30Days, looksLikeOrderNo } from "@/lib/list-page";

export const maxDuration = 60;

export async function GET(request: Request) {
  try {
    await requirePermission("sync.view");
    const url = new URL(request.url);
    const page = Math.max(0, Number(url.searchParams.get("page") ?? 0) || 0);
    const q = url.searchParams.get("q") ?? "";
    let from = url.searchParams.get("from") ?? "";
    let to = url.searchParams.get("to") ?? "";
    const allPeriod = url.searchParams.get("period") === "all";
    if (!allPeriod && !from && !to && !looksLikeOrderNo(q)) {
      const range = defaultLast30Days();
      from = range.from;
      to = range.to;
    }
    const result = await (await getStore()).syncReviewPage({
      page,
      pageSize: clampPageSize(url.searchParams.get("pageSize"), 25),
      q,
      from,
      to,
      store: url.searchParams.get("store") ?? "",
      channel: url.searchParams.get("channel") ?? "",
      reason: url.searchParams.get("reason") ?? "",
      action: url.searchParams.get("action") ?? "",
      days: (url.searchParams.get("days") ?? "").split(",").filter(Boolean),
      sort: normalizeSyncSort(url.searchParams.get("sort")),
    });
    return NextResponse.json(result);
  } catch (error) {
    return fail(error);
  }
}
