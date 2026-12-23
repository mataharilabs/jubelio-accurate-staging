import type { DashboardReport, FilterOptions, OrderLine, OrderPage, OrderPageRow, OrderVersion, SyncReviewRow } from "@/lib/db/types";
import type { SyncReviewPage } from "@/lib/db/store";
import type { SyncJob, SyncJobItem } from "@/lib/sync-jobs/store";
import type { SyncLogRow } from "@/lib/domain/sync-log";
import type { ProductPage } from "@/lib/products/master-list";
import type { CatalogItem, HppRun } from "@/lib/products/service";

const ORDER_COLUMNS_KEY = "cols:orders";

function line(sku: string, name: string, qty: number, price: number): OrderLine {
  return {
    id: `line-${sku}`,
    sku,
    productName: name,
    qty,
    unitPrice: price,
    subTotal: price * qty,
    unitDiskon: 0,
    revenuePerUnit: price,
    missingWeight: false,
    bundleKey: null,
    unitCogs: Math.round(price * 0.55),
    flags: [],
  };
}

function version(input: {
  no: string;
  day: string;
  channel: string;
  store: string;
  customer: string;
  status: string;
  qty: number;
  price: number;
  sku: string;
  name: string;
}): OrderVersion {
  const row = line(input.sku, input.name, input.qty, input.price);
  return {
    id: `ver-${input.no}`,
    noPesanan: input.no,
    versionNo: 1,
    importId: null,
    source: "import_clean",
    createdAt: `${input.day}T02:00:00.000Z`,
    createdBy: "admin@toko-contoh.test",
    isCurrent: true,
    tanggal: `${input.day} 09:00:00`,
    day: input.day,
    channel: input.channel,
    storeName: input.store,
    customerName: input.customer,
    customerCode: "",
    province: "DKI Jakarta",
    city: "Jakarta Pusat",
    kurir: "JNE",
    status: input.status,
    lokasiGudang: "Gudang Contoh",
    totalNilaiPesanan: row.subTotal,
    totalDiskon: 0,
    qty: input.qty,
    revenue: row.subTotal,
    lines: [row],
    dataStatus: "active",
    contentUpdatedAt: `${input.day}T03:00:00.000Z`,
  };
}

function orderRow(input: {
  no: string;
  day: string;
  channel: string;
  store: string;
  customer: string;
  sku: string;
  name: string;
  qty: number;
  price: number;
  status: string;
  synced?: boolean;
}): OrderPageRow {
  const revenue = input.price * input.qty;
  const hpp = Math.round(revenue * 0.55);
  const fee = Math.round(revenue * 0.12);
  const profit = revenue - hpp - fee;
  return {
    lineId: `line-${input.no}`,
    versionId: `ver-${input.no}`,
    noPesanan: input.no,
    tanggal: `${input.day} 09:00:00`,
    day: input.day,
    channel: input.channel,
    storeName: input.store,
    sku: input.sku,
    productName: input.name,
    qty: input.qty,
    unitPrice: input.price,
    subTotal: revenue,
    totalNilaiPesanan: revenue,
    totalDiskon: 0,
    unitDiskon: 0,
    revenuePerUnit: input.price,
    customerName: input.customer,
    customerCode: "",
    province: "DKI Jakarta",
    city: "Jakarta Pusat",
    kurir: "JNE",
    status: input.status,
    flags: [],
    hpp,
    hppAmount: hpp,
    revenue,
    feeProduk: fee,
    orderFee: fee,
    fee,
    profitProduk: profit,
    profit,
    orderProfit: profit,
    pctHpp: 55,
    pctFee: 12,
    pctProfit: Math.round((profit / revenue) * 1000) / 10,
    paymentStatus: "paid",
    paidAt: input.day,
    dataStatus: "active",
    contentUpdatedAt: `${input.day}T03:00:00.000Z`,
    syncedAt: input.synced ? `${input.day}T04:00:00.000Z` : null,
    synced: Boolean(input.synced),
    source: "import_clean",
  };
}

