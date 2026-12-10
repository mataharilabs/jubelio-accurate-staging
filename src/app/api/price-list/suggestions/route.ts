import { NextResponse } from "next/server";
import { fail, requireMaster } from "@/lib/http";
import { readSrpSuggestions } from "@/lib/pricelist/service";

/** Read only. Suggestions are never saved here; the page shows them as drafts. */
export async function GET() {
  try {
    await requireMaster("products.manage");
    return NextResponse.json(await readSrpSuggestions());
  } catch (error) {
    return fail(error);
  }
}
