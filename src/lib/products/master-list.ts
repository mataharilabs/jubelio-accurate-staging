import { dashboardOrderHref } from "@/lib/domain/order-list";
import { previousMonthRange, wibDate } from "@/lib/domain/phase3";
import { clampPageSize } from "@/lib/page-size";
import { monthStart } from "@/lib/products/cost";
import { matchesProductQuery, type ProductFilter } from "@/lib/products/query";

export const PRODUCT_COLUMNS = [
  { id: "sku", label: "SKU", numeric: false, defaultVisible: true },
  { id: "name", label: "Nama", numeric: false, defaultVisible: true },
  { id: "category", label: "Kategori", numeric: false, defaultVisible: true },
  { id: "brand", label: "Brand", numeric: false, defaultVisible: true },
  { id: "hpp", label: "HPP", numeric: true, defaultVisible: true },
  { id: "hppDate", label: "Bulan HPP", numeric: true, defaultVisible: false },
  { id: "accurate", label: "Accurate", numeric: false, defaultVisible: true },
  { id: "active", label: "Status data", numeric: false, defaultVisible: true },
  { id: "ordered", label: "Pernah dipesan", numeric: false, defaultVisible: false },
  { id: "firstSold", label: "Pertama terjual", numeric: true, defaultVisible: false },
  { id: "updatedAt", label: "Diperbarui", numeric: true, defaultVisible: false },
] as const;

export type ProductColumnId = (typeof PRODUCT_COLUMNS)[number]["id"];
export const PRODUCT_COLUMNS_KEY = "cols:products";

const SORT_FIELDS = new Set<string>(PRODUCT_COLUMNS.map((column) => column.id));

export type ProductSortField = ProductColumnId;
export type ProductGap = "" | "noHpp" | "notInAccurate" | "incomplete";
export type ProductDataStatus = "active" | "deleted" | "all";
export type ProductOrdered = "" | "yes" | "no";
export type ProductPeriodPreset = "prev" | "month" | "custom";

export type ProductFilters = {
  q: string;
  brand: string;
  category: string;
  ordered: ProductOrdered;
  gap: ProductGap;
  dataStatus: ProductDataStatus;
  /** YYYY-MM. Empty lets the server use the current WIB month. */
  month: string;
  sort: string;
  page: number;
  limit: number;
};

export type ProductListRow = {
  sku: string;
  name: string;
  categoryId: string | null;
  categoryName: string | null;
  brandId: string | null;
  brandName: string | null;
  active: boolean;
  accurateFound: "true" | "false" | "unknown";
  hpp: number | null;
  hppSource: "accurate" | "manual" | null;
  hppDate: string | null;
  hppCarried: boolean;
  hppUpdatedAt: string | null;
  firstSoldAt: string | null;
  ordered: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
};

export type ProductPage = {
  total: number;
  page: number;
  pageSize: number;
  month: string;
  missingAccurate: number;
  rows: ProductListRow[];
};

export function defaultProductColumns(): ProductColumnId[] {
  return PRODUCT_COLUMNS.filter((column) => column.defaultVisible).map((column) => column.id);
}

export function emptyProductFilters(limit = 25): ProductFilters {
  return {
    q: "",
    brand: "",
    category: "",
    ordered: "",
    gap: "",
    dataStatus: "active",
    month: "",
    sort: "",
    page: 0,
    limit,
  };
}

function isSortField(field: string): field is ProductSortField {
  return SORT_FIELDS.has(field);
}

export function parseProductSort(raw: string | null | undefined): { field: ProductSortField; desc: boolean } {
  const text = (raw ?? "").trim();
  if (!text) return { field: "sku", desc: false };
  const desc = text.startsWith("-");
  const field = desc ? text.slice(1) : text;
  if (!isSortField(field)) return { field: "sku", desc: false };
  return { field, desc };
}

export function formatProductSort(field: ProductSortField, desc: boolean): string {
  if (field === "sku" && !desc) return "";
  return desc ? `-${field}` : field;
}

