import { NextResponse } from "next/server";
import { permissionsFor } from "@/lib/access/store";
import { hasPermission } from "@/lib/auth/permissions";
import { calculatorProductData } from "@/lib/calculator/product-data-service";
import { AppError } from "@/lib/errors";
import { fail, requireSession } from "@/lib/http";

/** Calculator "Data produk": HPP, SRP, price list settings, and the category's platform fees. Read only. */
export async function GET(request: Request) {
  try {
    const session = await requireSession();
    const granted = await permissionsFor(session);
    if (!hasPermission(granted, "dashboard.view") && !hasPermission(granted, "products.view")) {
      throw new AppError("Tidak punya izin untuk tindakan ini.", 403);
    }
    const sku = new URL(request.url).searchParams.get("sku") ?? "";
    return NextResponse.json(await calculatorProductData(sku));
  } catch (error) {
    return fail(error);
  }
}
