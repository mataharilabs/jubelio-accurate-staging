import { describe, expect, it } from "vitest";
import type { CostPoint } from "@/lib/products/cost";
import {
  autoRefreshMonths,
  buildRefreshPlan,
  checkRefreshMonth,
  dailyRefreshDone,
  dailyRefreshWork,
  isMonthClosed,
  manualSavedAfter,
  selectableMonths,
  wibDayStart,
} from "@/lib/products/hpp-refresh";

const CLOSE = "2026-09-30";

function cost(sku: string, periodMonth: string, unitCost: number, source: "accurate" | "manual", fetchedAt = "2026-11-04T03:00:00Z"): CostPoint {
  return { sku, periodMonth, unitCost, source, fetchedAt };
}

describe("tutup buku and months", () => {
  it("treats a month as closed when its first day is on or before the close date", () => {
    expect(isMonthClosed("2026-09-01", CLOSE)).toBe(true);
    expect(isMonthClosed("2026-10-01", CLOSE)).toBe(false);
    expect(isMonthClosed("2026-10-01", "2026-10-15")).toBe(true);
    expect(isMonthClosed("2026-10-01", "")).toBe(false);
    expect(isMonthClosed("2026-10-01", null)).toBe(false);
  });

  it("refreshes last month and this month automatically, never a closed month", () => {
    expect(autoRefreshMonths("2026-12-12", CLOSE)).toEqual(["2026-11-01", "2026-12-01"]);
    expect(autoRefreshMonths("2026-12-12", "2026-11-30")).toEqual(["2026-12-01"]);
    expect(autoRefreshMonths("2026-12-12", "2026-12-31")).toEqual([]);
    // January looks back across the year boundary, and September has no snapshot yet.
    expect(autoRefreshMonths("2027-01-05", CLOSE)).toEqual(["2026-12-01", "2027-01-01"]);
    expect(autoRefreshMonths("2026-10-15", "")).toEqual(["2026-10-01"]);
  });

  it("offers only open months from October 2026 to the current month", () => {
    expect(selectableMonths("2026-12-12", CLOSE)).toEqual(["2026-10-01", "2026-11-01", "2026-12-01"]);
    expect(selectableMonths("2026-12-12", "2026-10-31")).toEqual(["2026-11-01", "2026-12-01"]);
    expect(selectableMonths("2026-12-12", "2026-12-31")).toEqual([]);
  });

  it("validates a month picked by hand", () => {
    expect(checkRefreshMonth("2026-10", "2026-12-12", CLOSE)).toBe("2026-10-01");
    expect(checkRefreshMonth("2026-10-01", "2026-12-12", CLOSE)).toBe("2026-10-01");
    expect(() => checkRefreshMonth("2026-09", "2026-12-12", CLOSE)).toThrow(/tutup buku/);
    expect(() => checkRefreshMonth("2026-10", "2026-12-12", "2026-10-31")).toThrow(/tutup buku/);
    expect(() => checkRefreshMonth("2027-01", "2026-12-12", CLOSE)).toThrow(/belum dimulai/);
    expect(() => checkRefreshMonth("2026-13", "2026-12-12", CLOSE)).toThrow(/tidak valid/);
    expect(() => checkRefreshMonth("abc", "2026-12-12", CLOSE)).toThrow(/tidak valid/);
    expect(() => checkRefreshMonth("2026-08", "2026-12-12", "")).toThrow(/Oktober 2026/);
  });
});

describe("daily refresh work", () => {
  const today = "2026-12-12";
  const rows = [
    cost("OLD", "2026-11-01", 10, "accurate", "2026-12-11T10:00:00Z"),
    cost("OLD", "2026-12-01", 10, "accurate", "2026-12-11T10:00:00Z"),
    cost("TODAY", "2026-12-01", 10, "accurate", "2026-12-12T01:00:00+07:00"),
    cost("MAN", "2026-12-01", 5, "manual", "2026-12-01T00:00:00Z"),
    cost("MAN", "2026-12-01", 10, "accurate", "2026-12-01T00:00:00Z"),
    cost("OCT", "2026-10-01", 10, "accurate", "2026-11-04T00:00:00Z"),
    cost("NONE", "2026-11-01", 10, "manual", "2026-11-04T00:00:00Z"),
  ];

  it("re-reads Accurate rows older than today for last month and this month only", () => {
    const work = dailyRefreshWork(today, CLOSE, ["OLD", "TODAY", "MAN", "OCT", "NEW"], rows);
    expect(work).toEqual([
      { periodMonth: "2026-11-01", sku: "OLD" },
      { periodMonth: "2026-12-01", sku: "OLD" },
    ]);
  });

  it("never touches a SKU that has a manual row for that month", () => {
    const work = dailyRefreshWork(today, CLOSE, ["MAN"], rows);
    expect(work).toEqual([]);
  });

  it("stops entirely once those months are closed", () => {
    expect(dailyRefreshWork(today, "2026-12-31", ["OLD"], rows)).toEqual([]);
    expect(dailyRefreshWork(today, "2026-11-30", ["OLD"], rows)).toEqual([{ periodMonth: "2026-12-01", sku: "OLD" }]);
  });

  it("counts the day in WIB", () => {
    expect(wibDayStart("2026-12-12")).toBe(Date.parse("2026-12-11T17:00:00Z"));
    const early = [cost("A", "2026-12-01", 1, "accurate", "2026-12-11T17:30:00Z")];
    expect(dailyRefreshWork(today, CLOSE, ["A"], early)).toEqual([]);
    const late = [cost("A", "2026-12-01", 1, "accurate", "2026-12-11T16:30:00Z")];
    expect(dailyRefreshWork(today, CLOSE, ["A"], late)).toEqual([{ periodMonth: "2026-12-01", sku: "A" }]);
  });

  it("runs once a day: a finished cron run that started today ends it", () => {
    expect(dailyRefreshDone([{ mode: "cron", status: "done", startedAt: "2026-12-12T00:10:00+07:00" }], today)).toBe(true);
    expect(dailyRefreshDone([{ mode: "cron", status: "done", startedAt: "2026-12-11T23:50:00+07:00" }], today)).toBe(false);
    expect(dailyRefreshDone([{ mode: "cron", status: "failed", startedAt: "2026-12-12T08:00:00+07:00" }], today)).toBe(false);
    expect(dailyRefreshDone([{ mode: "preview", status: "done", startedAt: "2026-12-12T08:00:00+07:00" }], today)).toBe(false);
  });
});

