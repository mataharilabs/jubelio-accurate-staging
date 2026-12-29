import { NextResponse } from "next/server";
import { getStore } from "@/lib/db";
import { parseSyncLogQuery } from "@/lib/domain/sync-log";
import { fail, requirePermission } from "@/lib/http";

export async function GET(request: Request) {
  try {
    await requirePermission("sync.view");
    const query = parseSyncLogQuery(new URL(request.url).searchParams);
    const result = await (await getStore()).listSyncLogPage({
      page: query.page,
      pageSize: query.pageSize,
      q: query.q,
      action: query.action,
      from: query.from,
      to: query.to,
    });
    return NextResponse.json(result);
  } catch (error) {
    return fail(error);
  }
}
