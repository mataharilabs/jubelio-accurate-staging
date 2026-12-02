import { describe, expect, it } from "vitest";
import { dashboardOrderHref, parseSort } from "@/lib/domain/order-list";
import {
  DASHBOARD_METRICS,
  DASHBOARD_ORDER_PRELOAD,
  DASHBOARD_UNPAID_LIMIT,
  DEFAULT_DASHBOARD_METRIC,
  METRIC_LABEL,
  TOKO_SECTIONS,
  marketingHref,
  metricSortParam,
  dashboardProfit,
  metricValue,
  productProfit,
  profitIncludesMarketing,
  rankByMetric,
  rankOrderSets,
  rankUnpaidOrders,
  type DashboardOrderRow,
} from "@/lib/domain/dashboard-toko";

function order(patch: Partial<DashboardOrderRow> & Pick<DashboardOrderRow, "noPesanan">): DashboardOrderRow {
  return {
    day: "2026-10-20",
    channel: "BliBli",
    storeName: "Bee & Flower",
    gross: 0,
    net: 0,
    profit: 0,
    ...patch,
  };
}

describe("dashboard toko contract", () => {
  it("defaults to Revenue and offers Penjualan Kotor, Revenue, then Profit", () => {
    expect(DEFAULT_DASHBOARD_METRIC).toBe("net");
    expect(DASHBOARD_METRICS).toEqual(["gross", "net", "profit"]);
    expect(DASHBOARD_METRICS.map((metric) => METRIC_LABEL[metric])).toEqual(["Penjualan Kotor", "Revenue", "Profit"]);
  });

  it("keeps the ten toko sections in the requested order", () => {
    expect(TOKO_SECTIONS).toEqual([
      "Tren penjualan",
      "Top 10 toko",
      "Top 10 channel",
      "Top 10 Provinsi/Kota",
      "Top 10 Produk",
      "Top 10 Brand",
      "Top 10 Pesanan Terbaik",
      "Top 10 Pesanan Terburuk",
      "Top 10 Marketing Spending",
      "Pesanan Belum Terbayarkan",
    ]);
  });

  it("ranks by the selected metric and subtracts marketing only where that slice has it", () => {
    expect(productProfit(1000, 400, 50)).toBe(550);
    expect(dashboardProfit(1000, 400, 50, 100)).toBe(450);
    expect(metricValue({ net: 1000, hpp: 400, fee: 50, profit: 550 }, "profit")).toBe(550);
    expect(metricValue({ net: 1000, hpp: 400, fee: 50, marketing: 100 }, "profit", true)).toBe(450);
    expect(metricValue({ net: 1000, hpp: 400, fee: 50, profit: 550 }, "profit", true)).toBe(550);
    expect(profitIncludesMarketing("toko", [])).toBe(true);
    expect(profitIncludesMarketing("produk", [])).toBe(true);
    expect(profitIncludesMarketing("produk", ["SKU-1"])).toBe(false);
    const rows = [
      { key: "a", gross: 10, net: 80, profit: -5 },
      { key: "b", gross: 90, net: 20, profit: 40 },
      { key: "c", gross: 30, net: 70, profit: 1 },
    ];
    expect(rankByMetric(rows, "gross").map((row) => row.key)).toEqual(["b", "c", "a"]);
    expect(rankByMetric(rows, "net").map((row) => row.key)).toEqual(["a", "c", "b"]);
    expect(rankByMetric(rows, "profit", "worst").map((row) => row.key)).toEqual(["a", "c", "b"]);
  });

  it("ranks orders per metric and keeps unpaid orders on revenue", () => {
    const rows = [
      order({ noPesanan: "low", gross: 10, net: 5, profit: 20 }),
      order({ noPesanan: "high", gross: 90, net: 80, profit: -4 }),
      order({ noPesanan: "mid", gross: 40, net: 0, profit: 3 }),
    ];
    const ranked = rankOrderSets(rows);
    expect(ranked.topOrders.profit.map((row) => row.noPesanan)).toEqual(["low", "mid", "high"]);
    expect(ranked.worstOrders.profit.map((row) => row.noPesanan)).toEqual(["high", "mid", "low"]);
    expect(ranked.topOrders.gross.map((row) => row.noPesanan)).toEqual(["high", "mid", "low"]);
    expect(ranked.topOrders.net.map((row) => row.noPesanan)).toEqual(["high", "low", "mid"]);
    expect(rankUnpaidOrders(rows).map((row) => row.noPesanan)).toEqual(["high", "low"]);
    expect(DASHBOARD_UNPAID_LIMIT).toBe(20);
    expect(DASHBOARD_ORDER_PRELOAD).toBe(40);
    const many = Array.from({ length: 25 }, (_, index) => order({ noPesanan: `U-${index}`, net: index + 1, gross: index + 1 }));
    const unpaid = rankUnpaidOrders(many);
    expect(unpaid).toHaveLength(20);
    expect(unpaid[0]?.noPesanan).toBe("U-24");
    expect(unpaid.at(-1)?.noPesanan).toBe("U-5");
  });

  it("builds Master Pesanan links for a metric, a dimension, and one order", () => {
    expect(metricSortParam("profit", "best")).toBe("-profit");
    expect(metricSortParam("profit", "worst")).toBe("profit");
    expect(metricSortParam("net", "best")).toBe("-revenue");
    expect(metricSortParam("net", "worst")).toBe("revenue");
    expect(metricSortParam("gross", "best")).toBe("-gross");
    expect(parseSort("-gross")).toEqual({ field: "gross", desc: true });
    expect(parseSort("gross")).toEqual({ field: "gross", desc: false });

    const best = dashboardOrderHref({
      from: "2026-10-01",
      to: "2026-10-31",
      preset: "oct2026",
      statuses: ["COMPLETED"],
      channels: ["BliBli"],
      stores: ["Bee & Flower"],
      includeReturns: false,
      extra: { sort: metricSortParam("net", "best"), province: "Jawa Timur", brand: "Bee" },
    });
    const params = new URLSearchParams(best.slice(best.indexOf("?") + 1));
    expect(params.get("from")).toBe("2026-10-01");
    expect(params.get("to")).toBe("2026-10-31");
    expect(params.get("preset")).toBe("oct2026");
    expect(params.get("statuses")).toBe("COMPLETED");
    expect(params.get("channels")).toBe("BliBli");
    expect(params.get("stores")).toBe("Bee & Flower");
    expect(params.get("provinces")).toBe("Jawa Timur");
    expect(params.get("brands")).toBe("Bee");
    expect(params.get("sort")).toBe("-revenue");
    expect(params.get("excludeReturns")).toBe("1");
    expect(params.get("excludeCancelled")).toBe("1");

    const one = dashboardOrderHref({
      from: "2026-10-01",
      to: "2026-10-31",
      includeReturns: false,
      extra: { q: "12198925018-12275343513", sort: metricSortParam("profit", "worst") },
    });
    const oneParams = new URLSearchParams(one.slice(one.indexOf("?") + 1));
    expect(oneParams.get("q")).toBe("12198925018-12275343513");
    expect(oneParams.get("sort")).toBe("profit");
    expect(oneParams.get("excludeReturns")).toBe("1");
    expect(oneParams.get("excludeCancelled")).toBe("1");

    const unpaid = dashboardOrderHref({
      from: "2026-10-01",
      to: "2026-10-31",
      extra: { unpaid: true },
    });
    const unpaidParams = new URLSearchParams(unpaid.slice(unpaid.indexOf("?") + 1));
    expect(unpaidParams.get("payment")).toBe("unpaid");
    expect(unpaidParams.get("unpaid")).toBe("1");
    expect(unpaidParams.get("excludeCancelled")).toBe("1");
  });

  it("keeps Master Pesanan on the same cancel and return rules as the dashboard", () => {
    const page = dashboardOrderHref({
      from: "2026-10-01",
      to: "2026-10-31",
      includeReturns: false,
    });
    const pageParams = new URLSearchParams(page.slice(page.indexOf("?") + 1));
    expect(pageParams.get("excludeCancelled")).toBe("1");
    expect(pageParams.get("excludeReturns")).toBe("1");

    const store = dashboardOrderHref({
      from: "2026-10-01",
      to: "2026-10-31",
      includeReturns: false,
      extra: { store: "Bee & Flower", excludeCancelled: true },
    });
    const storeParams = new URLSearchParams(store.slice(store.indexOf("?") + 1));
    expect(storeParams.get("stores")).toBe("Bee & Flower");
    expect(storeParams.get("excludeCancelled")).toBe("1");
    expect(storeParams.get("excludeReturns")).toBe("1");

    const withReturns = dashboardOrderHref({
      from: "2026-10-01",
      to: "2026-10-31",
      includeReturns: true,
      extra: { channel: "BliBli" },
    });
    const returnParams = new URLSearchParams(withReturns.slice(withReturns.indexOf("?") + 1));
    expect(returnParams.get("channels")).toBe("BliBli");
    expect(returnParams.get("excludeCancelled")).toBe("1");
    expect(returnParams.get("excludeReturns")).toBeNull();
  });

  it("sends marketing to its own page with the same period and store", () => {
    expect(marketingHref({ from: "2026-10-01", to: "2026-10-31", store: "Bee & Flower" })).toBe(
      "/marketing?from=2026-10-01&to=2026-10-31&store=Bee+%26+Flower",
    );
    expect(marketingHref({})).toBe("/marketing");
  });
});
