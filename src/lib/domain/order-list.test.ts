import { describe, expect, it } from "vitest";
import type { OrderQuery } from "@/lib/db/types";
import {
  dashboardOrderHref,
  feeCountsInProfit,
  lossDrillSearch,
  filtersToOrderQuery,
  formatPct,
  linePercents,
  lineProfitProduk,
  orderFeePercent,
  orderProfitAmount,
  pageOrderLines,
  parsePesananSearch,
  parseSort,
  paymentStatusOf,
  pesananSearchParams,
  readOrderColumns,
  signedClass,
  toggleSort,
  type ListLine,
  type OrderMoneyFact,
} from "@/lib/domain/order-list";

const query = (patch: Partial<OrderQuery> = {}): OrderQuery => ({
  day: null,
  q: "",
  page: 0,
  pageSize: 25,
  ...patch,
});

function line(sku: string, revenue: number, hpp: number, fee: number, patch: Partial<ListLine> = {}): ListLine {
  return {
    lineId: sku,
    versionId: "v1",
    noPesanan: "12198925018-12275343513",
    tanggal: "2026-10-20T00:00:00",
    day: "2026-10-20",
    channel: "BliBli",
    storeName: "Bee & Flower",
    sku,
    productName: sku,
    qty: 1,
    unitPrice: revenue,
    subTotal: revenue,
    totalNilaiPesanan: revenue,
    totalDiskon: 0,
    unitDiskon: 0,
    revenuePerUnit: revenue,
    lineRevenue: revenue,
    customerName: "Pelanggan",
    customerCode: "",
    province: "Jawa Timur",
    city: "Surabaya",
    kurir: "",
    status: "COMPLETED",
    brand: "Bee",
    hpp: hpp,
    hppAmount: hpp,
    hppMissing: false,
    lineFee: fee,
    dataStatus: "active",
    contentUpdatedAt: "2026-10-20T00:00:00",
    returnCase: null,
    parentNoPesanan: null,
    lossSibling: false,
    syncedAt: null,
    synced: false,
    ...patch,
  };
}

const exampleLines = [
  line("50001900", 20633.33, 10417, 2373),
  line("50001920", 20633.33, 20833, 2373),
  line("50001921", 20633.33, 9650, 2373),
];

