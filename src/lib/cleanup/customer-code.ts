/**
 * AJ-41 Kode Customer.
 *
 * From 1 December 2026 (order day, WIB calendar date) the customer code stored on an order is the first
 * 5 characters of the buyer name exactly as stored: letters, digits, "*", spaces and symbols all count.
 * No trim, no uppercase. It is counted in Unicode code points, not bytes or UTF-16 units, so an emoji is one
 * character. A name shorter than 5 characters is kept whole. An empty name gives "" (order_versions.customer_code
 * is NOT NULL, so "" stands for "no code").
 *
 * Orders before that day keep the old 3-letter code from the Rapi report.
 * The order day is OrderVersion.day (order_versions.order_day): the WIB calendar date of the Jubelio
 * transaction date, the same value that drives the tutup buku check.
 */
export const BUYER_CODE_FROM_DAY = "2026-12-01";
export const BUYER_CODE_LENGTH = 5;

/** True when the order day (YYYY-MM-DD, WIB) is on or after 1 December 2026. An empty or malformed day is false. */
export function usesBuyerCode(day: string | null | undefined): boolean {
  const value = String(day ?? "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  return value >= BUYER_CODE_FROM_DAY;
}

/** First 5 characters (code points) of the buyer name as stored. "" for a null, empty or blank name. */
export function buyerCodeFromName(name: string | null | undefined): string {
  const value = String(name ?? "");
  if (!value.trim()) return "";
  return Array.from(value).slice(0, BUYER_CODE_LENGTH).join("");
}
