import * as XLSX from "xlsx";
import { calculatorInputFromUnknown, simulateCalculator, type CalculatorInput, type ChannelSimulation } from "@/lib/domain/profit-calculator";

export type ScenarioExportSource = {
  name: string;
  sku?: string | null;
  payload: unknown;
};

function modeLabel(mode: string, value: number): string {
  return mode === "nominal" ? `Rp ${value}` : `${value}%`;
}

function blank(value: number | null): number | "" {
  return value == null ? "" : value;
}

function deduct(value: number): number {
  return value ? -value : 0;
}

function line(name: string, sku: string | null, input: CalculatorInput, row: ChannelSimulation | null, channel: CalculatorInput["channels"][number] | undefined): Record<string, string | number> {
  return {
    "Nama skenario": name,
    SKU: sku || "Produk baru",
    "HPP inkl. PPN": input.hpp,
    "Harga jual": row ? row.sellingPrice : input.sellingPrice,
    "Diskon jual": modeLabel(input.discount.mode, input.discount.value),
    Marketing: modeLabel(input.marketing.mode, input.marketing.value),
    "Komisi afiliasi %": input.affiliatePct,
    "Biaya packing": input.packingPerOrder,
    "Jumlah unit": input.quantity,
    "Target margin %": input.targetMarginPct,
    "Abaikan voucher co-funded": input.ignoreVoucher === true ? "Ya" : "Tidak",
    "Exclude PPN": input.excludePpn === true ? "Ya" : "Tidak",
    "Voucher co-funded": modeLabel(input.voucher.discount.mode, input.voucher.discount.value),
    "Maks. diskon": blank(input.voucher.maxDiscount),
    "Min. belanja setelah diskon": blank(input.voucher.minSpend),
    "Ditanggung platform %": input.voucher.platformPct,
    "Ditanggung penjual %": input.voucher.sellerPct,
    Channel: row?.channel ?? "",
    "Admin %": channel?.adminPct ?? "",
    "Pembayaran %": channel?.paymentPct ?? "",
    "Layanan %": channel?.servicePct ?? "",
    "Tetap per pesanan": channel?.fixedPerOrder ?? "",
    Voucher: row == null ? "" : row.voucherIgnored ? "Voucher diabaikan" : row.voucherApplies ? "Voucher berlaku" : "Voucher tidak berlaku",
    "Yang dibayar pembeli": row?.buyerPays ?? "",
    "Nilai penjualan sebelum voucher": row?.purchaseValue ?? "",
    "Nilai penjualan": row?.nilaiPenjualan ?? "",
    Revenue: row?.nilaiPenjualan ?? "",
    "Revenue dasar margin": row?.revenueBasis ?? "",
    "Revenue per unit": row?.revenuePerUnit ?? "",
    "PPN dikeluarkan": row ? deduct(row.ppnDeduction) : "",
    "HPP total": row ? deduct(row.hppTotal) : "",
    "Diskon voucher": row ? deduct(row.voucherDiscount) : "",
    "Bagian voucher penjual": row ? deduct(row.sellerVoucher) : "",
    "Subsidi platform": row?.platformVoucher ?? "",
    "Biaya admin": row ? deduct(row.adminFee) : "",
    "Biaya pembayaran": row ? deduct(row.paymentFee) : "",
    "Biaya layanan": row ? deduct(row.serviceFee) : "",
    "Biaya tetap": row ? deduct(row.fixedFee) : "",
    "Biaya platform": row ? deduct(row.platformFee) : "",
    "Biaya packing pesanan": row ? deduct(row.packingFee) : "",
    "Biaya marketing": row ? deduct(row.marketing) : "",
    "Komisi afiliasi": row ? deduct(row.affiliateFee) : "",
    Profit: row?.totalProfit ?? "",
    "Laba per unit": row?.profitPerUnit ?? "",
    "% profit dari revenue": row?.marginPct ?? "",
  };
}

