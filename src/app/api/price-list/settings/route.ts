import { NextResponse } from "next/server";
import { recordAudit } from "@/lib/access/store";
import { fail, requireMaster } from "@/lib/http";
import { savePriceListSettings } from "@/lib/pricelist/service";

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
