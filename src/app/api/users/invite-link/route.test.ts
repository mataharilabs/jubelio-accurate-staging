import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({
  cookies: vi.fn(),
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(),
}));

import { cookies } from "next/headers";
import { createClient } from "@supabase/supabase-js";
import { createSessionToken, SESSION_COOKIE } from "@/lib/auth/session";
import { INVITE_LINK_HAS_PASSWORD } from "@/lib/access/invite-link";
import { POST } from "@/app/api/users/invite-link/route";

const generateLink = vi.fn();
const listAuthUsers = vi.fn();
const inviteUserByEmail = vi.fn();

type Row = Record<string, unknown>;
const db = { roles: [] as Row[], users: [] as Row[], audits: [] as Row[] };

const envKeys = [
  "SUPABASE_URL",
  "SUPABASE_ANON_KEY",
  "SUPABASE_SERVICE_ROLE_KEY",
  "NEXT_PUBLIC_SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_ANON_KEY",
  "NEXT_PUBLIC_APP_URL",
  "AUTH_SECRET",
] as const;
const savedEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));

function from(table: string) {
  let inserted: Row | null = null;
  const builder: Record<string, unknown> = {};
  const rows = () => (table === "roles" ? db.roles : table === "app_users" ? db.users : []);
  builder.select = () => builder;
  builder.order = () => builder;
  builder.eq = (column: string, value: unknown) => {
    builder.__filter = [column, value];
    return builder;
  };
  builder.insert = (next: Row) => {
    inserted = next;
    if (table === "audit_log") db.audits.push(next);
    return Promise.resolve({ data: null, error: null });
  };
  const result = () => {
    const filter = builder.__filter as [string, unknown] | undefined;
    const data = filter ? rows().filter((row) => row[filter[0]] === filter[1]) : rows();
    return { data: inserted ? null : data, error: null };
  };
  builder.maybeSingle = () => Promise.resolve({ data: (result().data as Row[] | null)?.[0] ?? null, error: null });
  builder.then = (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) =>
    Promise.resolve(result()).then(resolve, reject);
  return builder;
}

function post(body: unknown) {
  return POST(new Request("https://ecommerce.asiacommerce.id/api/users/invite-link", {
    method: "POST",
    headers: { "content-type": "application/json", host: "ecommerce.asiacommerce.id" },
    body: JSON.stringify(body),
  }));
}

async function signIn(email: string) {
  const token = await createSessionToken(email, "supabase");
  vi.mocked(cookies).mockResolvedValue({
    get: (name: string) => (name === SESSION_COOKIE ? { value: token } : undefined),
  } as never);
}

describe("POST /api/users/invite-link", () => {
  beforeEach(async () => {
    process.env.SUPABASE_URL = "https://example.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    process.env.SUPABASE_ANON_KEY = "anon-test-key";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-test-key";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test-key";
    process.env.NEXT_PUBLIC_APP_URL = "https://ecommerce.asiacommerce.id";
    process.env.AUTH_SECRET = "invite-link-route-test-secret";
    db.roles = [{ id: "role-super", name: "Super Admin", permissions: ["users.manage"], is_system: true }];
    db.users = [
      { id: "u-admin", email: "admin@example.com", display_name: "", role_id: "role-super", active: true, roles: { name: "Super Admin" } },
      { id: "u-rafika", email: "rafika@example.com", display_name: "", role_id: "role-super", active: true, roles: { name: "Super Admin" } },
      { id: "u-baru", email: "baru@example.com", display_name: "", role_id: "role-super", active: true, roles: { name: "Super Admin" } },
    ];
    db.audits = [];
    generateLink.mockReset();
    listAuthUsers.mockReset();
    inviteUserByEmail.mockReset();
    generateLink.mockResolvedValue({
      data: {
        properties: {
          hashed_token: "hashed-token-secret",
          verification_type: "invite",
          action_link: "https://example.supabase.co/auth/v1/verify?token=hashed-token-secret",
        },
        user: {},
      },
      error: null,
    });
    listAuthUsers.mockResolvedValue({
      data: {
        users: [
          { email: "admin@example.com", last_sign_in_at: "2026-12-01T00:00:00Z" },
          { email: "rafika@example.com", invited_at: "2026-12-15T08:37:11Z", last_sign_in_at: null },
        ],
        nextPage: null,
      },
      error: null,
    });
    vi.mocked(createClient).mockReset();
    vi.mocked(createClient).mockImplementation(() => ({
      from,
      auth: { admin: { generateLink, listUsers: listAuthUsers, inviteUserByEmail }, resetPasswordForEmail: vi.fn() },
    }) as never);
    await signIn("admin@example.com");
  });

  afterEach(() => {
    for (const key of envKeys) {
      if (savedEnv[key] == null) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  });

  it("requires users.manage", async () => {
    db.roles[0].permissions = ["dashboard.view"];
    const response = await post({ email: "rafika@example.com" });
    expect(response.status).toBe(403);
    expect(generateLink).not.toHaveBeenCalled();
  });

  it("returns 404 for an email that is not an app user", async () => {
    const response = await post({ email: "asing@example.com" });
    expect(response.status).toBe(404);
    expect(generateLink).not.toHaveBeenCalled();
  });

  it("builds an /atur-sandi link for an invited user without a password and sends no email", async () => {
    const response = await post({ email: "  Rafika@Example.com " });
    expect(response.status).toBe(200);
    const body = await response.json() as { link: string; type: string };
    expect(body.type).toBe("invite");
    expect(body.link).toBe("https://ecommerce.asiacommerce.id/atur-sandi?token_hash=hashed-token-secret&type=invite");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(generateLink).toHaveBeenCalledWith({
      type: "invite",
      email: "rafika@example.com",
      options: { redirectTo: "https://ecommerce.asiacommerce.id/masuk" },
    });
    expect(inviteUserByEmail).not.toHaveBeenCalled();
    expect(db.audits).toHaveLength(1);
    expect(db.audits[0]).toMatchObject({ action: "user.invite_link", entity_id: "rafika@example.com" });
    expect(JSON.stringify(db.audits)).not.toContain("hashed-token-secret");
  });

  it("creates the Auth user with type invite when there is no Auth account yet", async () => {
    const response = await post({ email: "baru@example.com" });
    expect(response.status).toBe(200);
    expect(generateLink).toHaveBeenCalledWith(expect.objectContaining({ type: "invite", email: "baru@example.com" }));
    expect(db.audits[0]).toMatchObject({ action: "user.invite_link", after: { createdAuthUser: true } });
  });

  it("falls back to recovery when Supabase refuses invite for an existing user", async () => {
    generateLink
      .mockResolvedValueOnce({ data: { properties: null, user: null }, error: { message: "A user with this email address has already been registered", status: 422, code: "email_exists" } })
      .mockResolvedValueOnce({ data: { properties: { hashed_token: "recovery-hash", verification_type: "recovery" }, user: {} }, error: null });
    const response = await post({ email: "rafika@example.com" });
    expect(response.status).toBe(200);
    const body = await response.json() as { link: string; type: string };
    expect(body.type).toBe("recovery");
    expect(body.link).toBe("https://ecommerce.asiacommerce.id/atur-sandi?token_hash=recovery-hash&type=recovery");
  });

  it("refuses a user who already has a password", async () => {
    db.users.push({ id: "u-admin2", email: "admin@example.com", display_name: "", role_id: "role-super", active: true });
    const response = await post({ email: "admin@example.com" });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: INVITE_LINK_HAS_PASSWORD });
    expect(generateLink).not.toHaveBeenCalled();
    expect(db.audits).toHaveLength(0);
  });
});
