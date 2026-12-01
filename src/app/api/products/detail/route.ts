import { NextResponse } from "next/server";
import { AppError } from "@/lib/errors";
import { fail, requirePermission } from "@/lib/http";
import { productDetail } from "@/lib/products/service";

export async function GET(request: Request) {
  try {
    await requirePermission("products.view");
    const url = new URL(request.url);
    const sku = url.searchParams.get("sku")?.trim() ?? "";
    if (!sku) throw new AppError("SKU wajib diisi.");
    return NextResponse.json(await productDetail(sku, {
      from: url.searchParams.get("from") ?? "",
      to: url.searchParams.get("to") ?? "",
    }));
  } catch (error) {
    return fail(error);
  }
}