const ORDERS: OrderPageRow[] = [
  orderRow({ no: "SO-CONTOH-1001", day: "2026-12-04", channel: "Shopee", store: "Toko Contoh", customer: "Pembeli Contoh", sku: "SKU-CONTOH-01", name: "Produk Contoh A", qty: 2, price: 75000, status: "COMPLETED" }),
  orderRow({ no: "SO-CONTOH-1002", day: "2026-12-03", channel: "TikTok Shop", store: "Toko Contoh", customer: "Pembeli Contoh Dua", sku: "SKU-CONTOH-02", name: "Produk Contoh B", qty: 1, price: 129000, status: "SHIPPED" }),
  orderRow({ no: "SO-CONTOH-1003", day: "2026-12-02", channel: "Lazada", store: "Toko Contoh Surabaya", customer: "Pembeli Contoh Tiga", sku: "SKU-CONTOH-03", name: "Produk Contoh C", qty: 3, price: 45000, status: "COMPLETED", synced: true }),
  orderRow({ no: "SO-CONTOH-1004", day: "2026-12-01", channel: "Shopee", store: "Toko Contoh Surabaya", customer: "Pembeli Contoh", sku: "SKU-CONTOH-01", name: "Produk Contoh A", qty: 1, price: 75000, status: "PROCESSING" }),
];

const ORDER_PAGE: OrderPage = { total: ORDERS.length, orders: ORDERS.length, page: 0, pages: 1, rows: ORDERS };

function group(key: string, net: number, orders: number, extra?: { sku?: string; name?: string }): DashboardReport["stores"][number] & { sku?: string; name?: string; share?: number } {
  const hpp = Math.round(net * 0.55);
  const fee = Math.round(net * 0.12);
  return {
    key,
    gross: Math.round(net * 1.08),
    net,
    qty: orders * 2,
    orders,
    hpp,
    fee,
    profit: net - hpp - fee,
    marketing: 0,
    mpNet: net,
    mpCovered: net,
    sku: extra?.sku,
    name: extra?.name,
    share: 0,
  };
}

function report(scale: number): DashboardReport {
  const net = Math.round(120_000_000 * scale);
  const hpp = Math.round(66_000_000 * scale);
  const fee = Math.round(14_400_000 * scale);
  const marketing = Math.round(6_000_000 * scale);
  const days = ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05"];
  const order = (no: string, store: string, channel: string, value: number) => ({
    noPesanan: no,
    day: "2026-12-04",
    channel,
    storeName: store,
    gross: Math.round(value * 1.08),
    net: value,
    profit: Math.round(value * 0.28),
    hpp: Math.round(value * 0.55),
    fee: Math.round(value * 0.12),
    qty: 2,
  });
  const best = [
    order("SO-CONTOH-1001", "Toko Contoh", "Shopee", Math.round(18_000_000 * scale)),
    order("SO-CONTOH-1002", "Toko Contoh", "TikTok Shop", Math.round(12_000_000 * scale)),
  ];
  return {
    kpis: {
      gross: Math.round(128_000_000 * scale),
      disc: Math.round(8_000_000 * scale),
      net,
      orders: Math.round(128 * scale),
      qty: Math.round(256 * scale),
      aov: Math.round(net / Math.max(1, Math.round(128 * scale))),
      days: 5,
      hpp,
      fee,
      marketing,
      profit: net - hpp - fee - marketing,
      missingSkus: 0,
      returnsOrders: 2,
      returnsNet: Math.round(1_500_000 * scale),
      returnsQty: 3,
      mpNet: net,
      mpCovered: net,
    },
    trend: days.map((bucket, index) => {
      const dayNet = Math.round((net / 5) * (0.8 + index * 0.1));
      return { bucket, label: bucket, gross: Math.round(dayNet * 1.08), net: dayNet, orders: 20 + index, hpp: Math.round(dayNet * 0.55), fee: Math.round(dayNet * 0.12), profit: Math.round(dayNet * 0.28), marketing: Math.round(marketing / 5) };
    }),
    channels: [group("Shopee", Math.round(net * 0.46), 60), group("TikTok Shop", Math.round(net * 0.34), 42), group("Lazada", Math.round(net * 0.2), 26)],
    stores: [group("Toko Contoh", Math.round(net * 0.62), 80), group("Toko Contoh Surabaya", Math.round(net * 0.38), 48)],
    products: [
      { ...group("SKU-CONTOH-01", Math.round(net * 0.4), 40, { sku: "SKU-CONTOH-01", name: "Produk Contoh A" }), sku: "SKU-CONTOH-01", name: "Produk Contoh A", share: 0.4 },
      { ...group("SKU-CONTOH-02", Math.round(net * 0.35), 30, { sku: "SKU-CONTOH-02", name: "Produk Contoh B" }), sku: "SKU-CONTOH-02", name: "Produk Contoh B", share: 0.35 },
      { ...group("SKU-CONTOH-03", Math.round(net * 0.25), 20, { sku: "SKU-CONTOH-03", name: "Produk Contoh C" }), sku: "SKU-CONTOH-03", name: "Produk Contoh C", share: 0.25 },
    ],
    provinces: [
      { key: "DKI Jakarta", net: Math.round(net * 0.58), orders: 74, qty: 140, share: 0.58, gross: Math.round(net * 0.62), hpp: Math.round(hpp * 0.58), fee: Math.round(fee * 0.58), profit: Math.round((net - hpp - fee) * 0.58) },
      { key: "Jawa Timur", net: Math.round(net * 0.42), orders: 54, qty: 116, share: 0.42, gross: Math.round(net * 0.45), hpp: Math.round(hpp * 0.42), fee: Math.round(fee * 0.42), profit: Math.round((net - hpp - fee) * 0.42) },
    ],
    cities: [
      { key: "Jakarta Pusat", net: Math.round(net * 0.58), orders: 74, qty: 140, share: 0.58 },
      { key: "Surabaya", net: Math.round(net * 0.42), orders: 54, qty: 116, share: 0.42 },
    ],
    brands: [group("Merek Contoh", net, 128)],
    topOrders: { gross: best, net: best, profit: best },
    worstOrders: { gross: best.slice().reverse(), net: best.slice().reverse(), profit: best.slice().reverse() },
    unpaidOrders: [],
    marketingLines: [{ store: "Toko Contoh", platform: "Shopee Ads", spend: marketing, adsRevenue: null, channels: ["Shopee"], targetNet: net, targetHpp: hpp, targetFee: fee }],
    marketingThrough: "2026-12-05",
  };
}

