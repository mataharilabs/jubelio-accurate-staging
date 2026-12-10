import { NextResponse } from "next/server";
import { permissionsFor, recordAudit } from "@/lib/access/store";
import { hasPermission } from "@/lib/auth/permissions";
import { AppError } from "@/lib/errors";
import { fail, requireMaster, requireSession } from "@/lib/http";
import { loadPriceListSettings, savePriceListSettings } from "@/lib/pricelist/service";

/** Discounts and rounding, read by Calculator for "Harga channel dari price list". */
export async function GET() {
  try {
    const session = await requireSession();
    const granted = await permissionsFor(session);
    if (!hasPermission(granted, "products.view") && !hasPermission(granted, "dashboard.view")) {
      throw new AppError("Tidak punya izin untuk tindakan ini.", 403);
    }
    return NextResponse.json(await loadPriceListSettings());
  } catch (error) {
    return fail(error);
  }
}

export async function PUT(request: Request) {
  try {
    const session = await requireMaster("products.manage");
    const body = await request.json() as { settings?: unknown };
    const settings = await savePriceListSettings(body.settings, session.email);
    await recordAudit({
      actorEmail: session.email,
      action: "price_list.settings",
      entity: "price_list_settings",
      entityId: "1",
      before: null,
      after: settings,
    });
    return NextResponse.json({ ok: true, settings });
  } catch (error) {
    return fail(error);
  }
}
