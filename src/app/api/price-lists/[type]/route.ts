import { NextResponse } from "next/server";
import { recordAudit } from "@/lib/access/store";
import { AppError } from "@/lib/errors";
import { fail } from "@/lib/http";
import { canChange, priceListAccess, requireChange, typeFromSegment } from "@/lib/price-lists/access";
import { parsePriceListInput, PriceListInputError } from "@/lib/price-lists/model";
import { getPriceList, listPriceLists, savePriceList, setPriceListDeleted } from "@/lib/price-lists/service";

type Params = { params: Promise<{ type: string }> };

/** Search list (all rows of the type, filtered in the page). */
export async function GET(_request: Request, context: Params) {
  try {
    const type = typeFromSegment((await context.params).type);
    const access = await priceListAccess(type);
    const rows = await listPriceLists(type);
    return NextResponse.json({ rows: rows.map((row) => ({ ...row, canChange: canChange(access, type, row.createdBy) })), canCreate: access.canCreate });
  } catch (error) {
    return fail(error);
  }
}

/** action "save" (create, or update when id is set), "delete" (soft delete), "restore". */
export async function POST(request: Request, context: Params) {
  try {
    const type = typeFromSegment((await context.params).type);
    const access = await priceListAccess(type);
    const body = await request.json().catch(() => null) as Record<string, unknown> | null;
    if (!body) throw new AppError("Data tidak valid.");
    const action = typeof body.action === "string" ? body.action : "save";
    const id = typeof body.id === "string" ? body.id.trim() : "";
    if (action === "delete" || action === "restore") {
      const entry = await getPriceList(type, id);
      requireChange(access, type, entry.createdBy);
      await setPriceListDeleted(entry, action === "delete", access.session.email);
      await recordAudit({ actorEmail: access.session.email, action: "price_list." + action, entity: "price_lists", entityId: entry.id, before: { name: entry.name, type }, after: { active: action === "restore" } });
      return NextResponse.json({ ok: true });
    }
    if (action !== "save") throw new AppError("Aksi tidak dikenal.");
    let input;
    try {
      input = parsePriceListInput(body, type);
    } catch (error) {
      if (error instanceof PriceListInputError) throw new AppError(error.message);
      throw error;
    }
    const existing = input.id ? await getPriceList(type, input.id) : null;
    requireChange(access, type, existing ? existing.createdBy : null);
    const saved = await savePriceList(input, access.session.email, existing);
    await recordAudit({
      actorEmail: access.session.email,
      action: saved.created ? "price_list.create" : "price_list.update",
      entity: "price_lists",
      entityId: saved.id,
      before: existing ? { name: existing.name, srp: existing.srp, hpp: existing.hpp } : null,
      after: { ...input, id: saved.id },
    });
    return NextResponse.json({ ok: true, id: saved.id });
  } catch (error) {
    return fail(error);
  }
}
