import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({
  cookies: vi.fn(),
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(),
}));

import { cookies } from "next/headers";
import { createClient } from "@supabase/supabase-js";
import { INVITE_RATE_LIMITED, authStatusLabel } from "@/lib/access/invite-status";
import { LAST_SUPER_ADMIN } from "@/lib/access/user-role-guard";
import { createSessionToken, SESSION_COOKIE } from "@/lib/auth/session";
import { GET, POST, PUT } from "@/app/api/users/route";

const inviteUserByEmail = vi.fn();
const resetPasswordForEmail = vi.fn();
const listAuthUsers = vi.fn();

type Row = Record<string, unknown>;
const db = {
  roles: [] as Row[],
  users: [] as Row[],
  audits: [] as Row[],
};

const envKeys = [
  "SUPABASE_URL",
  "SUPABASE_ANON_KEY",
  "SUPABASE_SERVICE_ROLE_KEY",
  "NEXT_PUBLIC_SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_ANON_KEY",
  "NEXT_PUBLIC_APP_URL",
  "AUTH_SECRET",
  "VERCEL_URL",
  "VERCEL_BRANCH_URL",
  "VERCEL_PROJECT_PRODUCTION_URL",
] as const;
const savedEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
const redirectTo = "https://ecommerce.asiacommerce.id/masuk";

function from(table: string) {
  const filters: { column: string; value: unknown }[] = [];
  let operation: "select" | "update" | "insert" | "upsert" = "select";
  let payload: Row = {};
  const execute = () => {
    const match = (rows: Row[]) => filters.reduce(
      (current, filter) => current.filter((row) => row[filter.column] === filter.value),
      rows,
    );
    if (table === "roles") {
      if (operation === "update") {
        const updated = match(db.roles);
        for (const row of updated) Object.assign(row, payload);
        return { data: updated.map((row) => ({ id: row.id })), error: null };
      }
      if (operation === "insert") {
        db.roles.push({ id: `role-${db.roles.length + 1}`, ...payload });
        return { data: null, error: null };
      }
      return { data: match(db.roles), error: null };
    }
    if (table === "audit_log" && operation === "insert") {
      db.audits.push(payload);
      return { data: null, error: null };
    }
    if (table === "app_users") {
      if (operation === "upsert" || operation === "insert") {
        const email = String(payload.email ?? "");
        const existing = db.users.find((row) => row.email === email);
        if (existing) Object.assign(existing, payload);
        else db.users.push({ id: `user-${db.users.length + 1}`, ...payload });
        return { data: null, error: null };
      }
      if (operation === "update") {
        // Like PostgREST, `.update(...).select("id")` returns the rows that were updated.
        const updated = match(db.users);
        for (const row of updated) Object.assign(row, payload);
        return { data: updated.map((row) => ({ id: row.id })), error: null };
      }
      return { data: match(db.users), error: null };
    }
    return { data: [], error: null };
  };
  const builder: Record<string, unknown> = {};
  const chain = () => builder;
  builder.select = chain;
  builder.order = chain;
  builder.eq = (column: string, value: unknown) => {
    filters.push({ column, value });
    return builder;
  };
  builder.update = (next: Row) => {
    operation = "update";
    payload = next;
    return builder;
  };
  builder.insert = (next: Row) => {
    operation = "insert";
    payload = next;
    return Promise.resolve(execute());
  };
  builder.upsert = (next: Row) => {
    operation = "upsert";
    payload = next;
    return Promise.resolve(execute());
  };
  builder.maybeSingle = () => {
    const result = execute();
    const rows = Array.isArray(result.data) ? result.data : [];
    return Promise.resolve({ data: rows[0] ?? null, error: result.error });
  };
  builder.then = (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => Promise.resolve(execute()).then(resolve, reject);
  return builder;
}

function post(body: unknown, host = "ecommerce.asiacommerce.id") {
  return POST(new Request("https://internal.example/api/users", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-forwarded-host": host,
      "x-forwarded-proto": "https",
    },
    body: JSON.stringify(body),
  }));
}

function seedUser(email: string) {
  db.users.push({
    id: `id-${email}`,
    email,
    display_name: "",
    role_id: "role-super",
    active: true,
    roles: { name: "Super Admin" },
  });
}