describe("refresh plan", () => {
  const month = "2026-10-01";
  const existing = [
    cost("SAME", month, 100, "accurate"),
    cost("UP", month, 100, "accurate"),
    cost("MAN", month, 50, "manual"),
    cost("MAN", month, 60, "accurate"),
    cost("MANSAME", month, 80, "manual"),
    cost("NOV", "2026-11-01", 999, "accurate"),
  ];
  const readings = [
    { sku: "SAME", itemId: "1", found: true, unitCost: 100 },
    { sku: "UP", itemId: "2", found: true, unitCost: 130 },
    { sku: "MAN", itemId: "3", found: true, unitCost: 70 },
    { sku: "MANSAME", itemId: "4", found: true, unitCost: 80 },
    { sku: "NEW", itemId: "5", found: true, unitCost: 30 },
    { sku: "GONE", itemId: null, found: false, unitCost: null },
    { sku: "NOV", itemId: "6", found: true, unitCost: 1000 },
  ];

  it("counts changes, totals before and after, and the manual rows that get replaced", () => {
    const { summary, writes } = buildRefreshPlan(month, 8, 1, readings, existing);
    expect(summary.skus).toBe(8);
    expect(summary.read).toBe(6);
    expect(summary.notFound).toBe(1);
    expect(summary.errors).toBe(1);
    expect(summary.added).toBe(2);
    expect(summary.changed).toBe(4);
    expect(summary.unchanged).toBe(2); // SAME, and MANSAME whose manual value already equals Accurate
    expect(summary.manualReplaced).toBe(2);
    expect(summary.manualRows).toEqual([
      { sku: "MAN", manual: 50, accurate: 70 },
      { sku: "MANSAME", manual: 80, accurate: 80 },
    ]);
    // Before: 100 + 100 + 50 (manual wins) + 80 + 0 (new) + 0 (NOV has no October row). After: 100 + 130 + 70 + 80 + 30 + 1000.
    expect(summary.totalBefore).toBe(330);
    expect(summary.totalAfter).toBe(1410);
    expect(summary.topChanges[0].sku).toBe("NOV");
    expect(summary.appliedAt).toBeNull();
    expect(writes.map((row) => row.sku).sort()).toEqual(["MAN", "MANSAME", "NEW", "NOV", "UP"]);
    expect(summary.toWrite).toBe(5);
    expect(writes.find((row) => row.sku === "MAN")).toMatchObject({ before: 50, beforeSource: "manual", unitCost: 70 });
  });

  it("treats an Accurate 0 reading as HPP belum ada", () => {
    const { summary, writes } = buildRefreshPlan(month, 1, 0, [{ sku: "ZERO", itemId: "9", found: true, unitCost: 0 }], existing);
    expect(summary.notFound).toBe(1);
    expect(summary.read).toBe(0);
    expect(writes).toEqual([]);
  });

  it("writes nothing when every SKU already matches Accurate", () => {
    const { summary, writes } = buildRefreshPlan(month, 1, 0, [readings[0]], existing);
    expect(writes).toEqual([]);
    expect(summary.toWrite).toBe(0);
    expect(summary.changed).toBe(0);
    expect(summary.totalBefore).toBe(summary.totalAfter);
  });

  it("finds manual rows saved after the preview was read", () => {
    const rows = [cost("A", month, 1, "manual", "2026-12-12T10:00:00Z"), cost("B", month, 1, "manual", "2026-12-12T08:00:00Z"), cost("C", month, 1, "accurate", "2026-12-12T11:00:00Z")];
    expect([...manualSavedAfter(rows, month, "2026-12-12T09:00:00Z")]).toEqual(["A"]);
  });
});
