import { NextResponse } from "next/server";
import { findAppUser, recordAudit } from "@/lib/access/store";
import { createInviteLink } from "@/lib/access/invite-link";
import { normalizeEmail } from "@/lib/access/invite-status";
import { requestOrigin } from "@/lib/auth/links";
import { supabaseConfigured } from "@/lib/env";
import { AppError } from "@/lib/errors";
import { fail, requirePermission } from "@/lib/http";

export const dynamic = "force-dynamic";

/** Admin-only: one-time set-password link for a user who has no password yet. Sends no email. */
export async function POST(request: Request) {
  try {
    const session = await requirePermission("users.manage");
    if (!supabaseConfigured()) throw new AppError("Supabase Auth belum dihubungkan.", 400);
    const body = (await request.json().catch(() => ({}))) as { email?: string };
    const email = normalizeEmail(body.email ?? "");
    if (!email) return NextResponse.json({ error: "Email wajib diisi." }, { status: 400 });
    const appUser = await findAppUser(email);
    if (!appUser) return NextResponse.json({ error: "Pengguna tidak ditemukan." }, { status: 404 });

    const result = await createInviteLink(email, requestOrigin(request));

    // Audit never stores the link or token.
    await recordAudit({
      actorEmail: session.email,
      action: "user.invite_link",
      entity: "app_user",
      entityId: email,
      before: null,
      after: { email, type: result.type, createdAuthUser: result.createdAuthUser },
    });

    return NextResponse.json(
      { ok: true, link: result.link, type: result.type },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return fail(error);
  }
}