const OPTIONS: FilterOptions = {
  channels: ["Shopee", "TikTok Shop", "Lazada"],
  stores: ["Toko Contoh", "Toko Contoh Surabaya"],
  provinces: ["DKI Jakarta", "Jawa Timur"],
  cities: ["Jakarta Pusat", "Surabaya"],
  statuses: ["COMPLETED", "SHIPPED", "PROCESSING"],
  couriers: ["JNE"],
  skus: ["SKU-CONTOH-01", "SKU-CONTOH-02", "SKU-CONTOH-03"],
  brands: ["Merek Contoh"],
  minDay: "2026-12-01",
  maxDay: "2026-12-05",
};

function review(input: { no: string; day: string; channel: string; store: string; customer: string; category: SyncReviewRow["category"]; sku: string; name: string; price: number; synced?: boolean }): SyncReviewRow {
  const current = version({ no: input.no, day: input.day, channel: input.channel, store: input.store, customer: input.customer, status: "COMPLETED", qty: 1, price: input.price, sku: input.sku, name: input.name });
  return {
    noPesanan: input.no,
    day: input.day,
    category: input.category,
    decision: null,
    selectable: true,
    summary: input.category === "Baru" ? "Belum pernah sync" : "Data berubah",
    current,
    baseline: input.synced ? { ...current, id: `base-${input.no}` } : null,
    changes: [],
    accurateNumber: input.synced ? input.no : null,
    syncedAt: input.synced ? `${input.day}T01:00:00.000Z` : null,
    lastSyncError: null,
  };
}

const SYNC_PAGE: SyncReviewPage = {
  rows: [
    review({ no: "SO-CONTOH-2001", day: "2026-12-04", channel: "Shopee", store: "Toko Contoh", customer: "Pembeli Contoh", category: "Baru", sku: "SKU-CONTOH-01", name: "Produk Contoh A", price: 150000 }),
    review({ no: "SO-CONTOH-2002", day: "2026-12-03", channel: "TikTok Shop", store: "Toko Contoh", customer: "Pembeli Contoh Dua", category: "Berubah", sku: "SKU-CONTOH-02", name: "Produk Contoh B", price: 99000, synced: true }),
    review({ no: "SO-CONTOH-2003", day: "2026-12-02", channel: "Lazada", store: "Toko Contoh Surabaya", customer: "Pembeli Contoh Tiga", category: "Baru", sku: "SKU-CONTOH-03", name: "Produk Contoh C", price: 210000 }),
  ],
  total: 3,
  page: 0,
  pageSize: 25,
  facets: { stores: ["Toko Contoh", "Toko Contoh Surabaya"], channels: ["Shopee", "TikTok Shop", "Lazada"] },
};