describe("POST /api/users invite", () => {
  beforeEach(async () => {
    process.env.SUPABASE_URL = "https://example.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    process.env.SUPABASE_ANON_KEY = "anon-test-key";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-test-key";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test-key";
    process.env.NEXT_PUBLIC_APP_URL = "https://ecommerce.asiacommerce.id";
    process.env.AUTH_SECRET = "users-route-test-secret";
    delete process.env.VERCEL_URL;
    delete process.env.VERCEL_BRANCH_URL;
    delete process.env.VERCEL_PROJECT_PRODUCTION_URL;
    db.roles = [{ id: "role-super", name: "Super Admin", permissions: ["users.manage"], is_system: true }];
    db.users = [{
      id: "user-admin",
      email: "admin@example.com",
      display_name: "Admin",
      role_id: "role-super",
      active: true,
      roles: { name: "Super Admin" },
    }];
    db.audits = [];
    inviteUserByEmail.mockReset();
    resetPasswordForEmail.mockReset();
    listAuthUsers.mockReset();
    inviteUserByEmail.mockResolvedValue({
      data: { user: { action_link: "https://example.supabase.co/verify?token=super-secret-token" } },
      error: null,
    });
    resetPasswordForEmail.mockResolvedValue({ data: {}, error: null });
    listAuthUsers.mockResolvedValue({ data: { users: [], aud: "authenticated", nextPage: null, lastPage: 1, total: 0 }, error: null });
    vi.mocked(createClient).mockReset();
    vi.mocked(createClient).mockImplementation(() => ({
      from,
      auth: { admin: { inviteUserByEmail, listUsers: listAuthUsers }, resetPasswordForEmail },
    }) as never);
    const token = await createSessionToken("admin@example.com", "supabase");
    vi.mocked(cookies).mockResolvedValue({
      get: (name: string) => (name === SESSION_COOKIE ? { value: token } : undefined),
    } as never);
  });

  afterEach(() => {
    for (const key of envKeys) {
      if (savedEnv[key] == null) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  });

  it("rejects create, invite, and resend without users.manage", async () => {
    db.roles[0].permissions = ["dashboard.view"];
    const created = await post({ email: "new.user@example.com", roleId: "role-super", active: true });
    const resent = await post({ email: "admin@example.com", invite: true });
    const listed = await GET(new Request("https://internal.example/api/users"));
    expect(created.status).toBe(403);
    expect(resent.status).toBe(403);
    expect(listed.status).toBe(403);
    expect(await created.json()).toEqual({ error: "Tidak punya izin untuk tindakan ini." });
    expect(await resent.json()).toEqual({ error: "Tidak punya izin untuk tindakan ini." });
    expect(await listed.json()).toEqual({ error: "Tidak punya izin untuk tindakan ini." });
    expect(inviteUserByEmail).not.toHaveBeenCalled();
    expect(resetPasswordForEmail).not.toHaveBeenCalled();
    expect(db.users).toHaveLength(1);
  });

  it("keeps an untrusted forwarded host out of the invite redirect", async () => {
    const evil = await post({ email: "evil-host@example.com", roleId: "role-super", active: true }, "evil.com");
    expect(evil.status).toBe(200);
    expect(inviteUserByEmail).toHaveBeenCalledWith("evil-host@example.com", { redirectTo });
    const userinfo = await post({ email: "userinfo-host@example.com", roleId: "role-super", active: true }, "ecommerce.asiacommerce.id@evil.com");
    expect(userinfo.status).toBe(200);
    expect(inviteUserByEmail).toHaveBeenLastCalledWith("userinfo-host@example.com", { redirectTo });

    process.env.VERCEL_URL = "jubelio-preview.vercel.app";
    const preview = await post({ email: "preview-user@example.com", roleId: "role-super", active: true }, "jubelio-preview.vercel.app");
    expect(preview.status).toBe(200);
    expect(inviteUserByEmail).toHaveBeenLastCalledWith("preview-user@example.com", { redirectTo: "https://jubelio-preview.vercel.app/masuk" });
    const otherVercel = await post({ email: "other-vercel@example.com", roleId: "role-super", active: true }, "not-this-deployment.vercel.app");
    expect(otherVercel.status).toBe(200);
    expect(inviteUserByEmail).toHaveBeenLastCalledWith("other-vercel@example.com", { redirectTo });
  });

  it("upserts the app user and invites with redirectTo /masuk", async () => {
    const response = await post({ email: "  New.User@Example.com ", roleId: "role-super", active: true });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toEqual({ ok: true, invite: "sent" });
    expect(JSON.stringify(body)).not.toContain("super-secret-token");
    expect(db.users.find((row) => row.email === "new.user@example.com")).toMatchObject({
      email: "new.user@example.com",
      role_id: "role-super",
      active: true,
    });
    expect(inviteUserByEmail).toHaveBeenCalledWith("new.user@example.com", { redirectTo });
    expect(resetPasswordForEmail).not.toHaveBeenCalled();
    expect(db.audits.map((row) => row.action)).toEqual(["user.save", "user.invite"]);
    expect(createClient).toHaveBeenCalledWith("https://example.supabase.co", "service-role-test-key", {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  });

  it("sends recovery when the Auth user already exists and still succeeds", async () => {
    inviteUserByEmail.mockResolvedValue({
      data: { user: null },
      error: { message: "User already registered", status: 422, code: "email_exists" },
    });
    const response = await post({ email: "gio@example.com", roleId: "role-super", active: true });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, invite: "recovered" });
    expect(resetPasswordForEmail).toHaveBeenCalledWith("gio@example.com", { redirectTo });
    expect(db.audits.map((row) => row.action)).toEqual(["user.save", "user.recover"]);
    expect(db.users.some((row) => row.email === "gio@example.com")).toBe(true);
  });

  it("resends an invite when there is no Auth user and recovery when there is", async () => {
    const missing = await post({ email: "fresh@example.com", invite: true });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: "Pengguna tidak ditemukan." });
    expect(inviteUserByEmail).not.toHaveBeenCalled();

    seedUser("fresh@example.com");
    seedUser("gio@example.com");
    const before = db.users.length;
    const invited = await post({ email: "fresh@example.com", invite: true });
    expect(invited.status).toBe(200);
    expect(await invited.json()).toEqual({ ok: true, invite: "sent" });
    expect(inviteUserByEmail).toHaveBeenCalledWith("fresh@example.com", { redirectTo });
    expect(resetPasswordForEmail).not.toHaveBeenCalled();
    expect(db.users).toHaveLength(before);
    expect(db.audits.map((row) => row.action)).toEqual(["user.invite"]);

    inviteUserByEmail.mockResolvedValue({
      data: { user: null },
      error: { message: "User already registered", status: 422 },
    });
    const recovered = await post({ email: "gio@example.com", invite: true });
    expect(recovered.status).toBe(200);
    expect(await recovered.json()).toEqual({ ok: true, invite: "recovered" });
    expect(resetPasswordForEmail).toHaveBeenCalledWith("gio@example.com", { redirectTo });
    expect(db.audits.map((row) => row.action)).toEqual(["user.invite", "user.recover"]);
  });

  it("does not invite when activating or deactivating", async () => {
    db.users.push({
      id: "user-staff",
      email: "staff@example.com",
      display_name: "Staff",
      role_id: "role-super",
      active: true,
      roles: { name: "Super Admin" },
    });
    const off = await post({ id: "user-staff", email: "staff@example.com", roleId: "role-super", active: false });
    expect(off.status).toBe(200);
    expect(await off.json()).toEqual({ ok: true });
    expect(db.users.find((row) => row.id === "user-staff")?.active).toBe(false);

    const on = await post({ id: "user-staff", email: "staff@example.com", roleId: "role-super", active: true });
    expect(on.status).toBe(200);
    expect(await on.json()).toEqual({ ok: true });
    expect(db.users.find((row) => row.id === "user-staff")?.active).toBe(true);
    expect(inviteUserByEmail).not.toHaveBeenCalled();
    expect(resetPasswordForEmail).not.toHaveBeenCalled();
    expect(db.audits.map((row) => row.action)).toEqual(["user.save", "user.save"]);
  });

  it("keeps the email and role validation error", async () => {
    const response = await post({ email: "  ", roleId: "" });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Email dan peran wajib diisi." });
    expect(inviteUserByEmail).not.toHaveBeenCalled();
  });

  it("keeps the saved row and returns the Indonesian mail error", async () => {
    inviteUserByEmail.mockResolvedValue({ data: { user: null }, error: { message: "smtp down", status: 500 } });
    const response = await post({ email: "new.user@example.com", roleId: "role-super", active: true });
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "Pengguna disimpan, tetapi undangan belum terkirim. Coba kirim ulang." });
    expect(db.users.some((row) => row.email === "new.user@example.com")).toBe(true);
    expect(db.audits.map((row) => row.action)).toEqual(["user.save"]);
    expect(resetPasswordForEmail).not.toHaveBeenCalled();

    inviteUserByEmail.mockRejectedValue(new Error("network down"));
    const thrown = await post({ email: "other@example.com", roleId: "role-super", active: true });
    expect(thrown.status).toBe(502);
    expect(await thrown.json()).toEqual({ error: "Pengguna disimpan, tetapi undangan belum terkirim. Coba kirim ulang." });

    seedUser("fresh@example.com");
    const resent = await post({ email: "fresh@example.com", invite: true });
    expect(resent.status).toBe(502);
    expect(await resent.json()).toEqual({ error: "Undangan belum terkirim. Coba kirim ulang." });
  });

  it("keeps users and roles when Auth status cannot be loaded", async () => {
    listAuthUsers.mockResolvedValue({ data: { users: [] }, error: { message: "unavailable", status: 500 } });
    const response = await GET(new Request("https://internal.example/api/users"));
    expect(response.status).toBe(200);
    const body = await response.json() as { users: { email: string; authStatus?: string }[]; roles: unknown[] };
    expect(body.roles.length).toBeGreaterThan(0);
    expect(body.users.map((user) => user.email)).toContain("admin@example.com");
    expect(body.users.every((user) => user.authStatus == null)).toBe(true);
  });

  it("maps Auth users onto Sudah login, Undangan terkirim, Belum punya akun, and Punya akun", async () => {
    for (const email of ["missing@example.com", "invited@example.com", "signed@example.com", "confirmed@example.com"]) {
      db.users.push({
        id: `id-${email}`,
        email,
        display_name: "",
        role_id: "role-super",
        active: true,
        roles: { name: "Super Admin" },
      });
    }
    listAuthUsers.mockResolvedValue({
      data: {
        users: [
          { email: "invited@example.com", invited_at: "2026-11-30T04:57:00.000Z", confirmation_sent_at: "2026-11-30T04:57:00.000Z" },
          { email: "signed@example.com", last_sign_in_at: "2026-11-30T06:00:00.000Z", invited_at: "2026-11-01T00:00:00.000Z" },
          { email: "confirmed@example.com", email_confirmed_at: "2026-11-26T00:00:00.000Z" },
        ],
        aud: "authenticated",
        nextPage: null,
        lastPage: 1,
        total: 3,
      },
      error: null,
    });
    const response = await GET(new Request("https://internal.example/api/users"));
    expect(response.status).toBe(200);
    const body = await response.json() as { users: { email: string; authStatus: "none" | "invited" | "signed_in" | "account"; lastSignInAt: string | null }[] };
    const byEmail = Object.fromEntries(body.users.map((user) => [user.email, user]));
    expect(authStatusLabel(byEmail["missing@example.com"].authStatus)).toBe("Belum punya akun");
    expect(authStatusLabel(byEmail["invited@example.com"].authStatus)).toBe("Undangan terkirim");
    expect(byEmail["signed@example.com"]).toMatchObject({ authStatus: "signed_in", lastSignInAt: "2026-11-30T06:00:00.000Z" });
    expect(authStatusLabel(byEmail["signed@example.com"].authStatus)).toBe("Sudah login");
    expect(authStatusLabel(byEmail["confirmed@example.com"].authStatus)).toBe("Punya akun");
    expect(JSON.stringify(body)).not.toContain("action_link");
  });
});

