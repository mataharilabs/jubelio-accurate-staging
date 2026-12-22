import { NextResponse } from "next/server";
import { recordAudit } from "@/lib/access/store";
import { fail, requirePermission } from "@/lib/http";
import { listSkuSyncMaps, saveSkuSyncMap, softDeleteSkuSyncMap } from "@/lib/products/sku-sync-map-store";

export async function GET() {
  try {
    await requirePermission("mappings.manage");
    return NextResponse.json(await listSkuSyncMaps());
  } catch (error) {
    return fail(error);
  }
}

export async function POST(request: Request) {
  try {
    const session = await requirePermission("mappings.manage");
    const body = await request.json();
    const saved = await saveSkuSyncMap(body, session.email);
    await recordAudit({
      actorEmail: session.email,
      action: "sku_sync_map.save",
      entity: "sku_sync_map",
      entityId: saved.sku,
      before: null,
      after: saved,
    });
    return NextResponse.json(saved);
  } catch (error) {
    return fail(error);
  }
}

export async function DELETE(request: Request) {
  try {
    const session = await requirePermission("mappings.manage");
    const sku = new URL(request.url).searchParams.get("sku") ?? "";
    await softDeleteSkuSyncMap(sku, session.email);
    await recordAudit({
      actorEmail: session.email,
      action: "sku_sync_map.delete",
      entity: "sku_sync_map",
      entityId: sku.trim(),
      before: { sku: sku.trim() },
      after: { deleted: true },
    });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return fail(error);
  }
}
