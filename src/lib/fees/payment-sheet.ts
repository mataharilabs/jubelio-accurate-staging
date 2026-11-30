import * as XLSX from "xlsx";

/** Import columns use the Pembayaran template names so an export can be read back. */
export const PAYMENT_EXPORT_HEADERS = [
  "no_pesanan",
  "Channel",
  "Toko",
  "Revenue bersih",
  "nominal",
  "Selisih",
  "tanggal_bayar",
  "metode",
  "catatan",
  "Oleh",
] as const;

export type PaymentExportRow = {
  noPesanan: string;
  channel: string;
  storeName: string;
  net: number;
  amountRp: number;
  diff: number;
  paidAt: string;
  method: string;
  note: string;
  createdBy: string;
};

export function paymentsWorkbook(rows: readonly PaymentExportRow[]): XLSX.WorkBook {
  const body = rows.map((row) => [
    row.noPesanan,
    row.channel,
    row.storeName,
    row.net,
    row.amountRp,
    row.diff,
    row.paidAt,
    row.method,
    row.note,
    row.createdBy,
  ]);
  const sheet = XLSX.utils.aoa_to_sheet([[...PAYMENT_EXPORT_HEADERS], ...body]);
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, "Pembayaran");
  return book;
}

export function paymentsExportBuffer(rows: readonly PaymentExportRow[]): Buffer {
  return XLSX.write(paymentsWorkbook(rows), { type: "buffer", bookType: "xlsx" }) as Buffer;
}
