import { describe, expect, it } from "vitest";
import { collectAllowedDatabaseIds, isAllowedDatabaseId } from "@/lib/accurate/allowlist";

describe("Accurate database allowlist", () => {
  it("accepts the id saved in settings", () => {
    const allowed = collectAllowedDatabaseIds({ settingsDatabaseId: " 123456789 " });
    expect(allowed).toEqual(["123456789"]);
    expect(isAllowedDatabaseId("123456789", allowed)).toBe(true);
  });

  it("accepts ACCURATE_DATABASE_ID and a comma-separated allowlist", () => {
    const allowed = collectAllowedDatabaseIds({
      envDatabaseId: "111",
      allowedDatabaseIds: "222, 333 ,444",
    });
    expect(allowed).toEqual(["111", "222", "333", "444"]);
    expect(isAllowedDatabaseId("333", allowed)).toBe(true);
    expect(isAllowedDatabaseId("999", allowed)).toBe(false);
  });

  it("drops non-digits and duplicates", () => {
    const allowed = collectAllowedDatabaseIds({
      settingsDatabaseId: "db-utama",
      envDatabaseId: "111",
      allowedDatabaseIds: "111, abc, 222, +3, 22 2",
    });
    expect(allowed).toEqual(["111", "222"]);
    expect(isAllowedDatabaseId("db-utama", allowed)).toBe(false);
    expect(isAllowedDatabaseId("abc", allowed)).toBe(false);
  });

  it("denies every id when nothing numeric is configured", () => {
    const allowed = collectAllowedDatabaseIds({
      settingsDatabaseId: "",
      envDatabaseId: "db-test",
      allowedDatabaseIds: " , ,",
    });
    expect(allowed).toEqual([]);
    expect(isAllowedDatabaseId("123456789", allowed)).toBe(false);
    expect(isAllowedDatabaseId(null, allowed)).toBe(false);
    expect(isAllowedDatabaseId("  ", ["123"])).toBe(false);
  });
});
