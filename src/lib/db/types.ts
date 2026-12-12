import type { LossAnalysis } from "@/lib/domain/loss-cause";

export type SyncCategory = "Baru" | "Berubah" | "Returned" | "Batal" | "Status saja" | "Sama";
export type ChangeDecision = "confirmed" | "ignored" | null;
export type VersionSource = "import_raw" | "import_clean" | "manual_edit" | "manual_delete" | "cancel" | "manual";

export type OrderLine = {
  id: string;
  sku: string;
  productName: string;
  qty: number;
  unitPrice: number | null;
  subTotal: number | null;
  unitDiskon: number | null;
  revenuePerUnit: number | null;
  missingWeight: boolean;
  bundleKey: string | null;
  /** Reserved for a future COGS table. Gross profit = revenue − unitCogs × qty. */
  unitCogs: number | null;
  flags: string[];
};

export type OrderVersion = {
  id: string;
  noPesanan: string;
  versionNo: number;
  importId: string | null;
  source: VersionSource;
  createdAt: string;
  createdBy: string | null;
  isCurrent: boolean;
  tanggal: string;
  day: string;
  channel: string;
  storeName: string;
  customerName: string;
  customerCode: string;
  province: string;
  city: string;
  kurir: string;
  status: string;
  lokasiGudang: string | null;
  totalNilaiPesanan: number | null;
  totalDiskon: number;
  qty: number;
  revenue: number | null;
  lines: OrderLine[];
  dataStatus?: "active" | "deleted";
  contentUpdatedAt?: string | null;
  returnCase?: 1 | 2 | 3 | null;
  parentNoPesanan?: string | null;
  lossSibling?: boolean;
};

export type FieldChange = {
  id: string;
  noPesanan: string;
  fromVersionId: string | null;
  toVersionId: string;
  field: string;
  kind: "changed" | "added" | "removed";
  oldValue: string | null;
  newValue: string | null;
};

export type ImportRecord = {
  id: string;
  filename: string;
  source: "raw" | "clean" | "sample" | "api";
  createdAt: string;
  createdBy: string | null;
  orderCount: number;
  lineCount: number;
  newVersions: number;
  unchanged: number;
  fromDay: string | null;
  toDay: string | null;
};

export type SyncState = {
  noPesanan: string;
  lastSyncedVersionId: string | null;
  accurateId: string | null;
  accurateNumber: string | null;
  lastSyncStatus: "tersinkron" | "gagal" | "void" | null;
  decision: ChangeDecision;
  decisionVersionId: string | null;
  updatedAt: string;
  syncedAt?: string | null;
};

export type SyncBatch = {
  id: string;
  createdAt: string;
  createdBy: string | null;
  orderCount: number;
  successCount: number;
  failCount: number;
  totalNilai: number;
  revenue: number;
  note: string;
};

export type SyncBatchItem = {
  id: string;
  batchId: string;
  noPesanan: string;
  versionId: string;
  category: SyncCategory;
  action: "create" | "update" | "delete";
  status: "berhasil" | "gagal";
  accurateId: string | null;
  accurateNumber: string | null;
  error: string | null;
  createdAt: string;
};

export type BundleWeight = {
  id: string;
  bundleKey: string;
  bobot: number;
  updatedAt: string;
  confirmedAt?: string | null;
};

export type BundleWeightSource = "manual" | "auto" | "import";
export type BundleWeightBasis = "price" | "equal";

export type BundleComponent = {
  id: string;
  bundleSku: string;
  sku: string;
  qty: number;
  weightPct: number;
  position: number;
  legacyKey: string | null;
  updatedAt: string;
  confirmedAt?: string | null;
  /** True until an admin saves the paket. Auto-created rows start true. */
  needsReview: boolean;
  weightSource: BundleWeightSource;
  weightBasis: BundleWeightBasis | null;
};

export type BundleDefinition = {
  bundleSku: string;
  confirmedAt: string | null;
  updatedAt: string | null;
  needsReview: boolean;
  weightBasis: BundleWeightBasis | null;
  components: { sku: string; qty: number; weightPct: number }[];
};

/** Paket yang masih missing_weight pada pesanan aktif dan belum punya baris komponen. */
export type BundlePlaceholder = {
  bundleSku: string;
  componentSkus: string[];
  orders: number;
  firstDay: string | null;
  lastDay: string | null;
};

/** Rentang pesanan current yang memakai satu atau beberapa paket. */
export type BundleAffectedOrders = {
  orders: number;
  firstDay: string | null;
  lastDay: string | null;
};

export type GeoOrderCount = {
  province: string;
  city: string;
  orders: number;
};

export type ChannelMapRow = {
  id: string;
  channelRaw: string;
  storeRaw: string;
  channel: string;
  store: string;
  needsReview: boolean;
  mappedAt?: string | null;
};

