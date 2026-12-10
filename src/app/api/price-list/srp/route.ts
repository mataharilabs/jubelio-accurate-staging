import { NextResponse } from "next/server";
import { recordAudit } from "@/lib/access/store";
import { AppError } from "@/lib/errors";
import { fail, requireMaster } from "@/lib/http";
import { saveSrp, type SrpChange } from "@/lib/pricelist/service";

/** Save SRP for one or more products. A null srp clears it. Same permission as the Kategori fees. */
export async function PUT(request: Request) {
  try {
    const session = await requireMaster("products.manage");
    const body = await request.json() as { items?: unknown };
    if (!Array.isArray(body.items) || !body.items.length) throw new AppError("Tidak ada perubahan SRP.");
    if (body.items.length > 2000) throw new AppError("Maksimal 2000 SRP sekali simpan.");
    const items: SrpChange[] = body.items.flatMap((item) => {
      if (!item || typeof item !== "object") return [];
      const row = item as { sku?: unknown; srp?: unknown };
      if (typeof row.sku !== "string") return [];
      const srp = row.srp == null || row.srp === "" ? null : Number(row.srp);
      return [{ sku: row.sku, srp: srp != null && Number.isFinite(srp) ? srp : null }];
    });
    const saved = await saveSrp(items, session.email);
    await recordAudit({
      actorEmail: session.email,
      action: "price_list.srp",
      entity: "product_price_list",
      entityId: items.length === 1 ? items[0].sku : "bulk",
      before: null,
      after: { count: saved, items: items.slice(0, 50) },
    });
    return NextResponse.json({ ok: true, saved });
  } catch (error) {
    return fail(error);
  }
}
