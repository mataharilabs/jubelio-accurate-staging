import { NextResponse } from "next/server";
import { categoryMarginData } from "@/lib/calculator/category-margin-service";
import { fail, requirePermission } from "@/lib/http";

export async function GET() {
  try {
    await requirePermission("products.view");
    return NextResponse.json(await categoryMarginData());
  } catch (error) {
    return fail(error);
  }
}