function job(input: Partial<SyncJob> & Pick<SyncJob, "id" | "createdAt" | "status" | "total" | "doneCount" | "successCount" | "failCount">): SyncJob {
  return {
    createdBy: "admin@toko-contoh.test",
    confirmVoid: false,
    skippedCount: 0,
    batchId: null,
    leaseUntil: input.status === "running" ? "2026-12-23T08:10:00.000Z" : null,
    invocations: 1,
    startedAt: input.createdAt,
    finishedAt: input.status === "done" || input.status === "failed" ? input.createdAt : null,
    updatedAt: input.createdAt,
    error: null,
    ...input,
  };
}

const SYNC_JOBS: SyncJob[] = [
  job({ id: "job-3", createdAt: "2026-12-23T07:40:00.000Z", status: "running", total: 3, doneCount: 1, successCount: 1, failCount: 0 }),
  job({ id: "job-2", createdAt: "2026-12-22T11:00:00.000Z", status: "running", total: 2, doneCount: 0, successCount: 0, failCount: 0 }),
  job({ id: "job-1", createdAt: "2026-12-21T04:15:00.000Z", status: "done", total: 2, doneCount: 2, successCount: 1, failCount: 1, error: null }),
];

const SYNC_JOB_ITEMS: SyncJobItem[] = [
  { jobId: "job-3", noPesanan: "SO-CONTOH-2001", position: 1, plannedAction: "Buat penjualan", status: "berhasil", attempts: 1, action: "create", accurateId: "acc-1", accurateNumber: "SO-CONTOH-2001", error: null, note: null, finishedAt: "2026-12-23T07:41:00.000Z" },
  { jobId: "job-3", noPesanan: "SO-CONTOH-2002", position: 2, plannedAction: "Ubah penjualan", status: "running", attempts: 1, action: null, accurateId: null, accurateNumber: null, error: null, note: null, finishedAt: null },
  { jobId: "job-3", noPesanan: "SO-CONTOH-2003", position: 3, plannedAction: "Buat penjualan", status: "queued", attempts: 0, action: null, accurateId: null, accurateNumber: null, error: null, note: null, finishedAt: null },
  { jobId: "job-2", noPesanan: "SO-CONTOH-1998", position: 1, plannedAction: "Buat penjualan", status: "queued", attempts: 0, action: null, accurateId: null, accurateNumber: null, error: null, note: null, finishedAt: null },
  { jobId: "job-2", noPesanan: "SO-CONTOH-1999", position: 2, plannedAction: "Ubah penjualan", status: "queued", attempts: 0, action: null, accurateId: null, accurateNumber: null, error: null, note: null, finishedAt: null },
  { jobId: "job-1", noPesanan: "SO-CONTOH-1888", position: 1, plannedAction: "Buat penjualan", status: "berhasil", attempts: 1, action: "create", accurateId: "acc-8", accurateNumber: "SO-CONTOH-1888", error: null, note: null, finishedAt: "2026-12-21T04:16:00.000Z" },
  { jobId: "job-1", noPesanan: "SO-CONTOH-1889", position: 2, plannedAction: "Ubah penjualan", status: "gagal", attempts: 1, action: "update", accurateId: null, accurateNumber: null, error: "Accurate menolak: pelanggan belum dipetakan dan nomor faktur sudah dipakai di database lain. Periksa mapping pelanggan lalu sync ulang.", note: null, finishedAt: "2026-12-21T04:17:00.000Z" },
];

