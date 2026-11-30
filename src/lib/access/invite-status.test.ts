import { describe, expect, it } from "vitest";
import {
  authStatusFor,
  authStatusLabel,
  canResendInvite,
  inviteToast,
  isExistingAuthUser,
  normalizeEmail,
} from "@/lib/access/invite-status";

describe("auth status", () => {
  it("maps no Auth user, an invite, a sign-in, and a preconfirmed account", () => {
    expect(authStatusFor(null)).toBe("none");
    expect(authStatusLabel("none")).toBe("Belum punya akun");

    expect(authStatusFor({ invited_at: "2026-11-30T04:57:00.000Z" })).toBe("invited");
    expect(authStatusFor({ confirmation_sent_at: "2026-11-30T04:57:00.000Z" })).toBe("invited");
    expect(authStatusFor({ recovery_sent_at: "2026-11-30T04:57:00.000Z" })).toBe("invited");
    expect(authStatusLabel("invited")).toBe("Undangan terkirim");

    expect(authStatusFor({
      invited_at: "2026-11-30T04:57:00.000Z",
      last_sign_in_at: "2026-11-30T06:00:00.000Z",
    })).toBe("signed_in");
    expect(authStatusLabel("signed_in")).toBe("Sudah login");

    expect(authStatusFor({})).toBe("account");
    expect(authStatusLabel("account")).toBe("Punya akun");
    expect(canResendInvite(undefined)).toBe(false);
    expect(canResendInvite("signed_in")).toBe(false);
    expect(canResendInvite("none")).toBe(true);
    expect(canResendInvite("invited")).toBe(true);
    expect(canResendInvite("account")).toBe(true);
  });
});

describe("existing Auth user", () => {
  it("matches the code or the message, and ignores a bare 422", () => {
    expect(isExistingAuthUser({ code: "email_exists", message: "Unprocessable", status: 422 })).toBe(true);
    expect(isExistingAuthUser({ code: "user_already_exists", status: 422 })).toBe(true);
    expect(isExistingAuthUser({ message: "User already registered", status: 422 })).toBe(true);
    expect(isExistingAuthUser({ message: "A user with this email address has already been registered", status: 422 })).toBe(true);
    expect(isExistingAuthUser({ message: "Invalid email", status: 422, code: "validation_failed" })).toBe(false);
    expect(isExistingAuthUser({ message: "smtp down", status: 500 })).toBe(false);
    expect(isExistingAuthUser(null)).toBe(false);
  });
});

describe("invite copy", () => {
  it("uses the sent and recovered toasts", () => {
    expect(normalizeEmail("  New.User@Example.com ")).toBe("new.user@example.com");
    expect(inviteToast("sent", "new.user@example.com", "save")).toBe("Pengguna disimpan. Undangan masuk dikirim ke new.user@example.com.");
    expect(inviteToast("recovered", "new.user@example.com", "save")).toBe("Pengguna sudah punya akun. Tautan atur sandi dikirim ke new.user@example.com.");
    expect(inviteToast("sent", "new.user@example.com", "resend")).toBe("Undangan dikirim ulang ke new.user@example.com.");
    expect(inviteToast("recovered", "new.user@example.com", "resend")).toBe("Pengguna sudah punya akun. Tautan atur sandi dikirim ke new.user@example.com.");
  });
});
