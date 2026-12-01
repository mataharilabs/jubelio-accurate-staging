import { NextResponse } from "next/server";
import { fail, requirePermission } from "@/lib/http";
import { parseProductSearch } from "@/lib/products/master-list";
import { pageProducts } from "@/lib/products/service";

export async function GET(request: Request) {
  try {
    await requirePermission("products.view");
    const filters = parseProductSearch(new URL(request.url).searchParams);
    return NextResponse.json(await pageProducts(filters));
  } catch (error) {
    return fail(error);
  }
}
