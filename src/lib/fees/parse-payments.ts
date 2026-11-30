import { parseAmount } from "@/lib/fees/money";
import { columnIndexAny, headerIndex, sheetMatrix } from "@/lib/fees/sheets";
import type { PaymentDraft } from "@/lib/fees/types";
import type * as XLSX from "xlsx";

const ORDER_NO = ["no_pesanan", "no pesanan", "no. pesanan", "nomor pesanan", "nomor order"];
const AMOUNT = ["nominal", "jumlah", "amount"];
const PAID_AT = ["tanggal_bayar", "tanggal bayar", "tanggal pembayaran", "tgl bayar", "tanggal", "paid at"];
const METHOD = ["metode", "metode pembayaran", "metode bayar", "method", "cara bayar"];
const NOTE = ["catatan", "keterangan", "note", "notes"];

function isoDate(value: unknown): string {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString().slice(0, 10);
  if (typeof value === "number" && value > 20000 && value < 80000) {
    const utc = new Date(Date.UTC(1899, 11, 30 + Math.floor(value)));
    return utc.toISOString().slice(0, 10);
  }
  const text = String(value ?? "").trim();
  const match = text.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (match) return `${match[1]}-${match[2]}-${match[3]}`;
  const slash = text.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  if (slash) return `${slash[3]}-${slash[2].padStart(2, "0")}-${slash[1].padStart(2, "0")}`;
  return "";
}

function at(row: unknown[], index: number | undefined): unknown {
  if (index == null) return "";
  return row[index] ?? "";
}

/** Sheet "Pembayaran": no_pesanan, tanggal_bayar, nominal, metode, catatan. Header aliases are accepted. */
export function parsePayments(book: XLSX.WorkBook): PaymentDraft[] {
  if (!book.SheetNames.includes("Pembayaran")) return [];
  const matrix = sheetMatrix(book, "Pembayaran");
  let header: { index: number; columns: Map<string, number> } | null = null;
  for (let index = 0; index < Math.min(matrix.length, 30); index += 1) {
    const columns = headerIndex(matrix[index] ?? []);
    if (columnIndexAny(columns, ORDER_NO) != null && columnIndexAny(columns, AMOUNT) != null) {
      header = { index, columns };
      break;
    }
  }
  if (!header) throw new Error("Sheet Pembayaran butuh kolom no_pesanan dan nominal.");
  const columns = header.columns;
  const orderCol = columnIndexAny(columns, ORDER_NO);
  const amountCol = columnIndexAny(columns, AMOUNT);
  const dateCol = columnIndexAny(columns, PAID_AT);
  const methodCol = columnIndexAny(columns, METHOD);
  const noteCol = columnIndexAny(columns, NOTE);
  const rows: PaymentDraft[] = [];
  for (let index = header.index + 1; index < matrix.length; index += 1) {
    const values = matrix[index] ?? [];
    const no = String(at(values, orderCol) ?? "").trim();
    if (!no) continue;
    const amount = parseAmount(at(values, amountCol));
    if (!Number.isFinite(amount)) continue;
    const paidAt = isoDate(at(values, dateCol)) || new Date().toISOString().slice(0, 10);
    rows.push({
      noPesanan: no,
      paidAt,
      amountRp: amount,
      method: String(at(values, methodCol) ?? "").trim(),
      note: String(at(values, noteCol) ?? "").trim(),
    });
  }
  return rows;
}
