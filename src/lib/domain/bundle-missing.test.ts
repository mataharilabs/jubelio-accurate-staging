import { describe, expect, it } from "vitest";
import { affectedBundleOrders, summarizeMissingBundles } from "@/lib/domain/bundle-missing";
import { openBobotReviewsForBundle, openBobotReviewsWithoutComponents } from "@/lib/domain/bundle-reviews";
import { chunkDateRange, formatDayRange } from "@/lib/domain/pull-range";
import type { ReviewItem } from "@/lib/db/types";

describe("missing bundle summary", () => {
  const lines = [
    { bundleKey: "INDUK-A", sku: "A", missingWeight: true, versionId: "v1", day: "2026-11-11" },
    { bundleKey: "INDUK-B", sku: "B", missingWeight: true, versionId: "v1", day: "2026-11-11" },
    { bundleKey: "INDUK-A", sku: "A", missingWeight: true, versionId: "v2", day: "2026-11-30" },
    { bundleKey: "ADA-A", sku: "A", missingWeight: true, versionId: "v3", day: "2026-11-12" },
    { bundleKey: "LAIN", sku: "LAIN", missingWeight: true, versionId: "v4", day: "2026-11-01" },
    { bundleKey: "INDUK-A", sku: "A", missingWeight: false, versionId: "v5", day: "2026-10-01" },
  ];

  it("groups components, counts distinct orders, and skips paket that already have rows", () => {
    expect(summarizeMissingBundles(lines, new Set(["ADA"]))).toEqual([{
      bundleSku: "INDUK",
      componentSkus: ["A", "B"],
      orders: 2,
      firstDay: "2026-11-11",
      lastDay: "2026-11-30",
    }]);
  });
});

describe("affected bundle orders", () => {
  it("counts current lines whose bundle key starts with the paket sku", () => {
    expect(affectedBundleOrders([
      { bundleKey: "INDUK-A", versionId: "v1", day: "2026-11-30" },
      { bundleKey: "INDUK-B", versionId: "v1", day: "2026-11-30" },
      { bundleKey: "INDUK-A", versionId: "v2", day: "2026-11-11" },
      { bundleKey: "LAIN-A", versionId: "v3", day: "2026-12-01" },
    ], ["INDUK"])).toEqual({ orders: 2, firstDay: "2026-11-11", lastDay: "2026-11-30" });
  });
});

function review(id: string, bundleKey: string, sku: string, status: ReviewItem["status"] = "open"): ReviewItem {
  return { id, kind: "bobot", rawKey: bundleKey, detail: { bundleKey, sku }, status };
}

describe("bobot review closing", () => {
  const reviews = [
    review("1", "INDUK-A", "A"),
    review("2", "INDUK-B", "B"),
    review("3", "LAIN-A", "A"),
    review("4", "INDUK-A", "A", "resolved"),
    { id: "5", kind: "province" as const, rawKey: "BALI", detail: { province: "BALI" }, status: "open" as const },
  ];

  it("selects open reviews whose parent is the saved paket", () => {
    expect(openBobotReviewsForBundle(reviews, "INDUK").map((row) => row.id)).toEqual(["1", "2"]);
  });

  it("hides open reviews whose parent already has components", () => {
    expect(openBobotReviewsWithoutComponents(reviews, new Set(["INDUK"])).map((row) => row.id)).toEqual(["3"]);
  });
});

describe("pull windows", () => {
  it("keeps a short range in one request and splits past 62 days", () => {
    expect(chunkDateRange("2026-11-11", "2026-11-30")).toEqual([{ from: "2026-11-11", to: "2026-11-30" }]);
    expect(chunkDateRange("2026-01-01", "2026-03-04")).toEqual([
      { from: "2026-01-01", to: "2026-03-03" },
      { from: "2026-03-04", to: "2026-03-04" },
    ]);
    expect(chunkDateRange("2026-03-04", "2026-01-01")).toEqual([]);
  });

  it("formats the affected date span", () => {
    expect(formatDayRange("2026-11-11", "2026-11-30")).toBe("11/11/2026–30/11/2026");
    expect(formatDayRange("2026-11-11", "2026-11-11")).toBe("11/11/2026");
  });
});
