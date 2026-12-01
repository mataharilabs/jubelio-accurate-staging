import { NextResponse } from "next/server";
import { searchCalculatorProducts } from "@/lib/calculator/service";
import { fail, requirePermission } from "@/lib/http";

export async function GET(request: Request) {
  try {
    await requirePermission("dashboard.view");
    const q = new URL(request.url).searchParams.get("q") ?? "";
    const rows = await searchCalculatorProducts(q);
    return NextResponse.json({ rows });
  } catch (error) {
    return fail(error);
  }
}
