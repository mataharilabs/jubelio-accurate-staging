import { describe, expect, it } from "vitest";
import { looksLikeOrderNo, pageSlice, parseListPage } from "@/lib/list-page";

describe("parseListPage", () => {
  it("reads page, size, and search", () => {
    const params = new URLSearchParams({ page: "2", limit: "50", q: "  abc  " });
    expect(parseListPage(params)).toEqual({ page: 2, pageSize: 50, q: "abc" });
  });

  it("falls back when the size is not allowed", () => {
    expect(parseListPage(new URLSearchParams({ pageSize: "30" })).pageSize).toBe(25);
  });
});

describe("pageSlice", () => {
  it("returns the requested window and total", () => {
    const rows = Array.from({ length: 30 }, (_, index) => index);
    expect(pageSlice(rows, 1, 25)).toEqual({ rows: rows.slice(25), total: 30, page: 1, pageSize: 25 });
  });
});

describe("looksLikeOrderNo", () => {
  it("treats long digit strings as order numbers", () => {
    expect(looksLikeOrderNo("12198925018-12275343513")).toBe(true);
    expect(looksLikeOrderNo("SKU-1")).toBe(false);
    expect(looksLikeOrderNo("kaos")).toBe(false);
  });
});
