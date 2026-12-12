import { NextResponse } from "next/server";
import { permissionsFor } from "@/lib/access/store";
import { hasPermission } from "@/lib/auth/permissions";
import { categoryFeeSet } from "@/lib/calculator/category-fees";
import { readCategoryFees } from "@/lib/calculator/category-fee-service";
import { AppError } from "@/lib/errors";
import { fail, requireSession } from "@/lib/http";
import { listCatalog } from "@/lib/products/service";

/** Active categories with their saved fee rows (channels without a row are listed in `missing`, never as 0), for the Calculator "Biaya dari kategori" picker. Read only; edit in menu Kategori. */
export async function GET() {
  try {
    const session = await requireSession();
    const granted = await permissionsFor(session);
    if (!hasPermission(granted, "products.view") && !hasPermission(granted, "dashboard.view")) {
      throw new AppError("Tidak punya izin untuk tindakan ini.", 403);
    }
    const [fees, categories] = await Promise.all([readCategoryFees(), listCatalog("categories")]);
    return NextResponse.json({
      missing: fees.missing,
      categories: categories
        .filter((item) => item.active)
        .map((item) => {
          const set = categoryFeeSet(fees.rows.get(item.id));
          return { id: item.id, name: item.name, fees: set.fees, missing: set.missing, complete: set.complete };
        }),
    });
  } catch (error) {
    return fail(error);
  }
}