export type ProvinceMapRow = {
  id: string;
  raw: string;
  official: string;
  needsReview: boolean;
  mappedAt?: string | null;
};

export type CityMapRow = {
  id: string;
  provinceRaw: string;
  cityRaw: string;
  official: string;
  needsReview: boolean;
  mappedAt?: string | null;
};

export type ReviewItem = {
  id: string;
  kind: "channel_store" | "province" | "city" | "bobot";
  rawKey: string;
  detail: Record<string, string>;
  status: "open" | "resolved";
  /** Set when closed (migration 0040). Missing on rows closed before it. */
  resolvedAt?: string | null;
  updatedAt?: string | null;
};

export type CustomerMapping = {
  id: string;
  matchType: "toko" | "channel";
  matchValue: string;
  customerNo: string;
  customerName: string;
};

export type LocationMapping = {
  id: string;
  lokasiGudang: string;
  branchName: string;
  warehouseName: string;
};

export type AppSettings = {
  customerMappings: CustomerMapping[];
  locationMappings: LocationMapping[];
  defaultCustomerNo: string;
  defaultCustomerName: string;
  accurateDatabaseId: string;
  requireWarehouse: boolean;
  jubelioLocations: string[];
  ppnReportDate: string;
  defaultWarehouse: string;
  defaultBranch: string;
};

export type AccurateCustomerCache = {
  nameKey: string;
  name: string;
  customerNo: string;
  accurateId: string | null;
  createdAt: string;
};

export type AccurateTokens = {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: string | null;
  scope: string | null;
  userEmail: string | null;
  updatedAt: string;
};

export type DashboardQuery = {
  from: string | null;
  to: string | null;
  granularity: "day" | "week" | "month";
  channels: string[];
  stores: string[];
  provinces: string[];
  cities: string[];
  statuses: string[];
  couriers: string[];
  skus: string[];
  brands?: string[];
  categories?: string[];
  /** When false (default), Dashboard Toko and Dashboard Produk leave RETURNED orders out of the totals. */
  includeReturns?: boolean;
  /** Exclude PPN: revenue ÷ 1,11 and HPP without the ×1,11 markup. Platform fees and marketing stay as they are. */
  excludePpn?: boolean;
  /**
   * `produk` uses dashboard_produk: sums of sales lines after the bundle split.
   * Empty skus means every line SKU. Toko stays on dashboard_report.
   */
  scope?: "toko" | "produk";
};

export type GroupRow = {
  key: string;
  gross: number;
  net: number;
  qty: number;
  orders: number;
  hpp?: number;
  fee?: number;
  profit?: number;
  marketing?: number;
  brand?: string;
  category?: string;
  name?: string;
  miss?: boolean;
  mpNet?: number;
  mpCovered?: number;
  returnQty?: number;
  returnNet?: number;
  returnOrders?: number;
};
export type ProductRow = GroupRow & { sku: string; name: string; share: number };
export type MatrixRow = {
  store: string;
  channel: string;
  gross: number;
  net: number;
  hpp: number;
  fee: number;
  qty: number;
  orders: number;
  profit: number;
  marketing?: number;
  mpNet: number;
  mpCovered: number;
  miss?: boolean;
};
export type AllocBaseRow = { store: string; channel: string; net: number; hpp?: number; fee?: number };
export type ProductChannelRow = {
  sku: string;
  name: string;
  channel: string;
  qty: number;
  net: number;
  hpp: number;
  fee: number;
  profit: number;
  orders: number;
  miss?: boolean;
};
export type GeoRow = { key: string; net: number; orders: number; qty: number; share: number; gross?: number; hpp?: number; fee?: number; profit?: number };

export type StoreLossRow = { channel: string; storeName: string; orders: number; loss: number };
export type StoreUnpaidRow = { channel: string; storeName: string; orders: number; net: number };

/** One order on the toko dashboard. Profit is revenue − HPP − platform fee, without marketing. */
export type DashboardOrderRow = {
  noPesanan: string;
  day: string;
  channel: string;
  storeName: string;
  gross: number;
  net: number;
  profit: number;
  hpp?: number;
  fee?: number;
  qty?: number;
  miss?: boolean;
};

export type DashboardLossOrders = {
  orders: number;
  /** Sum of the negative profits. Zero or negative. */
  loss: number;
  rows: DashboardOrderRow[];
};

export type DashboardOrderRanks = {
  gross: DashboardOrderRow[];
  net: DashboardOrderRow[];
  profit: DashboardOrderRow[];
};

export type MarketingLineRow = {
  store: string;
  platform: string;
  spend: number;
  adsRevenue: number | null;
  channels: string[];
  targetNet: number;
  targetHpp: number;
  targetFee: number;
};

