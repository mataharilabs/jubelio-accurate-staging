import { NextResponse } from "next/server";
import { findAppUser, listRoles, listUsers, recordAudit, saveRole, saveUser } from "@/lib/access/store";
import { InviteMailError, authStatusByEmail, inviteOrRecover } from "@/lib/access/invite";
import { requestOrigin } from "@/lib/auth/links";
import {
  INVITE_RESEND_MAIL_FAILED,
  INVITE_SAVE_MAIL_FAILED,
  normalizeEmail,
  type InviteResult,
} from "@/lib/access/invite-status";
import { supabaseConfigured } from "@/lib/env";
import { AppError } from "@/lib/errors";
import { fail, requirePermission } from "@/lib/http";

type UserBody = {
  email?: string;
  displayName?: string;
  roleId?: string;
  active?: boolean;
  id?: string;
  invite?: boolean;
};

function redirectTo(request: Request): string {
  return `${requestOrigin(request)}/masuk`;
}

async function deliverInvite(email: string, request: Request, actorEmail: string, failure: string): Promise<InviteResult> {
  let invite: InviteResult;
  try {
    invite = await inviteOrRecover(email, redirectTo(request));
  } catch (error) {
    if (error instanceof InviteMailError || !(error instanceof AppError)) {
      throw new AppError(failure, 502);
    }
    throw error;
  }
  await recordAudit({
    actorEmail,
    action: invite === "sent" ? "user.invite" : "user.recover",
    entity: "app_user",
    entityId: email,
    before: null,
    after: { email, invite },
  });
  return invite;
}

export async function GET() {
  try {
    await requirePermission("users.manage");
    const [users, roles] = await Promise.all([listUsers(), listRoles()]);
    if (!supabaseConfigured()) return NextResponse.json({ users, roles });
    const lookup = await authStatusByEmail().catch(() => null);
    return NextResponse.json({
      roles,
      users: users.map((user) => {
        if (!lookup) return user;
        const match = lookup.statuses.get(user.email.trim().toLowerCase());
        if (match) return { ...user, authStatus: match.status, lastSignInAt: match.lastSignInAt };
        if (!lookup.complete) return user;
        return { ...user, authStatus: "none" as const, lastSignInAt: null };
      }),
    });
  } catch (error) {
    return fail(error);
  }
}

export async function POST(request: Request) {
  try {
    const session = await requirePermission("users.manage");
    const body = (await request.json()) as UserBody;
    const email = normalizeEmail(body.email ?? "");

    if (body.invite === true) {
      if (!email) return NextResponse.json({ error: "Email wajib diisi." }, { status: 400 });
      const existing = await findAppUser(email);
      if (!existing) return NextResponse.json({ error: "Pengguna tidak ditemukan." }, { status: 404 });
      const invite = await deliverInvite(email, request, session.email, INVITE_RESEND_MAIL_FAILED);
      return NextResponse.json({ ok: true, invite });
    }

    if (!email || !body.roleId) return NextResponse.json({ error: "Email dan peran wajib diisi." }, { status: 400 });
    await saveUser({ id: body.id, email, displayName: body.displayName, roleId: body.roleId, active: body.active });
    await recordAudit({ actorEmail: session.email, action: "user.save", entity: "app_user", entityId: email, before: null, after: body });

    // An existing row's Aktif/Nonaktif toggle sends `id` and must not mail again.
    if (body.id || !supabaseConfigured()) return NextResponse.json({ ok: true });

    const invite = await deliverInvite(email, request, session.email, INVITE_SAVE_MAIL_FAILED);
    return NextResponse.json({ ok: true, invite });
  } catch (error) {
    return fail(error);
  }
}

export async function PUT(request: Request) {
  try {
    const session = await requirePermission("roles.manage");
    const body = (await request.json()) as { id?: string; name?: string; permissions?: string[] };
    if (!body.name) return NextResponse.json({ error: "Nama peran wajib diisi." }, { status: 400 });
    await saveRole({ id: body.id, name: body.name, permissions: body.permissions ?? [] });
    await recordAudit({ actorEmail: session.email, action: "role.save", entity: "role", entityId: body.id ?? body.name, before: null, after: body });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return fail(error);
  }
}
