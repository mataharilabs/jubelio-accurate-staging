import { NextResponse } from "next/server";
import { permissionsFor, recordAudit } from "@/lib/access/store";
import { hasPermission } from "@/lib/auth/permissions";
import { AppError } from "@/lib/errors";
import { fail, requireMaster, requireSession } from "@/lib/http";
import { priceListAccess } from "@/lib/price-lists/access";
import { channelUsage, listChannels, moveChannelOrder, saveChannel, setChannelDeleted } from "@/lib/price-lists/service";

/** Master channel penjualan with how many price lists tick each channel. Price List or Calculator users. */
export async function GET() {
  try {
    const session = await requireSession();
    const granted = await permissionsFor(session);
    if (!hasPermission(granted, "products.view") && !hasPermission(granted, "dashboard.view")) throw new AppError("Tidak punya izin untuk tindakan ini.", 403);
    const canEdit = hasPermission(granted, "products.view") ? (await priceListAccess("price_list")).canCreate : false;
    const [channels, usage] = await Promise.all([listChannels(), channelUsage()]);
    return NextResponse.json({ channels: channels.map((channel) => ({ ...channel, usage: usage.get(channel.id) ?? 0 })), canEdit });
  } catch (error) {
    return fail(error);
  }
}

/** action "save" | "delete" | "restore" | "move" (direction up/down). Products.manage, Super Admin, Admin. */
export async function POST(request: Request) {
  try {
    const session = await requireMaster("products.manage");
    const body = await request.json().catch(() => null) as Record<string, unknown> | null;
    if (!body) throw new AppError("Data tidak valid.");
    const action = typeof body.action === "string" ? body.action : "save";
    const id = typeof body.id === "string" ? body.id : "";
    if (action === "move") {
      const direction = body.direction === "down" ? "down" : "up";
      const moved = await moveChannelOrder(id, direction, session.email);
      if (moved) await recordAudit({ actorEmail: session.email, action: "sales_channel.move", entity: "sales_channels", entityId: id, before: null, after: { direction } });
      return NextResponse.json({ ok: true, moved });
    }
    if (action === "delete" || action === "restore") {
      const channel = await setChannelDeleted(id, action === "delete", session.email);
      await recordAudit({ actorEmail: session.email, action: "sales_channel." + action, entity: "sales_channels", entityId: id, before: { name: channel.name }, after: { active: action === "restore" } });
      return NextResponse.json({ ok: true });
    }
    if (action !== "save") throw new AppError("Aksi tidak dikenal.");
    const saved = await saveChannel({
      id: id || null,
      name: typeof body.name === "string" ? body.name : "",
      note: typeof body.note === "string" ? body.note : "",
      hasPlatformFee: body.hasPlatformFee === true,
    }, session.email);
    await recordAudit({ actorEmail: session.email, action: saved.created ? "sales_channel.create" : "sales_channel.update", entity: "sales_channels", entityId: saved.id, before: null, after: { name: body.name, note: body.note, hasPlatformFee: body.hasPlatformFee === true } });
    return NextResponse.json({ ok: true, id: saved.id });
  } catch (error) {
    return fail(error);
  }
}
