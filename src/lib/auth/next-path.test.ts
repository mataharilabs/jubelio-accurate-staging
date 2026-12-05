import { describe, expect, it } from "vitest";
import { loginHref, safeNextPath } from "@/lib/auth/next-path";

describe("safeNextPath", () => {
  it("keeps a relative path, query, and hash", () => {
    expect(safeNextPath("/integrasi/accurate")).toBe("/integrasi/accurate");
    expect(safeNextPath("/integrasi/accurate?databaseId=123456")).toBe("/integrasi/accurate?databaseId=123456");
    expect(safeNextPath("/pengaturan/accurate?databaseId=99#database")).toBe("/pengaturan/accurate?databaseId=99#database");
    expect(safeNextPath("  /tentang  ")).toBe("/tentang");
    expect(safeNextPath("/")).toBe("/");
  });

  it("normalizes a same-origin path that walks through /masuk", () => {
    expect(safeNextPath("/masuk/../integrasi/accurate?databaseId=7")).toBe("/integrasi/accurate?databaseId=7");
  });

  it("rejects open redirects and the login page itself", () => {
    expect(safeNextPath(null)).toBeNull();
    expect(safeNextPath("")).toBeNull();
    expect(safeNextPath("integrasi/accurate")).toBeNull();
    expect(safeNextPath("//evil.com")).toBeNull();
    expect(safeNextPath("///evil.com")).toBeNull();
    expect(safeNextPath("//evil.com/integrasi")).toBeNull();
    expect(safeNextPath("https://evil.com")).toBeNull();
    expect(safeNextPath("http://evil.com/integrasi")).toBeNull();
    expect(safeNextPath("/\\evil.com")).toBeNull();
    expect(safeNextPath("/\\\\evil.com")).toBeNull();
    expect(safeNextPath("/%2f%2fevil.com")).toBeNull();
    expect(safeNextPath("/%5Cevil.com")).toBeNull();
    expect(safeNextPath("/integrasi/accurate?x=%0d%0aSet-Cookie")).toBeNull();
    expect(safeNextPath("/masuk")).toBeNull();
    expect(safeNextPath("/masuk?next=/tentang")).toBeNull();
    expect(safeNextPath("/masuk/lanjut")).toBeNull();
    expect(safeNextPath("javascript:alert(1)")).toBeNull();
  });

  it("builds a login link only for a safe path", () => {
    expect(loginHref("/integrasi/accurate?databaseId=42")).toBe("/masuk?next=%2Fintegrasi%2Faccurate%3FdatabaseId%3D42");
    expect(loginHref("//evil.com")).toBe("/masuk");
  });
});