export function toggleProductSort(current: string, field: ProductSortField): string {
  const parsed = parseProductSort(current);
  if (parsed.field === field) return formatProductSort(field, !parsed.desc);
  const column = PRODUCT_COLUMNS.find((item) => item.id === field);
  return formatProductSort(field, Boolean(column?.numeric));
}

const GAPS = new Set(["noHpp", "notInAccurate", "incomplete"]);

export function parseProductSearch(params: URLSearchParams, fallbackLimit = 25): ProductFilters {
  const filters = emptyProductFilters(clampPageSize(params.get("limit") ?? params.get("pageSize"), fallbackLimit));
  filters.q = params.get("q") ?? "";
  filters.brand = params.get("brand") ?? "";
  filters.category = params.get("category") ?? "";
  const ordered = params.get("ordered");
  filters.ordered = ordered === "yes" || ordered === "no" ? ordered : "";
  const gap = params.get("gap") ?? "";
  if (GAPS.has(gap)) filters.gap = gap as ProductGap;
  else if (params.get("noHpp") === "1") filters.gap = "noHpp";
  else if (params.get("notInAccurate") === "1") filters.gap = "notInAccurate";
  else if (params.get("incomplete") === "1") filters.gap = "incomplete";
  const dataStatus = params.get("dataStatus");
  filters.dataStatus = dataStatus === "deleted" || dataStatus === "all" ? dataStatus : "active";
  filters.month = (params.get("month") ?? "").slice(0, 7);
  filters.sort = params.get("sort") ?? "";
  const page = Number(params.get("page") ?? "0");
  filters.page = Number.isFinite(page) && page > 0 ? Math.floor(page) : 0;
  return filters;
}

export function productSearchParams(filters: ProductFilters): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.q) params.set("q", filters.q);
  if (filters.brand) params.set("brand", filters.brand);
  if (filters.category) params.set("category", filters.category);
  if (filters.ordered) params.set("ordered", filters.ordered);
  if (filters.gap) params.set("gap", filters.gap);
  if (filters.dataStatus !== "active") params.set("dataStatus", filters.dataStatus);
  if (filters.month) params.set("month", filters.month.slice(0, 7));
  const parsed = parseProductSort(filters.sort);
  const sort = formatProductSort(parsed.field, parsed.desc);
  if (sort) params.set("sort", sort);
  if (filters.page) params.set("page", String(filters.page));
  if (filters.limit !== 25) params.set("limit", String(filters.limit));
  return params;
}

/** Query string the Excel export already understands (`noHpp=1`, not `gap`). */
export function productExportParams(filters: ProductFilters, picked: string[] = []): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.q) params.set("q", filters.q);
  if (filters.month) params.set("month", filters.month.slice(0, 7));
  if (filters.gap === "noHpp") params.set("noHpp", "1");
  if (filters.gap === "notInAccurate") params.set("notInAccurate", "1");
  if (filters.gap === "incomplete") params.set("incomplete", "1");
  params.set("dataStatus", filters.dataStatus);
  if (filters.brand) params.set("brand", filters.brand);
  if (filters.category) params.set("category", filters.category);
  if (filters.ordered) params.set("ordered", filters.ordered);
  if (picked.length) params.set("skus", picked.join(","));
  return params;
}

export function readProductColumns(urlValue: string | null, stored: string | null): ProductColumnId[] {
  const all = PRODUCT_COLUMNS.map((column) => column.id);
  const allowed = new Set<string>(all);
  const parse = (raw: string | null): ProductColumnId[] => {
    if (!raw) return [];
    let parts: string[] = [];
    const trimmed = raw.trim();
    if (trimmed.startsWith("[")) {
      try {
        const json = JSON.parse(trimmed) as unknown;
        if (Array.isArray(json)) parts = json.map((item) => String(item));
      } catch {
        parts = [];
      }
    } else {
      parts = trimmed.split(",");
    }
    const picked = new Set(parts.map((item) => item.trim()).filter((item) => allowed.has(item)));
    return all.filter((id) => picked.has(id));
  };
  const fromUrl = parse(urlValue);
  if (fromUrl.length) return fromUrl;
  const fromStore = parse(stored);
  if (fromStore.length) return fromStore;
  return defaultProductColumns();
}