describe("profit produk and profit pesanan", () => {
  it("matches the multi-line example: line profit can be negative while the order stays profitable", () => {
    expect(lineProfitProduk(20633.33, 10417, 2373)).toBeCloseTo(7843.33, 2);
    expect(lineProfitProduk(20633.33, 20833, 2373)).toBeCloseTo(-2572.67, 2);
    expect(lineProfitProduk(20633.33, 9650, 2373)).toBeCloseTo(8610.33, 2);
    const revenue = 20633.33 * 3;
    const hpp = 10417 + 20833 + 9650;
    const profit = orderProfitAmount(revenue, hpp, 7119);
    const lineSum = [7843.33, -2572.67, 8610.33].reduce((sum, value) => sum + value, 0);
    expect(profit).toBeCloseTo(lineSum, 2);
    expect(profit).toBeCloseTo(13881, 0);
    expect(feeCountsInProfit(false, "Adj PPh 22")).toBe(false);
    expect(feeCountsInProfit(true, "Biaya iklan GMV Max")).toBe(false);
    expect(feeCountsInProfit(true, "Regular Margin")).toBe(true);
  });

  it("keeps profit pesanan on every line and computes percentages from the line", () => {
    const money = new Map<string, OrderMoneyFact>([[
      exampleLines[0].noPesanan,
      { fee: 7119, hasFee: true, paymentSum: null, paidAt: "2026-10-21", paidAtSource: "settlement" },
    ]]);
    const page = pageOrderLines(exampleLines, money, query());
    expect(page.rows).toHaveLength(3);
    expect(page.orders).toBe(1);
    for (const row of page.rows) expect(row.profit).toBeCloseTo(13880.99, 2);
    expect(page.rows.map((row) => row.profitProduk)).toEqual([
      expect.closeTo(7843.33, 2),
      expect.closeTo(-2572.67, 2),
      expect.closeTo(8610.33, 2),
    ]);
    const first = linePercents(20633.33, 10417, 2373);
    expect(page.rows.map((row) => row.feeProduk)).toEqual([2373, 2373, 2373]);
    expect(page.rows.every((row) => row.orderFee === 7119)).toBe(true);
    expect(page.rows[0].pctHpp).toBeCloseTo(first.pctHpp ?? 0, 4);
    expect(page.rows[0].pctFeeProduk).toBeCloseTo(first.pctFeeProduk ?? 0, 4);
    expect(page.rows[0].pctFee).toBeCloseTo(orderFeePercent(20633.33 * 3, 7119) ?? 0, 4);
    expect(new Set(page.rows.map((row) => row.pctFee?.toFixed(4))).size).toBe(1);
    expect(page.rows[0].pctProfit).toBeCloseTo(first.pctProfit ?? 0, 4);
    expect(page.rows[0].paymentStatus).toBe("paid");
    expect(page.rows[0].paidAtSource).toBe("settlement");
    expect(linePercents(0, 10, 1)).toEqual({ pctHpp: null, pctFeeProduk: null, pctProfit: null });
    expect(orderFeePercent(0, 10)).toBeNull();
  });

  it("filters to one SKU without changing profit pesanan", () => {
    const money = new Map<string, OrderMoneyFact>([[
      exampleLines[0].noPesanan,
      { fee: 7119, hasFee: true, paymentSum: null, paidAt: null, paidAtSource: null },
    ]]);
    const page = pageOrderLines(exampleLines, money, query({ skus: ["50001920"] }));
    expect(page.rows.map((row) => row.sku)).toEqual(["50001920"]);
    expect(page.rows[0].profitProduk).toBeCloseTo(-2572.67, 2);
    expect(page.rows[0].profit).toBeCloseTo(orderProfitAmount(20633.33 * 3, 40900, 7119), 2);
  });

  it("sorts the line fee and the repeated order fee independently", () => {
    const cheap = line("A", 1000, 0, 40, { noPesanan: "A", lineId: "A" });
    const dear = line("B", 1000, 0, 10, { noPesanan: "B", lineId: "B" });
    const money = new Map<string, OrderMoneyFact>([
      ["A", { fee: 40, hasFee: true, paymentSum: null, paidAt: null, paidAtSource: null }],
      ["B", { fee: 90, hasFee: true, paymentSum: null, paidAt: null, paidAtSource: null }],
    ]);
    const byLine = pageOrderLines([dear, cheap], money, query({ sort: "feeProduk" }));
    expect(byLine.rows.map((row) => row.noPesanan)).toEqual(["B", "A"]);
    const byOrder = pageOrderLines([cheap, dear], money, query({ sort: "orderFee" }));
    expect(byOrder.rows.map((row) => row.orderFee)).toEqual([40, 90]);
    expect(byOrder.rows[1].feeProduk).toBe(10);
    expect(byOrder.rows[1].pctFee).toBeCloseTo(9, 4);
    expect(byOrder.rows[1].pctFeeProduk).toBeCloseTo(1, 4);
  });

  it("sorts profit produk on the server and marks payment selisih from the order revenue", () => {
    const money = new Map<string, OrderMoneyFact>([[
      exampleLines[0].noPesanan,
      { fee: 7119, hasFee: true, paymentSum: 50000, paidAt: "2026-10-22", paidAtSource: "payment" },
    ]]);
    const page = pageOrderLines(exampleLines, money, query({ sort: "profitProduk" }));
    expect(page.rows.map((row) => row.sku)).toEqual(["50001920", "50001900", "50001921"]);
    expect(page.rows[0].paymentStatus).toBe("paid_selisih");
    const matched = pageOrderLines(exampleLines, new Map([[
      exampleLines[0].noPesanan,
      { fee: 0, hasFee: false, paymentSum: 20633.33 * 3, paidAt: "2026-10-22", paidAtSource: "payment" },
    ]]), query());
    expect(matched.rows[0].paymentStatus).toBe("paid");
  });
});

