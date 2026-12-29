import { NextResponse } from "next/server";
import { findAppUser, listRoles, listUsers, pageRoles, pageUsers, recordAudit, saveRole, saveUser } from "@/lib/access/store";
import { parseListPage } from "@/lib/list-page";
import { InviteMailError, authStatusByEmail, inviteOrRecover } from "@/lib/access/invite";
import { planUserSave } from "@/lib/access/user-role-guard";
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
    // Rate limit (429) and other specific AppErrors keep their own message.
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

export async function GET(request: Request) {
  try {
    await requirePermission("users.manage");
    const url = new URL(request.url);
    const paged = url.searchParams.has("page") || url.searchParams.has("pageSize") || url.searchParams.has("limit");
    const paging = parseListPage(url.searchParams);
    const [users, roles] = paged
      ? await Promise.all([
        pageUsers({ page: paging.page, pageSize: paging.pageSize, q: paging.q }),
        pageRoles({ page: 0, pageSize: 100 }),
      ])
      : await Promise.all([
        listUsers().then((rows) => ({ rows, total: rows.length, page: 0, pageSize: rows.length || 25 })),
        listRoles().then((rows) => ({ rows, total: rows.length, page: 0, pageSize: rows.length || 25 })),
      ]);
    if (!supabaseConfigured()) return NextResponse.json({ users: users.rows, roles: roles.rows, total: users.total, page: users.page, pageSize: users.pageSize, roleTotal: roles.total });
    const lookup = await authStatusByEmail().catch(() => null);
    return NextResponse.json({
      roles: roles.rows,
      roleTotal: roles.total,
      total: users.total,
      page: users.page,
      pageSize: users.pageSize,
      users: users.rows.map((user) => {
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

    const [users, roles] = await Promise.all([listUsers(), listRoles()]);
    const plan = planUserSave(users, roles, { id: body.id, email, roleId: body.roleId, active: body.active });
    if (!plan.ok) return NextResponse.json({ error: plan.error }, { status: plan.status });

    // An edit by id keeps the stored email: the login account in Supabase Auth is tied to it.
    const savedEmail = body.id && plan.target ? normalizeEmail(plan.target.email) : email;
    await saveUser({
      updateId: plan.updateId,
      email: savedEmail,
      displayName: body.displayName ?? plan.target?.displayName,
      roleId: body.roleId,
      active: body.active,
    });

    const before = plan.target
      ? { email: plan.target.email, roleId: plan.target.roleId, roleName: plan.target.roleName, active: plan.target.active }
      : null;
    const after = {
      email: savedEmail,
      roleId: body.roleId,
      roleName: roles.find((role) => role.id === body.roleId)?.name ?? "",
      active: body.active !== false,
    };
    const action = !plan.target ? "user.save" : plan.roleChanged ? "user.role" : "user.save";
    await recordAudit({ actorEmail: session.email, action, entity: "app_user", entityId: savedEmail, before, after });

    // Only a brand-new user gets an invite. Edits by id, and "Tambah" for an email that already
    // exists (for example to change its role), never send an invite or recovery email.
    if (plan.updateId || !supabaseConfigured()) return NextResponse.json({ ok: true });

    const invite = await deliverInvite(savedEmail, request, session.email, INVITE_SAVE_MAIL_FAILED);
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
    const id = typeof body.id === "string" && body.id.trim() ? body.id.trim() : undefined;
    const beforeRole = id ? (await listRoles()).find((role) => role.id === id) ?? null : null;
    await saveRole({ id, name: body.name, permissions: body.permissions ?? [] });
    const saved = (await listRoles()).find((role) => (id ? role.id === id : role.name === body.name?.trim()));
    await recordAudit({
      actorEmail: session.email,
      action: id ? "role.update" : "role.save",
      entity: "role",
      entityId: id ?? body.name,
      before: beforeRole ? { name: beforeRole.name, permissions: beforeRole.permissions } : null,
      after: { name: saved?.name ?? body.name, permissions: saved?.permissions ?? body.permissions ?? [] },
    });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return fail(error);
  }
}