describe("AJ-44 role editing", () => {
  beforeEach(async () => {
    process.env.SUPABASE_URL = "https://example.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    process.env.SUPABASE_ANON_KEY = "anon-test-key";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-test-key";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test-key";
    process.env.NEXT_PUBLIC_APP_URL = "https://ecommerce.asiacommerce.id";
    process.env.AUTH_SECRET = "users-route-test-secret";
    db.roles = [
      { id: "role-super", name: "Super Admin", permissions: ["users.manage", "roles.manage"], is_system: true },
      { id: "role-ecom", name: "E-Commerce Admin", permissions: ["orders.view"], is_system: false },
    ];
    db.users = [
      { id: "user-admin", email: "admin@example.com", display_name: "Admin", role_id: "role-super", active: true, roles: { name: "Super Admin" } },
      { id: "user-ananda", email: "ananda@example.com", display_name: "", role_id: "role-ecom", active: true, roles: { name: "E-Commerce Admin" } },
    ];
    db.audits = [];
    inviteUserByEmail.mockReset();
    resetPasswordForEmail.mockReset();
    listAuthUsers.mockReset();
    inviteUserByEmail.mockResolvedValue({ data: { user: {} }, error: null });
    resetPasswordForEmail.mockResolvedValue({ data: {}, error: null });
    listAuthUsers.mockResolvedValue({ data: { users: [], aud: "authenticated", nextPage: null, lastPage: 1, total: 0 }, error: null });
    vi.mocked(createClient).mockReset();
    vi.mocked(createClient).mockImplementation(() => ({
      from,
      auth: { admin: { inviteUserByEmail, listUsers: listAuthUsers }, resetPasswordForEmail },
    }) as never);
    const token = await createSessionToken("admin@example.com", "supabase");
    vi.mocked(cookies).mockResolvedValue({
      get: (name: string) => (name === SESSION_COOKIE ? { value: token } : undefined),
    } as never);
  });

  afterEach(() => {
    for (const key of envKeys) {
      if (savedEnv[key] == null) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  });

  function put(body: unknown) {
    return PUT(new Request("https://internal.example/api/users", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }));
  }

  it("changes a user's role by id without sending any email, and audits user.role", async () => {
    const response = await post({ id: "user-ananda", email: "ananda@example.com", roleId: "role-super", active: true });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(db.users.find((row) => row.id === "user-ananda")?.role_id).toBe("role-super");
    expect(inviteUserByEmail).not.toHaveBeenCalled();
    expect(resetPasswordForEmail).not.toHaveBeenCalled();
    expect(db.audits).toHaveLength(1);
    expect(db.audits[0]).toMatchObject({
      action: "user.role",
      entity_id: "ananda@example.com",
      before: { roleId: "role-ecom", roleName: "E-Commerce Admin" },
      after: { roleId: "role-super", roleName: "Super Admin" },
    });
  });

  it("updates an existing email from Tambah without sending an invite", async () => {
    const response = await post({ email: "ananda@example.com", roleId: "role-super", active: true });
    expect(response.status).toBe(200);
    expect(db.users.filter((row) => row.email === "ananda@example.com")).toHaveLength(1);
    expect(inviteUserByEmail).not.toHaveBeenCalled();
  });

  it("refuses to demote or deactivate the last active Super Admin", async () => {
    const demote = await post({ id: "user-admin", email: "admin@example.com", roleId: "role-ecom", active: true });
    expect(demote.status).toBe(409);
    expect(await demote.json()).toEqual({ error: LAST_SUPER_ADMIN });
    const off = await post({ id: "user-admin", email: "admin@example.com", roleId: "role-super", active: false });
    expect(off.status).toBe(409);
    expect(db.users.find((row) => row.id === "user-admin")).toMatchObject({ role_id: "role-super", active: true });
    expect(db.audits).toHaveLength(0);
  });

  it("returns 404 for an unknown user id", async () => {
    const response = await post({ id: "nope", email: "x@example.com", roleId: "role-ecom", active: true });
    expect(response.status).toBe(404);
  });

  it("returns the rate-limit message on save and on resend", async () => {
    inviteUserByEmail.mockResolvedValue({
      data: { user: null },
      error: { message: "email rate limit exceeded", status: 429, code: "over_email_send_rate_limit" },
    });
    const saved = await post({ email: "baru@example.com", roleId: "role-ecom", active: true });
    expect(saved.status).toBe(429);
    expect(await saved.json()).toEqual({ error: INVITE_RATE_LIMITED });
    expect(db.users.some((row) => row.email === "baru@example.com")).toBe(true);

    const resent = await post({ email: "ananda@example.com", invite: true });
    expect(resent.status).toBe(429);
    expect(await resent.json()).toEqual({ error: INVITE_RATE_LIMITED });
  });

  it("rejects PUT without roles.manage", async () => {
    db.roles[0].permissions = ["users.manage"];
    const response = await put({ id: "role-ecom", name: "E-Commerce", permissions: [] });
    expect(response.status).toBe(403);
  });

  it("updates a non-system role by id and audits role.update with before and after", async () => {
    const response = await put({ id: "role-ecom", name: "E-Commerce", permissions: ["orders.view", "orders.edit"] });
    expect(response.status).toBe(200);
    expect(db.roles.filter((row) => String(row.name).startsWith("E-Commerce"))).toHaveLength(1);
    expect(db.roles.find((row) => row.id === "role-ecom")).toMatchObject({ name: "E-Commerce", permissions: ["orders.view", "orders.edit"] });
    expect(db.audits[0]).toMatchObject({
      action: "role.update",
      before: { name: "E-Commerce Admin", permissions: ["orders.view"] },
      after: { name: "E-Commerce", permissions: ["orders.view", "orders.edit"] },
    });
  });

  it("keeps system roles read-only", async () => {
    const response = await put({ id: "role-super", name: "Super Admin", permissions: [] });
    expect(response.status).toBe(403);
    expect(db.roles.find((row) => row.id === "role-super")?.permissions).toEqual(["users.manage", "roles.manage"]);
  });
});
