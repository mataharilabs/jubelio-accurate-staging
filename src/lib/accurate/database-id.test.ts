import { describe, expect, it } from "vitest";
import { canonicalIntegrationSearch, validDatabaseId } from "@/lib/accurate/database-id";

describe("validDatabaseId", () => {
  it("accepts a numeric database id", () => {
    expect(validDatabaseId("123456789")).toBe("123456789");
    expect(validDatabaseId("  42  ")).toBe("42");
    expect(validDatabaseId("0")).toBe("0");
    expect(validDatabaseId("000123")).toBe("000123");
  });

  it("ignores anything that is not digits", () => {
    expect(validDatabaseId(null)).toBeNull();
    expect(validDatabaseId(undefined)).toBeNull();
    expect(validDatabaseId("")).toBeNull();
    expect(validDatabaseId("   ")).toBeNull();
    expect(validDatabaseId("123abc")).toBeNull();
    expect(validDatabaseId("12 34")).toBeNull();
    expect(validDatabaseId("123.0")).toBeNull();
    expect(validDatabaseId("+123")).toBeNull();
    expect(validDatabaseId("-1")).toBeNull();
    expect(validDatabaseId("1e2")).toBeNull();
    expect(validDatabaseId("123/4")).toBeNull();
    expect(validDatabaseId("databaseId=1")).toBeNull();
    expect(validDatabaseId("1".repeat(33))).toBeNull();
  });

  it("keeps only a single numeric databaseId on the integration URL", () => {
    expect(canonicalIntegrationSearch(new URLSearchParams())).toBe("");
    expect(canonicalIntegrationSearch(new URLSearchParams("databaseId=123456"))).toBe("databaseId=123456");
    expect(canonicalIntegrationSearch(new URLSearchParams("databaseId=not-a-number"))).toBe("");
    expect(canonicalIntegrationSearch(new URLSearchParams("databaseId=123&evil=%3Cscript%3E"))).toBe("databaseId=123");
    expect(canonicalIntegrationSearch(new URLSearchParams("databaseId=123&databaseId=456"))).toBe("");
  });
});
