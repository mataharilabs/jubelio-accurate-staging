import { NextResponse } from "next/server";
import { recordAudit } from "@/lib/access/store";
import { clearedFeeError, parseFeeSet } from "@/lib/calculator/category-fees";
import { readCategoryFees } from "@/lib/calculator/category-fee-service";
import { listFeeChannels } from "@/lib/price-lists/service";
import { AppError } from "@/lib/errors";
import { fail, requireMaster, requirePermission } from "@/lib/http";
import { catalogOverview, catalogPage, deleteCatalogEntry, restoreCatalogEntry, saveCatalogEntry } from "@/lib/products/catalog-admin";
import { parseListPage } from "@/lib/list-page";
import type { CatalogKind } from "@/lib/products/catalog-rules";
import { listCatalog } from "@/lib/products/service";

function kindOf(value: string): CatalogKind {
  if (value === "categories" || value === "kategori") return "categories";
  if (value === "brands" || value === "merek") return "brands";
  throw new AppError("Master tidak dikenal.");
}

/** Plain list (Master Produk filters), or ?overview=1 with product counts and category fees for the Kategori and Brand screens. */
export async function GET(request: Request, context: { params: Promise<{ kind: string }> }) {
  try {
    await requirePermission("products.view");
    const { kind } = await context.params;
    const savedKind = kindOf(kind);
    const url = new URL(request.url);
    if (url.searchParams.get("overview") === "1") {
      if (url.searchParams.has("page") || url.searchParams.has("pageSize") || url.searchParams.has("limit") || url.searchParams.has("q") || url.searchParams.has("status")) {
        const paging = parseListPage(url.searchParams);
        const status = url.searchParams.get("status");
        return NextResponse.json(await catalogPage(savedKind, {
          q: paging.q,
          status: status === "deleted" || status === "all" ? status : "active",
          page: paging.page,
          pageSize: paging.pageSize,
        }));
      }
      return NextResponse.json(await catalogOverview(savedKind));
    }
    return NextResponse.json(await listCatalog(savedKind));
  } catch (error) {
    return fail(error);
  }
}

type Body = { action?: string; id?: string; name?: string; code?: string; note?: string; fees?: unknown; replacementId?: string | null };

/**
 * action "save" (create, or update when id is set), "delete" (soft delete, replacementId when products use it),
 * "restore". Products.manage, Super Admin, or Admin.
 */
export async function POST(request: Request, context: { params: Promise<{ kind: string }> }) {
  try {
    const session = await requireMaster("products.manage");
    const { kind } = await context.params;
    const savedKind = kindOf(kind);
    const body = await request.json() as Body;
    const action = body.action ?? "save";
    if (action === "delete") {
      const result = await deleteCatalogEntry(savedKind, body.id ?? "", body.replacementId ?? null, session.email);
      await recordAudit({
        actorEmail: session.email,
        action: "catalog.delete",
        entity: savedKind,
        entityId: body.id ?? "",
        before: null,
        after: { moved: result.moved, replacementId: result.replacement?.id ?? null, replacement: result.replacement?.name ?? null },
      });
      return NextResponse.json({ ok: true, moved: result.moved, replacement: result.replacement?.name ?? null });
    }
    if (action === "restore") {
      await restoreCatalogEntry(savedKind, body.id ?? "", session.email);
      await recordAudit({ actorEmail: session.email, action: "catalog.restore", entity: savedKind, entityId: body.id ?? "", before: null, after: { active: true } });
      return NextResponse.json({ ok: true });
    }
    if (action !== "save") throw new AppError("Aksi tidak dikenal.");
    let fees;
    let cleared: string[] = [];
    if (savedKind === "categories") {
      const channels = (await listFeeChannels()).channels;
      const parsed = parseFeeSet(body.fees, channels);
      if (!parsed.ok) throw new AppError(parsed.error);
      fees = parsed.fees;
      cleared = parsed.cleared;
      // AJ-39: an empty channel is "belum diisi" (no row). A channel that already has a row cannot be emptied (no deleted_at).
      if (cleared.length && body.id) {
        const blocked = clearedFeeError((await readCategoryFees()).rows.get(body.id), cleared, channels);
        if (blocked) throw new AppError(blocked);
      }
    }
    const saved = await saveCatalogEntry(savedKind, { id: body.id, name: body.name ?? "", code: body.code, note: body.note, fees }, session.email);
    await recordAudit({
      actorEmail: session.email,
      action: saved.created ? "catalog.create" : "catalog.update",
      entity: savedKind,
      entityId: saved.id,
      before: null,
      after: { name: body.name ?? "", code: body.code ?? "", note: body.note ?? "", fees: fees ?? null, feesEmpty: cleared },
    });
    return NextResponse.json({ ok: true, id: saved.id });
  } catch (error) {
    return fail(error);
  }
}
