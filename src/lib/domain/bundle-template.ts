import * as XLSX from "xlsx";

export const BUNDLE_TEMPLATE_HEADERS = ["sku_bundle", "sku_komponen", "qty", "bobot_persen"] as const;

export const BUNDLE_SHEET_NAME = "Bobot Bundle";

const EXAMPLE = [
  ["CONTOH-PAKET", "CONTOH-A", 1, 50],
  ["CONTOH-PAKET", "CONTOH-B", 1, 50],
];

const HELP: (string | number)[][] = [
  ["Kolom", "Keterangan"],
  ["sku_bundle", "SKU paket (induk). Satu paket boleh beberapa baris, satu baris per komponen."],
  ["sku_komponen", "SKU komponen. SKU yang sama tidak boleh dobel dalam satu paket."],
  ["qty", "Jumlah komponen di dalam paket. Wajib diisi dan harus lebih dari 0."],
  ["bobot_persen", "Persen pembagian revenue dan diskon. Total per paket harus tepat 100%. Boleh dikosongkan untuk SEMUA baris satu paket; bobot lalu dibagi sesuai qty. Jangan mengosongkan sebagian saja."],
  [],
  ["Aturan impor"],
  ["Impor menimpa seluruh komponen paket yang disebut di berkas. Paket yang tidak disebut tidak diubah."],
  ["Hapus dua baris contoh sebelum impor, atau ganti SKU-nya."],
  ["Pesanan yang sudah masuk tidak berubah. Revenue dan diskon lama tetap sampai pesanan ditarik ulang dari Jubelio."],
  ["Pesanan yang sudah sync ke Accurate menjadi Perlu sync dan tidak terkirim otomatis."],
  ["HPP tidak memakai bobot. HPP tetap biaya produk × qty."],
];

export function bundleTemplateWorkbook(): Buffer {
  return workbook(EXAMPLE, true);
}

export function bundleDataWorkbook(bundles: readonly { bundleSku: string; components: readonly { sku: string; qty: number; weightPct: number }[] }[]): Buffer {
  const rows = bundles.flatMap((bundle) => bundle.components.map((row) => [bundle.bundleSku, row.sku, row.qty, row.weightPct]));
  return workbook(rows, false);
}

function workbook(rows: (string | number)[][], example: boolean): Buffer {
  const book = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([[...BUNDLE_TEMPLATE_HEADERS], ...rows]);
  sheet["!cols"] = BUNDLE_TEMPLATE_HEADERS.map((header) => ({ wch: Math.max(header.length + 4, 18) }));
  XLSX.utils.book_append_sheet(book, sheet, BUNDLE_SHEET_NAME);
  const helpRows = example ? HELP : HELP.filter((row) => row[0] !== "Hapus dua baris contoh sebelum impor, atau ganti SKU-nya.");
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(helpRows), "Petunjuk");
  return XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer;
}
