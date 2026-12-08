import { NextResponse } from "next/server";
import { parseSettlementSummarySearch } from "@/lib/domain/settlement";
import { requireFees } from "@/lib/fees/access";
import { settlementSummary } from "@/lib/fees/service";
import { fail } from "@/lib/http";

export async function GET(request: Request) {
  try {
    await requireFees(false);
    const scope = parseSettlementSummarySearch(new URL(request.url).searchParams);
    return NextResponse.json(await settlementSummary(scope));
  } catch (error) {
    return fail(error);
  }
}
