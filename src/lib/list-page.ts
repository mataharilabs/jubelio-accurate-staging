import { clampPageSize } from "@/lib/page-size";
import { lastNDays } from "@/lib/domain/phase3";

export type ListPageQuery = {
  page: number;
  pageSize: number;
  q: string;
};

export type ListPage<T> = {
  rows: T[];
  total: number;
  page: number;
  pageSize: number;
};

export function parsePage(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(value ?? 0);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0;
}

export function parseListPage(params: URLSearchParams, fallbackSize = 25): ListPageQuery {
  return {
    page: parsePage(params.get("page")),
    pageSize: clampPageSize(params.get("limit") ?? params.get("pageSize"), fallbackSize),
    q: (params.get("q") ?? "").trim(),
  };
}

export function pageSlice<T>(rows: readonly T[], page: number, pageSize: number): ListPage<T> {
  const size = Math.max(1, pageSize);
  const total = rows.length;
  const pages = Math.max(1, Math.ceil(total / size) || 1);
  const safe = Math.min(Math.max(0, page), pages - 1);
  const start = safe * size;
  return { rows: rows.slice(start, start + size), total, page: safe, pageSize: size };
}

export function rangeOf(page: number, pageSize: number): { from: number; to: number } {
  const size = Math.max(1, pageSize);
  const from = Math.max(0, page) * size;
  return { from, to: from + size - 1 };
}

/** Nomor pesanan biasanya panjang dan berisi angka; pencarian seperti itu tetap menjangkau riwayat lama. */
export function looksLikeOrderNo(q: string): boolean {
  const text = q.trim();
  if (text.length < 6) return false;
  return /[0-9]{6,}/.test(text) || (text.includes("-") && /[0-9]/.test(text));
}

export function defaultLast30Days(): { from: string; to: string } {
  return lastNDays(30);
}

export function escapeIlike(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_");
}
