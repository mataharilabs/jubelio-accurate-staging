import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { paymentStatusOf, SELISIH_TOLERANCE_RP } from "@/lib/domain/order-list";
import {
  expandSettlementRows,
  filterSettlementRows,
  isSelisihSettlementOrder,
  isUnpaidSettlementOrder,
  parseSettlementListSearch,
  parseSettlementSummarySearch,
  selisihSettlementHref,
  settlementGapScope,
  settlementListQuery,
  settlementSummaryQuery,
  summarizeSettlementGaps,
  unpaidSettlementHref,
  type SettlementOrderFact,
  type SettlementScope,
} from "@/lib/domain/settlement";

function order(patch: Partial<SettlementOrderFact> & Pick<SettlementOrderFact, "noPesanan">): SettlementOrderFact {
  return {
    channel: "Shopee",
    storeName: "Toko A",
    lines: [{ status: "COMPLETED", revenue: 100 }],
    hasFee: false,
    manualAmount: null,
    templateAmount: null,
    ...patch,
  };
}

const scope: SettlementScope = {
  from: "2026-10-01",
  to: "2026-10-31",
  preset: "oct2026",
  q: "SO-1",
  channels: ["Shopee", "Lazada"],
  stores: ["Toko A"],
  provinces: ["Jawa Timur"],
  cities: ["Surabaya"],
  statuses: ["COMPLETED"],
  brands: ["Bee"],
  skus: ["SKU-1"],
  includeReturns: false,
  excludePpn: false,
};

describe("settlement gaps match Master Pesanan", () => {
  const orders = [
    order({ noPesanan: "open" }),
    order({ noPesanan: "returned", lines: [{ status: "RETURNED", revenue: 40 }] }),
    order({ noPesanan: "cancel", lines: [{ status: "CANCELED", revenue: 70 }] }),
    order({ noPesanan: "mixed", lines: [{ status: "COMPLETED", revenue: 80 }, { status: "CANCELLED", revenue: 20 }] }),
    order({ noPesanan: "zero", lines: [{ status: "COMPLETED", revenue: 0 }] }),
    order({ noPesanan: "fee", hasFee: true }),
    order({ noPesanan: "exact", manualAmount: 100 }),
    order({ noPesanan: "tolerance", manualAmount: 100 + SELISIH_TOLERANCE_RP }),
    order({ noPesanan: "gap", manualAmount: 110, storeName: "Toko B", channel: "Lazada" }),
    order({ noPesanan: "both", hasFee: true, manualAmount: 90, storeName: "Toko B", channel: "Lazada" }),
    order({ noPesanan: "template", hasFee: true, templateAmount: 80 }),
  ];

  it("keeps unpaid orders aligned with payment=unpaid, excluding retur and batal", () => {
    const summary = summarizeSettlementGaps(orders, { includeReturns: false, excludePpn: false });
    const listed = orders.filter((item) => isUnpaidSettlementOrder(item, { includeReturns: false, excludePpn: false }));
    expect(listed.map((item) => item.noPesanan)).toEqual(["open"]);
    expect(summary.unpaidOrders).toBe(listed.length);
    expect(summary.unpaidRevenue).toBe(100);
    expect(summary.groups).toEqual([{ channel: "Shopee", storeName: "Toko A", orders: 1, revenue: 100 }]);
  });

  it("includes a returned order only when the dashboard includes returns", () => {
    const returned = order({ noPesanan: "returned", lines: [{ status: "RETURNED", revenue: 40 }] });
    expect(isUnpaidSettlementOrder(returned, { includeReturns: false, excludePpn: false })).toBe(false);
    expect(isUnpaidSettlementOrder(returned, { includeReturns: true, excludePpn: false })).toBe(true);
  });

  it("counts paid_selisih the same way as Master Pesanan, including the Rp 1 tolerance", () => {
    expect(paymentStatusOf({ revenue: 100, hasFee: false, paymentSum: 100 + SELISIH_TOLERANCE_RP, cancelled: false })).toBe("paid");
    expect(paymentStatusOf({ revenue: 100, hasFee: true, paymentSum: null, cancelled: false })).toBe("paid");
    const summary = summarizeSettlementGaps(orders, { includeReturns: false, excludePpn: false });
    const listed = orders.filter((item) => isSelisihSettlementOrder(item, false));
    expect(listed.map((item) => item.noPesanan)).toEqual(["gap", "both", "template"]);
    expect(summary.selisihOrders).toBe(listed.length);
    expect(summary.selisihDifference).toBe((110 - 100) + (90 - 100) + (80 - 100));
  });

  it("does not let the table source or status change the card scope", () => {
    const base = settlementGapScope({ from: "2026-10-01", to: "2026-10-31", q: "SO-1", channel: "Shopee", store: "Toko A", source: "", status: "", excludePpn: false });
    const narrowed = settlementGapScope({ from: "2026-10-01", to: "2026-10-31", q: "SO-1", channel: "Shopee", store: "Toko A", source: "manual", status: "paid_selisih", excludePpn: false });
    expect(settlementSummaryQuery(base).toString()).toBe(settlementSummaryQuery(narrowed).toString());
  });

  it("opens Master Pesanan with the same filters as the unpaid card", () => {
    const params = new URLSearchParams(unpaidSettlementHref(scope).split("?")[1]);
    const query = settlementSummaryQuery(scope);
    expect(params.get("payment")).toBe("unpaid");
    expect(params.get("unpaid")).toBe("1");
    expect(params.get("excludeReturns")).toBe("1");
    expect(params.get("excludeCancelled")).toBe("1");
    expect(params.get("from")).toBe(query.get("from"));
    expect(params.get("to")).toBe(query.get("to"));
    expect(params.get("q")).toBe(query.get("q"));
    expect(params.get("channels")).toBe(query.get("channels"));
    expect(params.get("stores")).toBe(query.get("stores"));
    expect(params.get("statuses")).toBe(query.get("statuses"));
    expect(params.get("preset")).toBe("oct2026");
    expect(params.get("excludePpn")).toBeNull();
    const row = new URLSearchParams(unpaidSettlementHref(scope, { store: "Toko B", channel: "Lazada" }).split("?")[1]);
    expect(row.get("stores")).toBe("Toko B");
    expect(row.get("channels")).toBe("Lazada");
    expect(row.get("payment")).toBe("unpaid");
  });

  it("opens Master Pesanan on paid_selisih without dropping returns or cancels", () => {
    const params = new URLSearchParams(selisihSettlementHref(scope).split("?")[1]);
    expect(params.get("payment")).toBe("paid_selisih");
    expect(params.get("excludeReturns")).toBeNull();
    expect(params.get("excludeCancelled")).toBeNull();
    expect(params.get("from")).toBe(scope.from);
    expect(params.get("q")).toBe(scope.q);
    const included = unpaidSettlementHref({ ...scope, includeReturns: true });
    expect(new URLSearchParams(included.split("?")[1]).get("excludeReturns")).toBeNull();
    expect(new URLSearchParams(included.split("?")[1]).get("excludeCancelled")).toBe("1");
  });

  it("round-trips the summary filters", () => {
    expect(parseSettlementSummarySearch(settlementSummaryQuery(scope))).toEqual({ ...scope, preset: "" });
  });
});

