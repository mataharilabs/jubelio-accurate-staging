import { NextResponse } from "next/server";
import { parseSettlementListSearch } from "@/lib/domain/settlement";
import { requireFees } from "@/lib/fees/access";
import { listSettlements } from "@/lib/fees/service";
import { fail } from "@/lib/http";
import { clampPageSize } from "@/lib/page-size";

export async function GET(request: Request) {
  try {
    await requireFees(false);
    const parsed = parseSettlementListSearch(new URL(request.url).searchParams);
    return NextResponse.json(await listSettlements({
      ...parsed,
      pageSize: clampPageSize(parsed.limit, 25),
    }));
  } catch (error) {
    return fail(error);
  }
}
