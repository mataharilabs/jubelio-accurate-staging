import { NextResponse } from "next/server";
import { recordAudit } from "@/lib/access/store";
import { fail, requirePermission } from "@/lib/http";
import { executeSync } from "@/lib/sync-service";

export const maxDuration = 60;

export async function POST(request: Request) {
  try {
    const session = await requirePermission("sync.execute");
    const body = (await request.json()) as { nos?: string[]; confirmVoid?: boolean };
    // confirmVoid is sent only by the summary dialog on the Sinkron page (hapus faktur / Retur Penjualan).
    const result = await executeSync(body.nos ?? [], session.email, { confirmVoid: body.confirmVoid === true });
    await recordAudit({
      actorEmail: session.email,
      action: "sync.execute",
      entity: "sync_batch",
      entityId: result.batch.id,
      before: null,
      after: {
        count: body.nos?.length ?? 0,
        confirmVoid: body.confirmVoid === true,
        deleted: result.items.filter((item) => item.action === "delete" && item.status === "berhasil" && item.accurateId).length,
        noInvoice: result.items.filter((item) => item.note === "Tidak ada faktur di Accurate").length,
        failed: result.items.filter((item) => item.status === "gagal").length,
      },
    });
    return NextResponse.json(result);
  } catch (error) {
    return fail(error);
  }
}