export function toProductFilter(filters: ProductFilters): ProductFilter {
  return {
    q: filters.q,
    brandId: filters.brand || undefined,
    categoryId: filters.category || undefined,
    ordered: filters.ordered || undefined,
    noHpp: filters.gap === "noHpp",
    notInAccurate: filters.gap === "notInAccurate",
    incomplete: filters.gap === "incomplete",
    active: filters.dataStatus,
  };
}

function textCmp(a: string, b: string, desc: boolean): number {
  const compared = a.localeCompare(b, "id", { sensitivity: "base" });
  return desc ? -compared : compared;
}

function numCmp(a: number | null, b: number | null, desc: boolean): number {
  if (a == null && b == null) return 0;
  if (a == null) return 1;
  if (b == null) return -1;
  if (a === b) return 0;
  return desc ? b - a : a - b;
}

function boolCmp(a: boolean, b: boolean, desc: boolean): number {
  if (a === b) return 0;
  const orderedFirst = a ? -1 : 1;
  return desc ? -orderedFirst : orderedFirst;
}

export function compareProductRows(a: ProductListRow, b: ProductListRow, sort: string): number {
  const { field, desc } = parseProductSort(sort);
  let primary = 0;
  if (field === "name") primary = textCmp(a.name, b.name, desc);
  else if (field === "category") primary = textCmp(a.categoryName ?? "", b.categoryName ?? "", desc);
  else if (field === "brand") primary = textCmp(a.brandName ?? "", b.brandName ?? "", desc);
  else if (field === "hpp") primary = numCmp(a.hpp, b.hpp, desc);
  else if (field === "hppDate") primary = numCmp(a.hppDate ? Date.parse(a.hppDate) : null, b.hppDate ? Date.parse(b.hppDate) : null, desc);
  else if (field === "accurate") primary = textCmp(a.accurateFound, b.accurateFound, desc);
  else if (field === "active") primary = boolCmp(a.active, b.active, desc);
  else if (field === "ordered") primary = boolCmp(a.ordered, b.ordered, desc);
  else if (field === "firstSold") primary = numCmp(a.firstSoldAt ? Date.parse(a.firstSoldAt) : null, b.firstSoldAt ? Date.parse(b.firstSoldAt) : null, desc);
  else if (field === "updatedAt") primary = numCmp(a.updatedAt ? Date.parse(a.updatedAt) : null, b.updatedAt ? Date.parse(b.updatedAt) : null, desc);
  else primary = textCmp(a.sku, b.sku, desc);
  if (primary !== 0) return primary;
  return a.sku.localeCompare(b.sku, "id", { sensitivity: "base" });
}

export function pageProductRows(rows: ProductListRow[], filters: ProductFilters, ordered: ReadonlySet<string>): ProductPage {
  const month = monthStart(filters.month || "1970-01");
  const query = toProductFilter(filters);
  const matched = rows.filter((row) => matchesProductQuery(row, query, filters.ordered ? ordered : null));
  const sorted = [...matched].sort((a, b) => compareProductRows(a, b, filters.sort));
  const limit = clampPageSize(filters.limit, 25);
  const page = Number.isFinite(filters.page) && filters.page > 0 ? Math.floor(filters.page) : 0;
  return {
    total: sorted.length,
    page,
    pageSize: limit,
    month,
    missingAccurate: matched.filter((row) => row.accurateFound === "false").length,
    rows: sorted.slice(page * limit, page * limit + limit),
  };
}

