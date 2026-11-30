import { describe, expect, it } from "vitest";
import { appUrl } from "@/lib/env";
import { authLinkError, parseAuthLink, requestOrigin, setPasswordPath } from "@/lib/auth/links";

describe("invite and recovery links", () => {
  it("reads a PKCE code", () => {
    expect(parseAuthLink("?code=abc", "")).toEqual({ kind: "code", code: "abc" });
    expect(setPasswordPath("?code=abc")).toBe("/atur-sandi?code=abc");
  });

  it("reads a token_hash invite or recovery", () => {
    expect(parseAuthLink("?token_hash=th&type=invite")).toEqual({ kind: "otp", tokenHash: "th", type: "invite" });
    expect(parseAuthLink("?token_hash=th&type=recovery")).toEqual({ kind: "otp", tokenHash: "th", type: "recovery" });
  });

  it("reads hash-fragment tokens and keeps them on the set-password path", () => {
    const hash = "#access_token=at&refresh_token=rt&type=invite";
    expect(parseAuthLink("", hash)).toEqual({ kind: "session", accessToken: "at", refreshToken: "rt" });
    expect(setPasswordPath("", hash)).toBe(`/atur-sandi${hash}`);
  });

  it("ignores a normal login URL", () => {
    expect(parseAuthLink("", "")).toBeNull();
    expect(setPasswordPath("")).toBeNull();
  });

  it("explains an expired link", () => {
    expect(authLinkError("?error_code=otp_expired&type=invite")).toMatch(/kedaluwarsa/);
    expect(setPasswordPath("?error=access_denied&error_code=otp_expired")).toBe("/atur-sandi?error=access_denied&error_code=otp_expired");
  });

  it("accepts only an allow-listed host for invite and recovery redirects", () => {
    const envKeys = ["NEXT_PUBLIC_APP_URL", "VERCEL_URL", "VERCEL_BRANCH_URL", "VERCEL_PROJECT_PRODUCTION_URL"] as const;
    const saved = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
    process.env.NEXT_PUBLIC_APP_URL = "https://ecommerce.asiacommerce.id";
    delete process.env.VERCEL_URL;
    delete process.env.VERCEL_BRANCH_URL;
    delete process.env.VERCEL_PROJECT_PRODUCTION_URL;
    try {
      const app = appUrl();
      const evil = new Request("https://ecommerce.asiacommerce.id/masuk", {
        headers: { "x-forwarded-host": "evil.com", "x-forwarded-proto": "https" },
      });
      expect(requestOrigin(evil)).toBe(app);
      const userinfo = new Request("https://ecommerce.asiacommerce.id/masuk", {
        headers: { "x-forwarded-host": "ecommerce.asiacommerce.id@evil.com", "x-forwarded-proto": "https" },
      });
      expect(requestOrigin(userinfo)).toBe(app);
      const otherVercel = new Request("https://internal.example/masuk", {
        headers: { "x-forwarded-host": "not-this-deployment.vercel.app", "x-forwarded-proto": "https" },
      });
      expect(requestOrigin(otherVercel)).toBe(app);

      const configured = new Request("http://internal/masuk", {
        headers: { "x-forwarded-host": "ecommerce.asiacommerce.id", "x-forwarded-proto": "https" },
      });
      expect(requestOrigin(configured)).toBe("https://ecommerce.asiacommerce.id");

      process.env.VERCEL_URL = "jubelio-preview.vercel.app";
      const preview = new Request("http://internal/masuk", {
        headers: { "x-forwarded-host": "jubelio-preview.vercel.app", "x-forwarded-proto": "https" },
      });
      expect(requestOrigin(preview)).toBe("https://jubelio-preview.vercel.app");

      const local = new Request("http://internal/masuk", { headers: { "x-forwarded-host": "127.0.0.1:3847" } });
      expect(requestOrigin(local)).toBe("http://127.0.0.1:3847");
      const localhost = new Request("http://internal/masuk", { headers: { "x-forwarded-host": "localhost:3847" } });
      expect(requestOrigin(localhost)).toBe("http://localhost:3847");
    } finally {
      for (const key of envKeys) {
        if (saved[key] == null) delete process.env[key];
        else process.env[key] = saved[key];
      }
    }
  });
});
