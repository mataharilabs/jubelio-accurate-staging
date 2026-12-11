import { NextResponse } from "next/server";
import { fail } from "@/lib/http";
import { canChange, priceListAccess, typeFromSegment } from "@/lib/price-lists/access";
import { getPriceList } from "@/lib/price-lists/service";

export async function GET(_request: Request, context: { params: Promise<{ type: string; id: string }> }) {
  try {
    const params = await context.params;
    const type = typeFromSegment(params.type);
    const access = await priceListAccess(type);
    const entry = await getPriceList(type, params.id);
    return NextResponse.json({ entry, canChange: canChange(access, type, entry.createdBy) });
  } catch (error) {
    return fail(error);
  }
}