describe("payment status", () => {
  it("uses Rp 1 as the selisih tolerance and treats settlement-only orders as paid", () => {
    expect(paymentStatusOf({ revenue: 100, hasFee: false, paymentSum: 101, cancelled: false })).toBe("paid");
    expect(paymentStatusOf({ revenue: 100, hasFee: false, paymentSum: 101.01, cancelled: false })).toBe("paid_selisih");
    expect(paymentStatusOf({ revenue: 100, hasFee: true, paymentSum: null, cancelled: false })).toBe("paid");
    expect(paymentStatusOf({ revenue: 100, hasFee: false, paymentSum: null, cancelled: false })).toBe("unpaid");
    expect(paymentStatusOf({ revenue: 100, hasFee: false, paymentSum: null, cancelled: true })).toBeNull();
    expect(paymentStatusOf({ revenue: 0, hasFee: false, paymentSum: null, cancelled: false })).toBeNull();
  });
});

describe("pesanan URL contract", () => {
  it("reads legacy loss, unpaid, and sort=profit, then writes the canonical params", () => {
    const parsed = parsePesananSearch(new URLSearchParams("from=2026-10-01&to=2026-10-20&loss=1&unpaid=1&sort=profit&channels=BliBli&stores=Bee%20%26%20Flower&provinces=Jawa%20Timur&cities=Surabaya&brands=Bee&skus=50001900&excludeReturns=1&preset=custom&page=2&limit=50"));
    expect(parsed.special).toBe("loss");
    expect(parsed.payment).toBe("unpaid");
    expect(parseSort(parsed.sort)).toEqual({ field: "profit", desc: false });
    expect(parsed.channels).toBe("BliBli");
    expect(parsed.stores).toBe("Bee & Flower");
    expect(parsed.page).toBe(2);
    expect(parsed.limit).toBe(50);
    const again = parsePesananSearch(pesananSearchParams(parsed));
    expect(again).toEqual(parsed);
    const params = pesananSearchParams(parsed);
    expect(params.get("special")).toBe("loss");
    expect(params.get("loss")).toBe("1");
    expect(params.get("payment")).toBe("unpaid");
    expect(params.get("unpaid")).toBe("1");
    expect(params.get("sort")).toBe("profit");
  });

  it("lets an explicit payment or special param win over the legacy flag", () => {
    expect(parsePesananSearch(new URLSearchParams("special=profit&loss=1")).special).toBe("profit");
    expect(parsePesananSearch(new URLSearchParams("payment=paid&unpaid=1")).payment).toBe("paid");
    expect(parseSort("-pctProfit")).toEqual({ field: "pctProfit", desc: true });
    expect(parseSort("nope")).toEqual({ field: "day", desc: true });
    expect(filtersToOrderQuery(parsePesananSearch(new URLSearchParams("sort=%20day%20"))).sort).toBe("day");
    const deleted = line("X", 100, 0, 0, { noPesanan: "DEL", lineId: "del", dataStatus: "deleted", syncedAt: null });
    const current = line("Y", 100, 0, 0, { noPesanan: "OK", lineId: "ok", syncedAt: "2026-10-21T00:00:00.000000", contentUpdatedAt: "2026-10-20T00:00:00.000000" });
    expect(pageOrderLines([deleted, current], new Map(), query({ sync: "done", dataStatus: "all" })).rows.map((row) => row.noPesanan)).toEqual(["OK"]);
    expect(toggleSort("", "day")).toBe("day");
    expect(toggleSort("profit", "profit")).toBe("-profit");
    expect(toggleSort("", "channel")).toBe("channel");
  });

  it("builds dashboard links that master pesanan can open", () => {
    const href = dashboardOrderHref({
      from: "2026-10-01",
      to: "2026-10-31",
      preset: "oct2026",
      statuses: ["COMPLETED"],
      includeReturns: false,
      extra: { loss: true, channel: "BliBli", store: "Bee & Flower", sort: "profit" },
    });
    const params = new URLSearchParams(href.slice(href.indexOf("?") + 1));
    expect(params.get("from")).toBe("2026-10-01");
    expect(params.get("to")).toBe("2026-10-31");
    expect(params.get("preset")).toBe("oct2026");
    expect(params.get("statuses")).toBe("COMPLETED");
    expect(params.get("channels")).toBe("BliBli");
    expect(params.get("stores")).toBe("Bee & Flower");
    expect(params.get("special")).toBe("loss");
    expect(params.get("loss")).toBe("1");
    expect(params.get("sort")).toBe("profit");
    expect(params.get("excludeReturns")).toBe("1");
    expect(params.get("excludeCancelled")).toBe("1");
    expect(params.get("page")).toBeNull();
    const unpaid = dashboardOrderHref({
      from: "2026-10-01",
      to: "2026-10-31",
      extra: { unpaid: true, province: "Jawa Timur", city: "Surabaya", brand: "Bee", skus: "50001900" },
    });
    const unpaidParams = new URLSearchParams(unpaid.slice(unpaid.indexOf("?") + 1));
    expect(unpaidParams.get("payment")).toBe("unpaid");
    expect(unpaidParams.get("unpaid")).toBe("1");
    expect(unpaidParams.get("provinces")).toBe("Jawa Timur");
    expect(unpaidParams.get("cities")).toBe("Surabaya");
    expect(unpaidParams.get("brands")).toBe("Bee");
    expect(unpaidParams.get("skus")).toBe("50001900");
    expect(unpaidParams.get("excludeCancelled")).toBe("1");
    const withReturns = dashboardOrderHref({
      from: "2026-10-01",
      to: "2026-10-31",
      includeReturns: true,
      extra: { store: "Bee & Flower" },
    });
    const returnParams = new URLSearchParams(withReturns.slice(withReturns.indexOf("?") + 1));
    expect(returnParams.get("excludeCancelled")).toBe("1");
    expect(returnParams.get("excludeReturns")).toBeNull();
    const gross = pageOrderLines([
      line("A", 10, 0, 0, { noPesanan: "HAS", lineId: "has", subTotal: 10 }),
      line("B", 5, 0, 0, { noPesanan: "NONE", lineId: "none", subTotal: null }),
    ], new Map(), query({ sort: "gross" }));
    expect(gross.rows.map((row) => row.noPesanan)).toEqual(["HAS", "NONE"]);
  });

  it("carries the loss filter, brand, status and Exclude PPN from the dashboard to Master Pesanan", () => {
    const href = dashboardOrderHref({
      from: "2026-11-01",
      to: "2026-11-30",
      preset: "month",
      statuses: ["COMPLETED"],
      stores: ["Bee & Flower"],
      brands: ["Flimty"],
      includeReturns: false,
      excludePpn: true,
      extra: { special: "loss", sort: "profit" },
    });
    const params = new URLSearchParams(href.slice(href.indexOf("?") + 1));
    expect(params.get("special")).toBe("loss");
    expect(params.get("loss")).toBe("1");
    expect(params.get("brands")).toBe("Flimty");
    expect(params.get("stores")).toBe("Bee & Flower");
    expect(params.get("statuses")).toBe("COMPLETED");
    expect(params.get("excludePpn")).toBe("1");
    expect(params.get("excludeReturns")).toBe("1");
    expect(params.get("excludeCancelled")).toBe("1");
    const parsed = parsePesananSearch(params);
    expect(parsed.excludePpn).toBe(true);
    expect(parsed.special).toBe("loss");
    expect(filtersToOrderQuery(parsed)).toMatchObject({ excludePpn: true, special: "loss", loss: true, brands: ["Flimty"] });
    const plain = dashboardOrderHref({ from: "2026-11-01", to: "2026-11-30", extra: { special: "loss" } });
    expect(new URLSearchParams(plain.slice(plain.indexOf("?") + 1)).get("excludePpn")).toBeNull();
    expect(parsePesananSearch(new URLSearchParams("")).excludePpn).toBe(false);
  });

  it("opens Master Pesanan on a loss row without dropping brand, status, or Exclude PPN", () => {
    const filters = parsePesananSearch(new URLSearchParams("from=2026-11-01&to=2026-11-30&special=loss&brands=Flimty&excludePpn=1&statuses=COMPLETED&stores=Toko%20A&channels=Shopee"));
    const storeHref = lossDrillSearch(filters, { store: "Toko B", channel: "TikTok" });
    const storeParams = new URLSearchParams(storeHref.slice(storeHref.indexOf("?") + 1));
    expect(storeParams.get("special")).toBe("loss");
    expect(storeParams.get("stores")).toBe("Toko B");
    expect(storeParams.get("channels")).toBe("TikTok");
    expect(storeParams.get("brands")).toBe("Flimty");
    expect(storeParams.get("excludePpn")).toBe("1");
    expect(storeParams.get("statuses")).toBe("COMPLETED");
    const skuHref = lossDrillSearch(filters, { sku: "SKU-1" });
    const skuParams = new URLSearchParams(skuHref.slice(skuHref.indexOf("?") + 1));
    expect(skuParams.get("skus")).toBe("SKU-1");
    expect(skuParams.get("stores")).toBe("Toko A");
    expect(skuParams.get("channels")).toBe("Shopee");
    expect(skuParams.get("special")).toBe("loss");
  });

  it("judges Rugi on the kept lines when a SKU filter is set and attaches the analysis", () => {
    const winner = line("A", 100, 10, 5, { noPesanan: "ORD", lineId: "a", subTotal: 100, productName: "Menang" });
    const loser = line("B", 20, 50, 5, { noPesanan: "ORD", lineId: "b", subTotal: 40, productName: "Kalah" });
    const money = new Map<string, OrderMoneyFact>([[
      "ORD",
      { fee: 10, hasFee: true, paymentSum: null, paidAt: null, paidAtSource: null },
    ]]);
    const whole = pageOrderLines([winner, loser], money, query({ special: "loss" }));
    expect(whole.rows).toHaveLength(0);
    expect(whole.lossOrders).toBe(0);
    expect(whole.lossAnalysis?.orders).toBe(0);
    const scoped = pageOrderLines([winner, loser], money, query({ special: "loss", skus: ["B"] }));
    expect(scoped.rows.map((row) => row.sku)).toEqual(["B"]);
    expect(scoped.rows[0].profit).toBeCloseTo(orderProfitAmount(120, 60, 10), 2);
    expect(scoped.rows[0].classNet).toBe(20);
    expect(scoped.rows[0].classHpp).toBe(50);
    expect(scoped.rows[0].classFee).toBe(5);
    expect(scoped.rows[0].classGross).toBe(40);
    expect(scoped.lossOrders).toBe(1);
    expect(scoped.lossTotal).toBeCloseTo(-35, 2);
    expect(scoped.lossAnalysis?.orders).toBe(1);
    expect(scoped.lossAnalysis?.bySku[0]).toMatchObject({ sku: "B", lossOrders: 1 });
    expect(scoped.lossAnalysis?.causes[0]?.cause).toBe("Diskon besar");
  });

  it("restores the column chooser from the URL, then local storage", () => {
    expect(readOrderColumns("sku,profit,nope", null)).toEqual(["sku", "profit"]);
    expect(readOrderColumns(null, JSON.stringify(["city", "province"]))).toEqual(["province", "city"]);
    expect(readOrderColumns(null, null)).toContain("profitProduk");
    expect(readOrderColumns(null, null)).toContain("orderFee");
    expect(readOrderColumns(null, null)).not.toContain("feeProduk");
    expect(readOrderColumns(null, null)).not.toContain("pctFeeProduk");
    expect(readOrderColumns("feeProduk,orderFee", null)).toEqual(["feeProduk", "orderFee"]);
    expect(readOrderColumns("fee", null)).toEqual(["orderFee"]);
    expect(signedClass(12)).toBe("up");
    expect(signedClass(-1)).toBe("dn");
    expect(signedClass(0)).toBe("");
    expect(formatPct(null)).toBe("—");
  });
});
