import { NextResponse } from "next/server";
import { listUsers, permissionsFor, recordAudit } from "@/lib/access/store";
import { channelFeePayload } from "@/lib/calculator/channel-fees";
import { readSharedChannelFees, writeSharedChannelFees } from "@/lib/calculator/channel-fee-service";
import { canMaintainMaster, hasPermission } from "@/lib/auth/permissions";
import { AppError } from "@/lib/errors";
import { fail, requireMaster, requireSession } from "@/lib/http";

/** Shared Biaya platform per channel. Read by Calculator and Kategori, written from either. */
export async function GET() {
  try {
    const session = await requireSession();
    const granted = await permissionsFor(session);
    if (!hasPermission(granted, "dashboard.view") && !hasPermission(granted, "products.view")) {
      throw new AppError("Tidak punya izin untuk tindakan ini.", 403);
    }
    const users = await listUsers().catch(() => []);
    const role = users.find((user) => user.email.toLowerCase() === session.email.toLowerCase())?.roleName ?? "";
    const canEdit = canMaintainMaster(role, granted, "products.manage");
    return NextResponse.json({ ...(await readSharedChannelFees()), canEdit });
  } catch (error) {
    return fail(error);
  }
}

export async function PUT(request: Request) {
  try {
    const session = await requireMaster("products.manage");
    let parsed: unknown;
    try {
      parsed = await request.json();
    } catch {
      throw new AppError("Data biaya platform tidak valid.");
    }
    const feesInput = channelFeePayload(parsed);
    if (!feesInput) throw new AppError("Data biaya platform tidak valid.");
    const fees = await writeSharedChannelFees(feesInput, session.email);
    await recordAudit({
      actorEmail: session.email,
      action: "channel_fees.save",
      entity: "channel_fee_defaults",
      entityId: "all",
      before: null,
      after: { fees },
    });
    return NextResponse.json({ ok: true, fees });
  } catch (error) {
    return fail(error);
  }
}
