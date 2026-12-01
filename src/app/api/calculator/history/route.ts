import { NextResponse } from "next/server";
import { calculatorHistory } from "@/lib/calculator/service";
import { fail, requirePermission } from "@/lib/http";

export async function GET(request: Request) {
  try {
    await requirePermission("dashboard.view");
    const sku = new URL(request.url).searchParams.get("sku") ?? "";
    const history = await calculatorHistory(sku);
    return NextResponse.json(history);
  } catch (error) {
    return fail(error);
  }
}