function numOrNull(value: unknown): number | null {
  if (value == null || value === "") return null;
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function textOrNull(value: unknown): string | null {
  if (value == null || value === "") return null;
  return String(value);
}

export function mapProductListRow(raw: unknown): ProductListRow | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  const sku = textOrNull(row.sku);
  if (!sku) return null;
  const accurate = row.accurateFound === "true" || row.accurateFound === "false" ? row.accurateFound : "unknown";
  const source = row.hppSource === "manual" || row.hppSource === "accurate" ? row.hppSource : null;
  return {
    sku,
    name: row.name == null ? "" : String(row.name),
    categoryId: textOrNull(row.categoryId),
    categoryName: textOrNull(row.categoryName),
    brandId: textOrNull(row.brandId),
    brandName: textOrNull(row.brandName),
    active: row.active !== false,
    accurateFound: accurate,
    hpp: numOrNull(row.hpp),
    hppSource: source,
    hppDate: textOrNull(row.hppDate),
    hppCarried: row.hppCarried === true,
    hppUpdatedAt: textOrNull(row.hppUpdatedAt),
    firstSoldAt: textOrNull(row.firstSoldAt)?.slice(0, 10) ?? null,
    ordered: row.ordered === true,
    updatedAt: textOrNull(row.updatedAt),
    updatedBy: textOrNull(row.updatedBy),
  };
}

export function mapProductPage(raw: unknown): ProductPage | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  const rows = Array.isArray(row.rows) ? row.rows.map(mapProductListRow).filter((item): item is ProductListRow => item != null) : [];
  const pageSize = numOrNull(row.pageSize);
  return {
    total: numOrNull(row.total) ?? 0,
    page: numOrNull(row.page) ?? 0,
    pageSize: pageSize && pageSize > 0 ? pageSize : 25,
    month: String(row.month ?? "").slice(0, 10),
    missingAccurate: numOrNull(row.missingAccurate) ?? 0,
    rows,
  };
}

export type ListSource = {
  sku: string;
  name: string;
  categoryId: string | null;
  categoryName: string | null;
  brandId: string | null;
  brandName: string | null;
  active: boolean;
  accurateFound: string;
  hpp: number | null;
  hppSource: "accurate" | "manual" | null;
  hppDate: string | null;
  hppCarried: boolean;
  hppUpdatedAt?: string | null;
  firstSoldAt: string | null;
  updatedAt?: string | null;
  updatedBy?: string | null;
};

export function toListRow(row: ListSource, ordered: ReadonlySet<string>): ProductListRow {
  const accurate = row.accurateFound === "true" || row.accurateFound === "false" ? row.accurateFound : "unknown";
  return {
    sku: row.sku,
    name: row.name,
    categoryId: row.categoryId,
    categoryName: row.categoryName,
    brandId: row.brandId,
    brandName: row.brandName,
    active: row.active,
    accurateFound: accurate,
    hpp: row.hpp,
    hppSource: row.hppSource,
    hppDate: row.hppDate,
    hppCarried: row.hppCarried,
    hppUpdatedAt: row.hppUpdatedAt ?? null,
    firstSoldAt: row.firstSoldAt,
    ordered: ordered.has(row.sku),
    updatedAt: row.updatedAt ?? null,
    updatedBy: row.updatedBy ?? null,
  };
}

/** Last full WIB month, or the caller's dates with the ends swapped when needed. */
export function normalizeProductPeriod(from: string, to: string, today = wibDate()): { from: string; to: string } {
  const start = from.trim();
  const end = to.trim();
  if (!start && !end) return previousMonthRange(today);
  const left = start || end;
  const right = end || start;
  return left <= right ? { from: left, to: right } : { from: right, to: left };
}

/** Master Pesanan filtered to this SKU. Cancelled orders stay out; returns stay in. */
export function productPesananHref(sku: string, from: string, to: string): string {
  return dashboardOrderHref({
    from,
    to,
    preset: from || to ? "custom" : "",
    skus: [sku],
    includeReturns: true,
    extra: { excludeCancelled: true },
  });
}