export type DashboardReport = {
  kpis: {
    gross: number;
    disc: number;
    net: number;
    orders: number;
    qty: number;
    aov: number;
    days: number;
    hpp: number;
    fee: number;
    marketing: number;
    profit: number;
    missingSkus: number;
    missingSkuSample?: string[];
    returnsOrders?: number;
    returnsNet?: number;
    returnsQty?: number;
    mpNet?: number;
    mpCovered?: number;
  };
  trend: { bucket: string; label: string; gross: number; net: number; orders: number; hpp?: number; fee?: number; profit?: number; marketing?: number }[];
  channels: GroupRow[];
  stores: GroupRow[];
  products: ProductRow[];
  provinces: GeoRow[];
  cities: GeoRow[];
  brands?: GroupRow[];
  categories?: GroupRow[];
  lossStores?: StoreLossRow[];
  unpaidStores?: StoreUnpaidRow[];
  topProfit?: { sku: string; name: string; qty: number; net: number; profit: number; miss?: boolean }[];
  /** Best orders for each metric. Missing until migration 0020 is applied. */
  topOrders?: DashboardOrderRanks;
  /** Worst orders for each metric (smallest, and for profit the most negative). */
  worstOrders?: DashboardOrderRanks;
  /** Unpaid orders, largest revenue first. Not ranked by the sales metric. */
  unpaidOrders?: DashboardOrderRow[];
  /** Orders with profit below zero for the current filter: count, summed loss (negative) and the 40 worst rows. Toko only. */
  lossOrders?: DashboardLossOrders;
  matrix?: MatrixRow[];
  allocBase?: AllocBaseRow[];
  productChannels?: ProductChannelRow[];
  marketingLines?: MarketingLineRow[];
  /** Latest marketing period end that overlaps this window. */
  marketingThrough?: string | null;
  marketingThroughByStore?: Record<string, string>;
};

export type FilterOptions = {
  channels: string[];
  stores: string[];
  provinces: string[];
  cities: string[];
  statuses: string[];
  couriers: string[];
  skus: string[];
  brands?: string[];
  places?: { province: string; city: string }[];
  minDay: string | null;
  maxDay: string | null;
};

export type AppMeta = {
  mode: "local" | "supabase";
  ephemeral: boolean;
  lastImportAt: string | null;
  orderCount: number;
  lineCount: number;
  openReviews: number;
  accurateConnected: boolean;
  accurateConfigured: boolean;
  accurateUser: string | null;
  ppnReportDate?: string | null;
};

export type OrderQuery = {
  day: string | null;
  from?: string | null;
  to?: string | null;
  statuses?: string[];
  dataStatus?: "active" | "deleted" | "all";
  channels?: string[];
  stores?: string[];
  provinces?: string[];
  cities?: string[];
  brands?: string[];
  sync?: "" | "need" | "done";
  loss?: boolean;
  unpaid?: boolean;
  /** `paid`, `unpaid`, or `paid_selisih`. Legacy `unpaid` still means unpaid. */
  payment?: "" | "unpaid" | "paid" | "paid_selisih";
  /** `profit`, `loss`, `zero`, or `hppMissing`. Legacy `loss` still means rugi. */
  special?: "" | "profit" | "loss" | "zero" | "hppMissing";
  /**
   * `field` ascending or `-field` descending.
   * Legacy `profit` (no sign) stays ascending Profit Pesanan, worst first.
   * Empty means newest day, then no pesanan.
   */
  sort?: string;
  /** Drop RETURNED lines. Master Pesanan leaves this off unless a dashboard link sets it. */
  excludeReturns?: boolean;
  /** Drop cancelled lines. Used by the thin-margin links. */
  excludeCancelled?: boolean;
  /** Exclude PPN: revenue ÷ 1,11 and HPP without the ×1,11 markup (same switch as the dashboard). */
  excludePpn?: boolean;
  /** Exact SKU match. Does not use the search box substring. */
  skus?: string[];
  q: string;
  page: number;
  pageSize: number;
};

