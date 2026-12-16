import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({
  inviteUserByEmail: vi.fn(),
  resetPasswordForEmail: vi.fn(),
  listUsers: vi.fn(),
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => ({
    auth: {
      admin: { inviteUserByEmail: auth.inviteUserByEmail, listUsers: auth.listUsers },
      resetPasswordForEmail: auth.resetPasswordForEmail,
    },
  })),
}));

import { createClient } from "@supabase/supabase-js";
import { InviteMailError, InviteRateLimitError, authStatusByEmail, inviteOrRecover } from "@/lib/access/invite";
import { INVITE_RATE_LIMITED, INVITE_SAVE_MAIL_FAILED } from "@/lib/access/invite-status";

const { inviteUserByEmail, resetPasswordForEmail, listUsers } = auth;

const envKeys = ["SUPABASE_URL", "SUPABASE_ANON_KEY", "SUPABASE_SERVICE_ROLE_KEY", "NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY"] as const;
const savedEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
const redirectTo = "https://preview.example/masuk";

describe("invite or recover", () => {
  beforeEach(() => {
    process.env.SUPABASE_URL = "https://example.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    process.env.SUPABASE_ANON_KEY = "anon-test-key";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-test-key";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test-key";
    inviteUserByEmail.mockReset();
    resetPasswordForEmail.mockReset();
    listUsers.mockReset();
    inviteUserByEmail.mockResolvedValue({
      data: { user: { email: "new.user@example.com", action_link: "https://example.supabase.co/verify?token=super-secret-token" } },
      error: null,
    });
    resetPasswordForEmail.mockResolvedValue({ data: {}, error: null });
  });

  afterEach(() => {
    for (const key of envKeys) {
      if (savedEnv[key] == null) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  });

  it("invites with the normalized email and does not return the action link", async () => {
    await expect(inviteOrRecover("  New.User@Example.com ", redirectTo)).resolves.toBe("sent");
    expect(inviteUserByEmail).toHaveBeenCalledWith("new.user@example.com", { redirectTo });
    expect(resetPasswordForEmail).not.toHaveBeenCalled();
    expect(createClient).toHaveBeenCalledWith("https://example.supabase.co", "service-role-test-key", {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  });

  it("sends recovery when Auth says the user already exists", async () => {
    inviteUserByEmail.mockResolvedValue({
      data: { user: null },
      error: { message: "A user with this email address has already been registered", status: 422, code: "email_exists" },
    });
    await expect(inviteOrRecover("gio@example.com", redirectTo)).resolves.toBe("recovered");
    expect(resetPasswordForEmail).toHaveBeenCalledWith("gio@example.com", { redirectTo });
  });

  it("reports the Supabase email rate limit on invite with its own message", async () => {
    inviteUserByEmail.mockResolvedValue({
      data: { user: null },
      error: { message: "email rate limit exceeded", status: 429, code: "over_email_send_rate_limit" },
    });
    await expect(inviteOrRecover("ananda@example.com", redirectTo)).rejects.toBeInstanceOf(InviteRateLimitError);
    await expect(inviteOrRecover("ananda@example.com", redirectTo)).rejects.toThrow(INVITE_RATE_LIMITED);
    expect(resetPasswordForEmail).not.toHaveBeenCalled();
  });

  it("reports the Supabase email rate limit on recovery with its own message", async () => {
    inviteUserByEmail.mockResolvedValue({
      data: { user: null },
      error: { message: "A user with this email address has already been registered", status: 422, code: "email_exists" },
    });
    resetPasswordForEmail.mockResolvedValue({ data: null, error: { message: "email rate limit exceeded", status: 429, code: "over_email_send_rate_limit" } });
    await expect(inviteOrRecover("rafika@example.com", redirectTo)).rejects.toBeInstanceOf(InviteRateLimitError);
    await expect(inviteOrRecover("rafika@example.com", redirectTo)).rejects.toThrow(INVITE_RATE_LIMITED);
  });

  it("turns a mail failure into the Indonesian error without the provider payload", async () => {
    inviteUserByEmail.mockRejectedValue(new Error("token=super-secret-token"));
    await expect(inviteOrRecover("new.user@example.com", redirectTo)).rejects.toBeInstanceOf(InviteMailError);
    await expect(inviteOrRecover("new.user@example.com", redirectTo)).rejects.toThrow(INVITE_SAVE_MAIL_FAILED);
    await expect(inviteOrRecover("new.user@example.com", redirectTo)).rejects.not.toThrow(/super-secret-token/);
  });
});

describe("auth status lookup", () => {
  beforeEach(() => {
    process.env.SUPABASE_URL = "https://example.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    process.env.SUPABASE_ANON_KEY = "anon-test-key";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-test-key";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test-key";
    listUsers.mockReset();
  });

  afterEach(() => {
    for (const key of envKeys) {
      if (savedEnv[key] == null) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  });

  it("reads every page and keeps only status plus last sign-in", async () => {
    const page = Array.from({ length: 1000 }, (_, index) => ({
      email: `user${index}@example.com`,
      last_sign_in_at: "2026-11-01T00:00:00.000Z",
      action_link: "https://example.supabase.co/verify?token=super-secret-token",
    }));
    listUsers
      .mockResolvedValueOnce({ data: { users: page, aud: "authenticated", nextPage: 2, lastPage: 2, total: 1002 }, error: null })
      .mockResolvedValueOnce({
        data: {
          users: [
            { email: "Invited@Example.com", invited_at: "2026-11-30T04:57:00.000Z" },
            { email: "confirmed@example.com" },
          ],
          aud: "authenticated",
          nextPage: null,
          lastPage: 2,
          total: 1002,
        },
        error: null,
      });
    const lookup = await authStatusByEmail();
    expect(lookup.complete).toBe(true);
    expect(lookup.statuses.size).toBe(1002);
    expect(lookup.statuses.get("user0@example.com")).toEqual({ status: "signed_in", lastSignInAt: "2026-11-01T00:00:00.000Z" });
    expect(lookup.statuses.get("invited@example.com")).toEqual({ status: "invited", lastSignInAt: null });
    expect(lookup.statuses.get("confirmed@example.com")).toEqual({ status: "account", lastSignInAt: null });
    expect(JSON.stringify([...lookup.statuses.values()])).not.toContain("super-secret-token");
    expect(listUsers).toHaveBeenNthCalledWith(1, { page: 1, perPage: 1000 });
    expect(listUsers).toHaveBeenNthCalledWith(2, { page: 2, perPage: 1000 });
  });

  it("follows nextPage when a page is shorter than requested", async () => {
    listUsers
      .mockResolvedValueOnce({
        data: { users: [{ email: "a@example.com", last_sign_in_at: "2026-01-01T00:00:00.000Z" }], aud: "authenticated", nextPage: 2, lastPage: 2, total: 2 },
        error: null,
      })
      .mockResolvedValueOnce({
        data: { users: [{ email: "b@example.com", invited_at: "2026-01-02T00:00:00.000Z" }], aud: "authenticated", nextPage: null, lastPage: 2, total: 2 },
        error: null,
      });
    const lookup = await authStatusByEmail();
    expect(lookup.complete).toBe(true);
    expect(lookup.statuses.get("a@example.com")?.status).toBe("signed_in");
    expect(lookup.statuses.get("b@example.com")?.status).toBe("invited");
    expect(listUsers).toHaveBeenCalledTimes(2);
  });

  it("marks a lookup incomplete when another page cannot be read", async () => {
    listUsers.mockResolvedValue({
      data: { users: [{ email: "a@example.com", last_sign_in_at: "2026-01-01T00:00:00.000Z" }], aud: "authenticated", nextPage: 2, lastPage: 2, total: 2 },
      error: { message: "unavailable", status: 500 },
    });
    await expect(authStatusByEmail()).resolves.toMatchObject({ complete: false });

    listUsers.mockResolvedValue({
      data: { users: [{ email: "a@example.com", last_sign_in_at: "2026-01-01T00:00:00.000Z" }], aud: "authenticated", nextPage: 1, lastPage: 2, total: 2 },
      error: null,
    });
    const stuck = await authStatusByEmail();
    expect(stuck.complete).toBe(false);
    expect(stuck.statuses.get("a@example.com")?.status).toBe("signed_in");

    listUsers.mockRejectedValue(new Error("network"));
    await expect(authStatusByEmail()).resolves.toMatchObject({ complete: false });
  });
});
