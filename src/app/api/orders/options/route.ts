import { NextResponse } from "next/server";
import { getStore } from "@/lib/db";
import { fail, requirePermission } from "@/lib/http";

// Filter choices for Master Pesanan. Only dashboard_options, not a whole dashboard report.
export async function GET() {
  try {
    await requirePermission("orders.view");
    const options = await (await getStore()).filterOptions();
    return NextResponse.json({ options });
  } catch (error) {
    return fail(error);
  }
}