export type OrderPageRow = {
  lineId: string;
  versionId: string;
  noPesanan: string;
  tanggal: string;
  day: string;
  channel: string;
  storeName: string;
  sku: string;
  productName: string;
  qty: number;
  unitPrice: number | null;
  subTotal: number | null;
  totalNilaiPesanan: number | null;
  totalDiskon: number;
  unitDiskon: number | null;
  revenuePerUnit: number | null;
  customerName: string;
  customerCode: string;
  province: string;
  city: string;
  kurir: string;
  status: string;
  flags: string[];
  /** Unit HPP (DPP). The list column uses `hppAmount`. */
  hpp?: number | null;
  /** Line HPP including PPN. Missing cost counts as 0. */
  hppAmount?: number | null;
  hppCarried?: boolean;
  hppMissing?: boolean;
  /** Line revenue after discount. */
  revenue?: number | null;
  /** This line's share of the reducing platform fee. */
  feeProduk?: number | null;
  /** Order reducing platform fee, repeated on every line. */
  orderFee?: number | null;
  /** Same as orderFee. Kept so older readers of the list payload still see the order total. */
  fee?: number | null;
  /** Line profit: revenue − HPP − fee share. Marketing is not included. */
  profitProduk?: number | null;
  grossProfit?: number | null;
  /** Order profit, repeated on every line of the pesanan. Marketing is not included. */
  profit?: number | null;
  orderProfit?: number | null;
  /**
   * Profit basis for the Rugi filter: kept lines when a SKU or brand filter is set,
   * otherwise the whole order. Same components as orders_page class profit.
   * Absent until migration 0030 is applied.
   */
  classGross?: number;
  classNet?: number;
  classHpp?: number;
  classFee?: number;
  /** Any in-scope line has unit cost NULL or 0. */
  classHppMissing?: boolean;
  pctHpp?: number | null;
  /** Line fee share / line revenue. */
  pctFeeProduk?: number | null;
  /** Order fee / order revenue, repeated on every line. */
  pctFee?: number | null;
  pctProfit?: number | null;
  paymentStatus?: "unpaid" | "paid" | "paid_selisih" | null;
  paidAt?: string | null;
  paidAtSource?: "payment" | "settlement" | null;
  dataStatus?: "active" | "deleted";
  contentUpdatedAt?: string | null;
  returnCase?: 1 | 2 | 3 | null;
  parentNoPesanan?: string | null;
  lossSibling?: boolean;
  syncedAt?: string | null;
  synced?: boolean;
  source?: string;
  paidVia?: "settlement" | "manual" | null;
};

export type OrderDetailLine = {
  lineId: string;
  sku: string;
  productName: string;
  qty: number;
  unitPrice: number | null;
  revenue: number;
  hpp: number;
  hppMissing: boolean;
  feeShare: number;
  profitProduk: number;
  pctHpp: number | null;
  pctFee: number | null;
  pctProfit: number | null;
};

export type OrderDetailFee = {
  id: string;
  sku: string | null;
  feeGroup: string;
  feeName: string;
  amount: number;
  reducesProfit: boolean;
  countsInProfit: boolean;
};

export type OrderDetailPayment = {
  id: string;
  amount: number;
  paidAt: string;
  method: string;
  note: string;
};

export type OrderDetailVersion = {
  id: string;
  versionNo: number;
  source: string;
  createdAt: string;
  status: string;
};

export type OrderDetail = {
  found?: boolean;
  noPesanan: string;
  day: string;
  tanggal: string;
  channel: string;
  storeName: string;
  status: string;
  customerName: string;
  customerCode: string;
  province: string;
  city: string;
  kurir: string;
  dataStatus: "active" | "deleted";
  contentUpdatedAt: string | null;
  returnCase: 1 | 2 | 3 | null;
  lossSibling: boolean;
  revenue: number;
  hpp: number;
  fee: number;
  profit: number;
  paymentStatus: "unpaid" | "paid" | "paid_selisih" | null;
  paidVia: "settlement" | "manual" | null;
  paidAt: string | null;
  paidAtSource: "payment" | "settlement" | null;
  syncedAt: string | null;
  synced: boolean;
  accurateId: string | null;
  accurateNumber: string | null;
  lines: OrderDetailLine[];
  fees: OrderDetailFee[];
  payments: OrderDetailPayment[];
  versions: OrderDetailVersion[];
};

export type OrderPage = {
  total: number;
  orders: number;
  /** Only with special=loss: number of loss orders and their summed (negative) profit for the current filter. */
  lossOrders?: number;
  lossTotal?: number;
  /** Only with special=loss, and only after migration 0030. Cause labels are applied in the app. */
  lossAnalysis?: LossAnalysis;
  page: number;
  pages: number;
  rows: OrderPageRow[];
};

export type SyncReviewRow = {
  noPesanan: string;
  day: string;
  category: SyncCategory;
  decision: ChangeDecision;
  selectable: boolean;
  summary: string;
  current: OrderVersion;
  baseline: OrderVersion | null;
  changes: FieldChange[];
  accurateNumber: string | null;
  syncedAt?: string | null;
  /** Latest failed sync for this version, until a later success. */
  lastSyncError?: string | null;
};

export type ImportResult = {
  importId: string;
  orders: number;
  lines: number;
  newVersions: number;
  unchanged: number;
  dropped: number;
  reviews: number;
};