describe("one settlement row per source", () => {
  it("shows a marketplace import without a received amount, and a manual amount beside it", () => {
    const rows = expandSettlementRows(order({ noPesanan: "SO", hasFee: true, manualAmount: 90 }));
    expect(rows).toEqual([
      { source: "marketplace", received: null, diff: null, paymentStatus: "paid_selisih" },
      { source: "manual", received: 90, diff: -10, paymentStatus: "paid_selisih" },
    ]);
    expect(filterSettlementRows(rows, { source: "manual", status: "paid_selisih" })).toHaveLength(1);
    expect(filterSettlementRows(rows, { source: "marketplace", status: "paid" })).toHaveLength(0);
  });

  it("treats a template payment on an imported file as marketplace received", () => {
    const rows = expandSettlementRows(order({ noPesanan: "SO", hasFee: true, templateAmount: 100 }));
    expect(rows).toEqual([
      { source: "marketplace", received: 100, diff: 0, paymentStatus: "paid" },
    ]);
  });

  it("round-trips the list filters", () => {
    const filters = { from: "2026-10-01", to: "2026-10-31", q: "SO-1", channel: "Shopee", store: "Toko A", source: "marketplace" as const, status: "paid" as const, excludePpn: false, page: 2, limit: 50 };
    expect(parseSettlementListSearch(settlementListQuery(filters))).toEqual(filters);
  });
});

describe("exclude PPN", () => {
  it("divides revenue by 1.11 before the selisih check and puts the flag on both card links", () => {
    const gap = order({ noPesanan: "ppn", lines: [{ status: "COMPLETED", revenue: 111 }], manualAmount: 100 });
    expect(isSelisihSettlementOrder(gap, false)).toBe(true);
    expect(isSelisihSettlementOrder(gap, true)).toBe(false);
    const summary = summarizeSettlementGaps([gap], { includeReturns: false, excludePpn: true });
    expect(summary.selisihOrders).toBe(0);
    expect(summary.unpaidRevenue).toBe(0);
    const withPpn = { ...scope, excludePpn: true };
    expect(new URLSearchParams(unpaidSettlementHref(withPpn).split("?")[1]).get("excludePpn")).toBe("1");
    expect(new URLSearchParams(selisihSettlementHref(withPpn).split("?")[1]).get("excludePpn")).toBe("1");
    expect(settlementSummaryQuery(withPpn).get("excludePpn")).toBe("1");
    expect(parseSettlementSummarySearch(settlementSummaryQuery(withPpn)).excludePpn).toBe(true);
  });
});

describe("settlement migration", () => {
  const sql = readFileSync("supabase/migrations/0031_settlement_unified.sql", "utf8");

  it("uses the existing paid_selisih rule and does not rewrite order data", () => {
    expect(sql).toContain("when p.pay_amount is not null and abs(p.pay_amount - o.net) > 1 then 'paid_selisih'");
    expect(sql).toContain("when (f.no_pesanan is not null) or p.pay_amount is not null then 'paid'");
    expect(sql).toContain("when not o.cancelled and o.net <> 0 then 'unpaid'");
    expect(sql).toContain("when exclude_ppn then 1.11 else 1 end");
    expect(sql).not.toContain("function public.orders_page");
    expect(sql).not.toContain("function public.dashboard_report");
    const body = sql.replace(/--.*$/gm, "");
    expect(body).not.toMatch(/insert into|update |delete from|alter table/i);
    expect(body).not.toMatch(/\bbatches\b|\bsales_lines\b/);
  });
});
