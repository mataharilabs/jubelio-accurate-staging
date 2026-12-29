import { NextResponse } from "next/server";
import { fail, requirePermission } from "@/lib/http";
import { searchProducts } from "@/lib/products/service";

export async function GET(request: Request) {
  try {
    await requirePermission("products.view");
    const url = new URL(request.url);
    const limit = Number(url.searchParams.get("limit") ?? 20) || 20;
    return NextResponse.json({ rows: await searchProducts(url.searchParams.get("q") ?? "", limit) });
  } catch (error) {
    return fail(error);
  }
}
