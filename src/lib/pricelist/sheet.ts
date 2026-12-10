import * as XLSX from "xlsx";
import {
  channelPrice,
  PRICE_LIST_CHANNELS,
  type PriceListProduct,
  type PriceListSettings,
} from "@/lib/pricelist/pricing";

export type SrpImportItem = { sku: string; srp: number };
export type SrpImportResult = {
  items: SrpImportItem[];
  /** SKUs in the file that are not in the product master. Not saved. */
  unknownSkus: string[];
  /** Rows with an SRP that is not a number ≥ 0, with the row number in the sheet. */
  invalid: { row: number; sku: string; value: string }[];
  /** Rows with a SKU and an empty SRP. Left as they are: an empty cell never clears a saved SRP. */
  emptySrp: number;
};

/** "1.250.000", "Rp 1.250.000,50", "1250000" or a number. Null when it is not a price. */
export function parseSrpCell(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) && value >= 0 ? value : null;
  let text = String(value ?? "").trim().replace(/^rp\.?\s*/i, "").replace(/\s+/g, "");
  if (!text) return null;
  if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(text)) text = text.replace(/\./g, "").replace(",", ".");
  else if (/^\d+,\d+$/.test(text)) text = text.replace(",", ".");
  const parsed = Number(text);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function pick(row: Record<string, unknown>, names: string[]): unknown {
  const lower = new Map(Object.keys(row).map((key) => [key.trim().toLowerCase(), key]));
  for (const name of names) {
    const key = lower.get(name);
    if (key !== undefined) return row[key];
  }
  return undefined;
}

export function parseSrpSheet(rows: Record<string, unknown>[], knownSkus: ReadonlySet<string>): SrpImportResult {
  const result: SrpImportResult = { items: [], unknownSkus: [], invalid: [], emptySrp: 0 };
  const seen = new Set<string>();
  rows.forEach((row, index) => {
    const sku = String(pick(row, ["sku"]) ?? "").trim();
    if (!sku) return;
    const raw = pick(row, ["srp", "harga marketplace", "harga srp"]);
    const rowNumber = index + 2;
    if (raw == null || String(raw).trim() === "") {
      result.emptySrp += 1;
      return;
    }
    const srp = parseSrpCell(raw);
    if (srp == null) {
      result.invalid.push({ row: rowNumber, sku, value: String(raw).slice(0, 40) });
      return;
    }
    if (!knownSkus.has(sku)) {
      result.unknownSkus.push(sku);
      return;
    }
    // The last row of a SKU wins, as in any spreadsheet re-import.
    if (seen.has(sku)) result.items = result.items.filter((item) => item.sku !== sku);
    seen.add(sku);
    result.items.push({ sku, srp: Math.round(srp * 100) / 100 });
  });
  return result;
}

/** One row per product: SKU, name, brand, category, SRP (the column the import reads), and each channel price. */
export function priceListSheetRows(products: readonly PriceListProduct[], settings: PriceListSettings): Record<string, string | number>[] {
  return products.map((product) => {
    const row: Record<string, string | number> = {
      SKU: product.sku,
      Nama: product.name,
      Brand: product.brandName ?? "",
      Kategori: product.categoryName ?? "",
      SRP: product.srp ?? "",
    };
    for (const channel of PRICE_LIST_CHANNELS) {
      row[channel.label] = product.srp != null && product.srp > 0 ? channelPrice(product.srp, channel.id, settings) : "";
    }
    return row;
  });
}

export function priceListWorkbookBuffer(products: readonly PriceListProduct[], settings: PriceListSettings): Buffer {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(priceListSheetRows(products, settings)), "Price List");
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
    ["Keterangan"],
    ["Kolom SRP adalah harga marketplace. Untuk impor: isi kolom SKU dan SRP, kolom lain diabaikan."],
    ["Sel SRP yang kosong tidak menghapus SRP yang sudah tersimpan."],
    ["Harga channel lain = SRP × (1 − diskon channel), dibulatkan sesuai pengaturan. Kolom harga hanya informasi dan tidak ikut diimpor."],
    ["Tidak ada HPP atau margin di berkas ini."],
  ]), "Keterangan");
  return XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer;
}