const SYNC_LOGS: SyncLogRow[] = [
  { at: "2026-12-23T07:41:00.000Z", actor: "admin@toko-contoh.test", action: "sync", noPesanan: "SO-CONTOH-2001", note: "Faktur dibuat di Accurate." },
  { at: "2026-12-22T10:00:00.000Z", actor: "admin@toko-contoh.test", action: "ignore", noPesanan: "SO-CONTOH-1777", note: "Abaikan sync" },
  { at: "2026-12-21T04:17:00.000Z", actor: "admin@toko-contoh.test", action: "sync", noPesanan: "SO-CONTOH-1889", note: "Gagal: Accurate menolak karena pelanggan belum dipetakan. Nomor faktur sudah dipakai di database lain, mapping channel kosong, dan percobaan ulang dihentikan setelah tiga kali. Periksa mapping pelanggan, mapping channel, lalu sync ulang pesanan ini." },
  { at: "2026-12-20T03:00:00.000Z", actor: "sistem", action: "blocked", noPesanan: "SO-CONTOH-1666", note: "Ditahan: ACCURATE_SALES_PUSH belum enabled." },
  { at: "2026-12-19T02:00:00.000Z", actor: "admin@toko-contoh.test", action: "sync", noPesanan: "SO-CONTOH-1555", note: "Faktur diperbarui." },
  { at: "2026-12-18T02:00:00.000Z", actor: "admin@toko-contoh.test", action: "ignore", noPesanan: "SO-CONTOH-1444", note: "Abaikan sync" },
  { at: "2026-12-17T02:00:00.000Z", actor: "admin@toko-contoh.test", action: "sync", noPesanan: "SO-CONTOH-1333", note: "Pelanggan dibuat: Pembeli Contoh." },
];

const PRODUCTS: ProductPage = {
  total: 3,
  page: 0,
  pageSize: 25,
  month: "2026-12-01",
  missingAccurate: 0,
  rows: [
    { sku: "SKU-CONTOH-01", name: "Produk Contoh A", categoryId: "kat-1", categoryName: "Kategori Contoh", brandId: "merek-1", brandName: "Merek Contoh", active: true, accurateFound: "true", hpp: 42000, hppSource: "accurate", hppDate: "2026-12-01", hppCarried: false, hppUpdatedAt: "2026-12-01T02:00:00.000Z", firstSoldAt: "2026-10-02", ordered: true, updatedAt: "2026-12-01T02:00:00.000Z", updatedBy: "admin@toko-contoh.test" },
    { sku: "SKU-CONTOH-02", name: "Produk Contoh B", categoryId: "kat-1", categoryName: "Kategori Contoh", brandId: "merek-1", brandName: "Merek Contoh", active: true, accurateFound: "true", hpp: 71000, hppSource: "manual", hppDate: "2026-12-01", hppCarried: false, hppUpdatedAt: "2026-12-02T02:00:00.000Z", firstSoldAt: "2026-11-12", ordered: true, updatedAt: "2026-12-02T02:00:00.000Z", updatedBy: "admin@toko-contoh.test" },
    { sku: "SKU-CONTOH-03", name: "Produk Contoh C", categoryId: "kat-1", categoryName: "Kategori Contoh", brandId: "merek-1", brandName: "Merek Contoh", active: true, accurateFound: "true", hpp: 25000, hppSource: "accurate", hppDate: "2026-12-01", hppCarried: false, hppUpdatedAt: "2026-12-01T02:00:00.000Z", firstSoldAt: "2026-09-18", ordered: true, updatedAt: "2026-12-01T02:00:00.000Z", updatedBy: "admin@toko-contoh.test" },
  ],
};

const CATEGORIES: CatalogItem[] = [{ id: "kat-1", name: "Kategori Contoh", active: true }];
const BRANDS: CatalogItem[] = [{ id: "merek-1", name: "Merek Contoh", active: true }];

