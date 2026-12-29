import { NextResponse } from "next/server";
import { requireFees } from "@/lib/fees/access";
import { settlementOptions } from "@/lib/fees/service";
import { fail } from "@/lib/http";

export async function GET() {
  try {
    await requireFees(false);
    return NextResponse.json(await settlementOptions());
  } catch (error) {
    return fail(error);
  }
}
