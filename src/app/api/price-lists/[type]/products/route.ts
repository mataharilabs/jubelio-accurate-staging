import { NextResponse } from "next/server";
import { AppError } from "@/lib/errors";
import { fail } from "@/lib/http";
import { priceListAccess, typeFromSegment } from "@/lib/price-lists/access";
import { searchProducts } from "@/lib/price-lists/service";

/** Komponen search: active products with HPP inkl. PPN. Price List only. */
export async function GET(request: Request, context: { params: Promise<{ type: string }> }) {
  try {
    const type = typeFromSegment((await context.params).type);
    if (type !== "price_list") throw new AppError("Komponen hanya untuk Price List.");
    await priceListAccess(type);
    const q = new URL(request.url).searchParams.get("q") ?? "";
    return NextResponse.json({ rows: await searchProducts(q) });
  } catch (error) {
    return fail(error);
  }
}