const HPP_RUN: HppRun = {
  id: "run-contoh",
  status: "done",
  trigger: "manual",
  startedBy: "admin@toko-contoh.test",
  startedAt: "2026-12-01T02:00:00.000Z",
  finishedAt: "2026-12-01T02:05:00.000Z",
  skuCount: 3,
  okCount: 3,
  notFoundCount: 0,
  errorCount: 0,
  error: null,
  pendingSkus: [],
  months: ["2026-12-01"],
  leaseToken: null,
  leaseUntil: null,
  mode: "gaps",
  targetMonth: null,
  summary: null,
  readings: [],
  writes: [],
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function urlOf(input: RequestInfo | URL): URL {
  const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  return new URL(raw, "http://shot.local");
}

function pathOf(input: RequestInfo | URL): string {
  try {
    return urlOf(input).pathname;
  } catch {
    return typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  }
}

export function installShotFetch() {
  if (typeof window === "undefined") return;
  const flag = "__accurateShotFetch";
  if ((window as unknown as Record<string, boolean>)[flag]) return;
  (window as unknown as Record<string, boolean>)[flag] = true;
  window.localStorage.setItem(ORDER_COLUMNS_KEY, JSON.stringify(["noPesanan", "day", "channel", "store", "sku", "qty", "status", "revenue", "profit"]));
  const original = window.history.replaceState.bind(window.history);
  window.history.replaceState = ((data: unknown, unused: string) => {
    original(data, unused, `${window.location.pathname}${window.location.search}`);
  }) as History["replaceState"];
  const native = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = pathOf(input);
    if (!path.startsWith("/api/")) return native(input, init);
    if (path === "/api/auth/me") {
      return json({
        email: "admin@toko-contoh.test",
        mode: "demo",
        storage: "local",
        role: "Super Admin",
        permissions: ["dashboard.view", "orders.view", "orders.edit", "products.view", "products.manage", "products.manage", "settings.manage", "sync.view", "sync.confirm", "sync.execute", "hpp.sync"],
      });
    }
    if (path === "/api/pending") return json({ channel: 0, geo: 0, bundle: 0, hpp: 1, orders: 3 });
    if (path === "/api/notifications") return json({ notices: [], unread: 0 });
    if (path === "/api/dashboard") return json({ reports: [{ report: report(1) }, { report: report(0.86) }], options: OPTIONS });
    if (path === "/api/orders/options") return json({ options: OPTIONS });
    if (path === "/api/orders") return json(ORDER_PAGE);
    if (path === "/api/meta") {
      return json({
        mode: "local",
        ephemeral: true,
        lastImportAt: "2026-12-04T08:00:00.000Z",
        orderCount: 128,
        lineCount: 240,
        openReviews: 3,
        accurateConnected: true,
        accurateConfigured: true,
        accurateUser: "admin@toko-contoh.test",
        ppnReportDate: "2026-11-30",
        salesPush: true,
        accurateDatabaseId: "123456789",
      });
    }
    if (path === "/api/sync/review") return json(SYNC_PAGE);
    if (path === "/api/sync/jobs") {
      const params = urlOf(input).searchParams;
      const pageSize = Number(params.get("pageSize") ?? 0);
      const page = Math.max(0, Number(params.get("page") ?? 0) || 0);
      const limit = Number(params.get("limit") ?? 0);
      const jobs = pageSize
        ? SYNC_JOBS.slice(page * pageSize, page * pageSize + pageSize)
        : SYNC_JOBS.slice(0, limit || SYNC_JOBS.length);
      const ids = new Set(jobs.map((item) => item.id));
      return json({
        jobs,
        items: SYNC_JOB_ITEMS.filter((item) => ids.has(item.jobId)),
        total: SYNC_JOBS.length,
        page,
        pageSize: pageSize || jobs.length,
        openNos: ["SO-CONTOH-2002", "SO-CONTOH-2003", "SO-CONTOH-1998", "SO-CONTOH-1999"],
        openCount: 2,
        serverTime: "2026-12-23T07:45:00.000Z",
      });
    }
    if (path === "/api/sync/log") {
      const params = urlOf(input).searchParams;
      const q = (params.get("q") ?? "").toLowerCase();
      const action = params.get("action") ?? "";
      const filtered = SYNC_LOGS.filter((row) => (!q || row.noPesanan.toLowerCase().includes(q)) && (!action || row.action === action));
      const limit = Number(params.get("limit") ?? 0);
      const pageSize = limit || Number(params.get("pageSize") ?? 25) || 25;
      const page = limit ? 0 : Math.max(0, Number(params.get("page") ?? 0) || 0);
      return json({
        log: filtered.slice(page * pageSize, page * pageSize + pageSize),
        total: filtered.length,
        page,
        pageSize,
        lastSync: { at: "2026-12-23T07:41:00.000Z", actor: "admin@toko-contoh.test" },
      });
    }
    if (path === "/api/sync/history") {
      return json({
        log: SYNC_LOGS,
      });
    }
    if (path === "/api/accurate/databases") return json({ databases: [{ id: "123456789", alias: "Database Contoh" }] });
    if (path === "/api/products/page") return json(PRODUCTS);
    if (path === "/api/catalog/kategori") return json(CATEGORIES);
    if (path === "/api/catalog/merek") return json(BRANDS);
    if (path === "/api/products/sync") return json({ run: HPP_RUN, runs: [HPP_RUN], configured: true });
    if (path === "/api/products") return json({ rows: PRODUCTS.rows, month: "2026-12-01" });
    return json({});
  };
}
