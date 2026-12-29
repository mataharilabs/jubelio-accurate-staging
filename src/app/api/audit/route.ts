import { NextResponse } from "next/server";
import { pageAudit } from "@/lib/access/store";
import { fail, requirePermission } from "@/lib/http";
import { parseListPage } from "@/lib/list-page";

export async function GET(request: Request) {
  try {
    await requirePermission("audit.view");
    const url = new URL(request.url);
    const paging = parseListPage(url.searchParams);
    const result = await pageAudit({
      page: paging.page,
      pageSize: paging.pageSize,
      from: url.searchParams.get("from") ?? "",
      to: url.searchParams.get("to") ?? "",
      actor: url.searchParams.get("actor") ?? "",
    });
    return NextResponse.json({ entries: result.rows, total: result.total, page: result.page, pageSize: result.pageSize });
  } catch (error) {
    return fail(error);
  }
}