export function scenarioSheetRows(sources: ScenarioExportSource[]): Record<string, string | number>[] {
  return sources.flatMap((source) => {
    const input = calculatorInputFromUnknown(source.payload);
    if (!input) return [];
    const name = source.name.trim() || "Tanpa nama";
    const sku = source.sku?.trim() ? source.sku.trim() : null;
    const channels = simulateCalculator(input);
    const fees = input.channels.filter((channel) => channel.channel.trim());
    if (!channels.length) return [line(name, sku, input, null, undefined)];
    return channels.map((channel, index) => line(name, sku, input, channel, fees[index]));
  });
}

export function scenarioWorkbook(sources: ScenarioExportSource[]): XLSX.WorkBook {
  const rows = scenarioSheetRows(sources);
  if (!rows.length) {
    throw new Error("Tidak ada skenario yang bisa diekspor. Data skenario tidak valid.");
  }
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(rows), "Skenario");
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
    ["Keterangan"],
    ["Nilai pembelian = (harga jual − diskon jual) × jumlah unit."],
    ["Voucher berlaku hanya bila nilai pembelian ≥ min. belanja setelah diskon. Kosong atau 0 berarti tanpa minimum."],
    ["Yang dibayar pembeli = nilai penjualan = nilai pembelian − diskon voucher. Voucher yang tidak berlaku mengurangi 0."],
    ["Diskon voucher dihitung sekali per pesanan dari nilai pembelian, lalu dipotong maks. diskon."],
    ["Profit penjual = nilai pembelian − HPP × unit − bagian voucher ditanggung penjual − biaya platform − biaya packing − marketing − komisi afiliasi."],
    ["Kolom Diskon voucher adalah diskon penuh untuk pembeli dan hanya informasi. Profit memakai kolom Bagian voucher penjual, bukan diskon voucher penuh."],
    ["Subsidi platform tidak mengurangi profit penjual."],
    ["Biaya admin, pembayaran, layanan, marketing persen, dan komisi afiliasi dihitung dari nilai penjualan."],
    ["Biaya packing dan biaya tetap platform masing-masing sekali per pesanan."],
    ["Revenue = nilai penjualan yang dibayar pembeli setelah diskon voucher penuh, termasuk PPN. Persen biaya platform, marketing, dan afiliasi dihitung dari Revenue. Subsidi voucher platform tidak mengurangi profit."],
    ["Revenue dasar margin = Revenue bila Exclude PPN tidak aktif (kedua kolom sama), dan Revenue dibagi 1,11 bila Exclude PPN aktif. % profit dari revenue memakai Revenue dasar margin sebagai penyebut."],
    ["Waterfall profit = Nilai penjualan sebelum voucher + Bagian voucher penjual + PPN dikeluarkan + HPP total + Biaya admin + Biaya pembayaran + Biaya layanan + Biaya tetap + Biaya packing pesanan + Biaya marketing + Komisi afiliasi. Hasilnya sama dengan Profit. Jangan jumlahkan lagi Revenue, Diskon voucher penuh, atau Biaya platform."],
    ["% profit dari revenue hanya berlaku untuk profit penjual, bukan untuk laba per unit."],
    ["Revenue per unit = nilai penjualan / jumlah unit."],
    ["Abaikan voucher co-funded: voucher dianggap tidak ada, jadi diskon voucher, bagian penjual, dan subsidi platform 0."],
    ["Exclude PPN (aturan sama dengan Dashboard): Revenue dasar margin = Revenue dibagi 1,11 dan HPP tanpa PPN. Kolom PPN dikeluarkan = PPN dari (nilai penjualan sebelum voucher − bagian voucher penjual), HPP total sudah tanpa PPN, dan biaya platform, packing, marketing, afiliasi tidak dibagi 1,11. Kolom PPN dikeluarkan ikut dijumlahkan di waterfall profit. Kolom Revenue tetap nilai yang dibayar pembeli."],
    ["Kolom pengurang bernilai negatif."],
  ]), "Keterangan");
  return book;
}

export function scenarioWorkbookBuffer(sources: ScenarioExportSource[]): Buffer {
  return XLSX.write(scenarioWorkbook(sources), { type: "buffer", bookType: "xlsx" }) as Buffer;
}
