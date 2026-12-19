import * as XLSX from "xlsx";
import type { CategoryFeeRow } from "@/lib/calculator/category-fees";
import { simulatePriceList, STATUS_LABEL, type PriceListEntry, type SalesChannel } from "@/lib/price-lists/model";

function wib(iso: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("id-ID", { timeZone: "Asia/Jakarta", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(date) + " WIB";
}

function round2(value: number | null | undefined): number | "" {
  return value == null || !Number.isFinite(value) ? "" : Math.round(value * 100) / 100;
}

/**
 * Excel of the chosen entries: sheet "Daftar" (one row per entry) and sheet "Per channel"
 * (one row per entry and channel ticked Dijual, with nilai jual and the profit estimate).
 */
export function priceListWorkbook(
  entries: readonly PriceListEntry[],
  channels: readonly SalesChannel[],
  feesByCategory: ReadonlyMap<string, readonly CategoryFeeRow[]>,
): Buffer {
  const list = entries.map((entry) => ({
    Nama: entry.name,
    Keterangan: entry.note,
    ...(entry.type === "price_list" ? {
      Komponen: entry.componentType === "bundle" ? "Bundle" : "Single",
      SKU: entry.sku,
      "Isi komponen": entry.components.map((part) => part.sku + " × " + part.qty).join(", "),
    } : {}),
    Kategori: entry.categoryName ?? "",
    HPP: round2(entry.hpp),
    "HPP include PPN": entry.hppIncludesPpn ? "Ya" : "Tidak",
    SRP: round2(entry.srp),
    "Target margin (%)": round2(entry.targetMarginPct),
    Status: entry.active ? "Aktif" : "Dihapus",
    "Tanggal update": wib(entry.updatedAt),
    "Diupdate oleh": entry.updatedBy,
  }));
  const perChannel: Record<string, unknown>[] = [];
  for (const entry of entries) {
    const fees = entry.categoryId ? feesByCategory.get(entry.categoryId) ?? [] : null;
    for (const result of simulatePriceList(entry, channels, fees)) {
      const sim = result.simulation;
      perChannel.push({
        Nama: entry.name,
        ...(entry.type === "price_list" ? { SKU: entry.sku } : {}),
        Channel: result.channel.name,
        "Disc dari SRP (%)": round2(result.row.discountPct),
        "Nilai jual": result.price,
        MoQ: result.row.moq,
        "Qty dihitung": result.quantity,
        "ACOS": (result.row.acos ?? entry.acos).mode === "nominal" ? round2((result.row.acos ?? entry.acos).value) + " Rp/unit" : round2((result.row.acos ?? entry.acos).value) + "%",
        "Voucher co-funded": (result.row.useVoucher ?? entry.ignoreVoucher !== true) ? "Ya" : "Tidak",
        "Gross Revenue Seller": sim ? round2(sim.grossRevenueSeller) : "",
        "Laba / unit": sim ? round2(sim.profitPerUnit) : "",
        "Margin (%)": sim ? round2(sim.marginPct) : "",
        "Laba total": sim ? round2(sim.totalProfit) : "",
        "Target margin (%)": round2(entry.targetMarginPct),
        Catatan: result.status === "ok" ? (result.belowTarget ? "Di bawah target margin" : "") : STATUS_LABEL[result.status],
        "Exclude PPN": entry.excludePpn ? "Ya" : "Tidak",
      });
    }
  }
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(list.length ? list : [{ Nama: "" }]), "Daftar");
  XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(perChannel.length ? perChannel : [{ Nama: "" }]), "Per channel");
  return XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer;
}
