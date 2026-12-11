import { NextResponse } from "next/server";
import { fail } from "@/lib/http";
import { priceListAccess, typeFromSegment } from "@/lib/price-lists/access";
import { priceListContext } from "@/lib/price-lists/service";

/** Channels (in order) and categories with their platform fees, for the form and the results. */
export async function GET(_request: Request, context: { params: Promise<{ type: string }> }) {
  try {
    const type = typeFromSegment((await context.params).type);
    const access = await priceListAccess(type);
    return NextResponse.json({ ...(await priceListContext()), canCreate: access.canCreate });
  } catch (error) {
    return fail(error);
  }
}
