import { NextResponse } from "next/server";
import { listUsers, permissionsFor, recordAudit } from "@/lib/access/store";
import { canMaintainMaster, hasPermission } from "@/lib/auth/permissions";
import { parseCategoryFeeSave } from "@/lib/calculator/category-fees";
import { readCategoryFees, writeCategoryFees } from "@/lib/calculator/category-fee-service";
import { readSharedChannelFees } from "@/lib/calculator/channel-fee-service";
import { AppError } from "@/lib/errors";
import { fail, requireMaster, requireSession } from "@/lib/http";
import { listCatalog, listProducts } from "@/lib/products/service";

/** Default fees (channel_fee_defaults) and the per-category overrides (category_channel_fees). */
export async function GET() {
  try {
    const session = await requireSession();
    const granted = await permissionsFor(session);
    if (!hasPermission(granted, "products.view") && !hasPermission(granted, "dashboard.view")) {
      throw new AppError("Tidak punya izin untuk tindakan ini.", 403);
    }
    const users = await listUsers().catch(() => []);
    const role = users.find((user) => user.email.toLowerCase() === session.email.toLowerCase())?.roleName ?? "";
    const [defaults, overrides, categories, products] = await Promise.all([
      readSharedChannelFees(),
      readCategoryFees(),
      listCatalog("categories"),
      listProducts({}),
    ]);
    const counts = new Map<string, number>();
    let withoutCategory = 0;
    for (const product of products) {
      if (!product.active) continue;
      if (product.categoryId) counts.set(product.categoryId, (counts.get(product.categoryId) ?? 0) + 1);
      else withoutCategory += 1;
    }
    return NextResponse.json({
      defaults: defaults.fees,
      defaultsMissing: defaults.missing,
      overrides: Object.fromEntries(overrides.overrides),
      missing: overrides.missing,
      categories: categories.filter((item) => item.active).map((item) => ({ id: item.id, name: item.name, products: counts.get(item.id) ?? 0 })),
      withoutCategory,
      canEdit: canMaintainMaster(role, granted, "products.manage"),
    });
  } catch (error) {
    return fail(error);
  }
}

export async function PUT(request: Request) {
  try {
    const session = await requireMaster("products.manage");
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new AppError("Data biaya kategori tidak valid.");
    }
    const parsed = parseCategoryFeeSave(body);
    if ("error" in parsed) throw new AppError(parsed.error);
    await writeCategoryFees(parsed, session.email);
    await recordAudit({
      actorEmail: session.email,
      action: "category_fees.save",
      entity: "category_channel_fees",
      entityId: parsed.categoryId,
      before: null,
      after: { fees: parsed.fees, inherit: parsed.inherit },
    });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return fail(error);
  }
}
