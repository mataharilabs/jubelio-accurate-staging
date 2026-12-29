import { NextResponse } from "next/server";
import { fail, requirePermission } from "@/lib/http";
import { parseListPage } from "@/lib/list-page";
import { pageHppProducts } from "@/lib/products/service";

export async function GET(request: Request) {
  try {
    await requirePermission("products.view");
    const url = new URL(request.url);
    const paging = parseListPage(url.searchParams);
    const confirmed = url.searchParams.get("confirmed");
    const result = await pageHppProducts({
      q: paging.q,
      confirmed: confirmed === "yes" || confirmed === "no" ? confirmed : "",
      month: url.searchParams.get("month") ?? "",
      page: paging.page,
      pageSize: paging.pageSize,
    });
    return NextResponse.json(result);
  } catch (error) {
    return fail(error);
  }
}
