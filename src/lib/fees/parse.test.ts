import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { allocateOrderFees, splitAmount } from "@/lib/fees/allocate";
import { chunkFeeRows, keepMatched } from "@/lib/fees/chunk";
import { extendedHpp } from "@/lib/fees/money";
import { parseFeeWorkbook, summarizeFees } from "@/lib/fees/parse";
import { parseShopee } from "@/lib/fees/parse-shopee";
import { PAYMENT_EXPORT_HEADERS, paymentsExportBuffer, paymentsWorkbook, type PaymentExportRow } from "@/lib/fees/payment-sheet";
import { cell, findHeader, sheetMatrix } from "@/lib/fees/sheets";
import { SETTLEMENT_MARKER, type FeeDraft } from "@/lib/fees/types";

function book(name: string): XLSX.WorkBook {
  const file = path.join(process.cwd(), "src/lib/fees/fixtures", name);
  return XLSX.read(readFileSync(file), { type: "buffer" });
}

function sum(rows: FeeDraft[], group?: FeeDraft["feeGroup"]): number {
  return rows.filter((row) => !group || row.feeGroup === group).reduce((total, row) => total + row.amountRp, 0);
}

describe("marketplace fee parsers", () => {
  it("parses Shopee SKU rows without doubling order rows or charging pass-through shipping", () => {
    const workbook = book("shopee-penghasilan.xlsx");
    const matrix = sheetMatrix(workbook, "Penghasilan");
    const header = findHeader(matrix, ["Username (Pembeli)"]);
    expect(header).toBeTruthy();
    for (let index = (header?.index ?? 0) + 1; index < matrix.length; index += 1) {
      expect(String(cell(matrix[index] ?? [], header!.columns, "Username (Pembeli)") ?? "")).toBe("");
    }
    const parsed = parseFeeWorkbook(workbook);
    expect(parsed.marketplace).toBe("shopee");
    expect(parsed.orders).toHaveLength(17);
    const admin = parsed.rows.filter((row) => row.feeName === "Biaya Administrasi");
    expect(admin).toHaveLength(19);
    expect(sum(parsed.rows, "Komisi")).toBe(87676);
    expect(sum(parsed.rows, "Biaya proses pesanan")).toBe(21250);
    expect(sum(parsed.rows, "Biaya layanan/program")).toBe(44147);
    expect(sum(parsed.rows, "Pajak")).toBe(2489);
    expect(parsed.rows.filter((row) => row.feeGroup === "Pajak").every((row) => !row.reducesProfit)).toBe(true);
    expect(sum(parsed.rows, "Ongkir ditanggung penjual")).toBe(0);
    const first = admin.find((row) => row.noPesanan === "2611015H350RJH");
    expect(first).toMatchObject({ amountRp: 3591, pct: 9, base: "Harga Produk", sku: null, productName: expect.stringContaining("MAXAM") });
    const split = parsed.rows.filter((row) => row.noPesanan === "26092516A3B4MU" && row.feeName === "Biaya Administrasi");
    expect(split.map((row) => row.amountRp).sort((a, b) => a - b)).toEqual([1161, 1161]);
    expect(parsed.rows.some((row) => row.feeName === "Voucher disponsor oleh Penjual")).toBe(false);
  });

  it("reads a PPN-suffixed Biaya Administrasi header and the newer Shopee fee columns", () => {
    const columns = [
      "lihat berdasarkan",
      "No.  Pesanan",
      "Nama Produk",
      "Harga Produk",
      "Dasar Pengenaan Pajak",
      "Dasar Pengenaan Pajak (Tidak Termasuk PPN)",
      "Biaya  Administrasi (termasuk PPN 11%)",
      "biaya pembayaran",
      "BIAYA TRANSAKSI",
      "Biaya Gratis Ongkir XTRA",
      "Biaya Gratis Ongkir XTRA (Kategori D)",
      "Biaya Gratis Ongkir XTRA (Kategori E)",
      "Biaya Gratis Ongkir XTRA (Kategori G)",
      "Biaya Gratis Ongkir XTRA (Kategori H)",
      "Biaya Gratis Ongkir XTRA (Kategori Baru)",
      "Biaya Gratis Ongkir XTRA Kategori Z",
      "PPh 22",
      "Gratis Ongkir dari Shopee",
      "Biaya Gratis Ongkir",
    ];
    const line = (values: Record<string, unknown>) => columns.map((name) => values[name] ?? "");
    const fees = {
      "Harga Produk": 20000,
      "Dasar Pengenaan Pajak": 1000,
      "Dasar Pengenaan Pajak (Tidak Termasuk PPN)": 99999,
      "Biaya  Administrasi (termasuk PPN 11%)": -1000,
      "biaya pembayaran": -200,
      "BIAYA TRANSAKSI": -50,
      "Biaya Gratis Ongkir XTRA": -9,
      "Biaya Gratis Ongkir XTRA (Kategori D)": -30,
      "Biaya Gratis Ongkir XTRA (Kategori E)": -40,
      "Biaya Gratis Ongkir XTRA (Kategori G)": -5,
      "Biaya Gratis Ongkir XTRA (Kategori H)": -6,
      "Biaya Gratis Ongkir XTRA (Kategori Baru)": -7,
      "Biaya Gratis Ongkir XTRA Kategori Z": -3,
      "PPh 22": -10,
      "Gratis Ongkir dari Shopee": -15,
      "Biaya Gratis Ongkir": -999,
    };
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
      ["Laporan Penghasilan"],
      columns,
      line({ "lihat berdasarkan": "Order", "No.  Pesanan": "TEST-ORDER-1", "Nama Produk": "-", ...fees }),
      line({ "lihat berdasarkan": "Sku", "No.  Pesanan": "TEST-ORDER-1", "Nama Produk": "Produk contoh", ...fees }),
      line({ "lihat berdasarkan": "Order", "No.  Pesanan": "TEST-ORDER-2", "Biaya  Administrasi (termasuk PPN 11%)": -4, "Harga Produk": 100 }),
    ]), "Penghasilan");
    const parsed = parseFeeWorkbook(workbook);
    expect(parsed.marketplace).toBe("shopee");
    expect(parsed.orders.map((order) => order.noPesanan).sort()).toEqual(["TEST-ORDER-1", "TEST-ORDER-2"]);
    expect(sum(parsed.rows, "Komisi")).toBe(1004);
    expect(sum(parsed.rows, "Biaya pembayaran")).toBe(200);
    expect(sum(parsed.rows, "Biaya layanan/program")).toBe(150);
    expect(sum(parsed.rows, "Pajak")).toBe(10);
    expect(sum(parsed.rows, "Ongkir ditanggung penjual")).toBe(15);
    expect(summarizeFees(parsed.rows).total).toBe(1379);
    const admin = parsed.rows.find((row) => row.noPesanan === "TEST-ORDER-1" && row.feeName === "Biaya Administrasi");
    expect(admin).toMatchObject({ amountRp: 1000, pct: 5, base: "Harga Produk", feeGroup: "Komisi", reducesProfit: true, productName: "Produk contoh" });
    expect(parsed.rows.find((row) => row.feeName === "Biaya Pembayaran")).toMatchObject({ amountRp: 200, feeGroup: "Biaya pembayaran", reducesProfit: true });
    expect(parsed.rows.find((row) => row.feeName === "Biaya Transaksi")).toMatchObject({ amountRp: 50, feeGroup: "Biaya layanan/program", reducesProfit: true });
    expect(parsed.rows.find((row) => row.feeName === "PPh 22")).toMatchObject({ amountRp: 10, pct: 1, base: "Dasar Pengenaan Pajak", feeGroup: "Pajak", reducesProfit: false });
    for (const [name, amount] of [
      ["Biaya Gratis Ongkir XTRA", 9],
      ["Biaya Gratis Ongkir XTRA (Kategori D)", 30],
      ["Biaya Gratis Ongkir XTRA (Kategori E)", 40],
      ["Biaya Gratis Ongkir XTRA (Kategori G)", 5],
      ["Biaya Gratis Ongkir XTRA (Kategori H)", 6],
      ["Biaya Gratis Ongkir XTRA (Kategori Baru)", 7],
      ["Biaya Gratis Ongkir XTRA Kategori Z", 3],
    ] as const) {
      expect(parsed.rows.find((row) => row.feeName === name)).toMatchObject({ amountRp: amount, feeGroup: "Biaya layanan/program", reducesProfit: true });
    }
    expect(parsed.rows.some((row) => row.feeName === "Biaya Gratis Ongkir")).toBe(false);
    expect(parsed.rows.filter((row) => row.noPesanan === "TEST-ORDER-1" && row.feeName === "Biaya Administrasi")).toHaveLength(1);
  });

  it("keeps the short Biaya Administrasi name when a parenthetical column is also present", () => {
    const sheet = XLSX.utils.aoa_to_sheet([
      ["Lihat berdasarkan", "No. Pesanan", "Biaya Administrasi", "Biaya Administrasi (termasuk PPN 11%)", "Biaya Pembayaran", "Biaya Transaksi", "Biaya Gratis Ongkir XTRA (Kategori D)"],
      ["sku", "ORD-SHORT", -8, -999, -2, -1, -4],
    ]);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, sheet, "Penghasilan");
    const parsed = parseFeeWorkbook(workbook);
    expect(parsed.rows.find((row) => row.feeName === "Biaya Administrasi")).toMatchObject({ amountRp: 8, feeGroup: "Komisi" });
    expect(sum(parsed.rows, "Komisi")).toBe(8);
    expect(sum(parsed.rows, "Biaya pembayaran")).toBe(2);
    expect(sum(parsed.rows, "Biaya layanan/program")).toBe(5);
  });

  it("sums the October 2026 column totals from one synthetic order", () => {
    const header = [
      "Lihat berdasarkan",
      "No. Pesanan",
      "Biaya Administrasi (termasuk PPN 11%)",
      "Biaya Layanan Promo XTRA",
      "Biaya Proses Pesanan",
      "Biaya Komisi AMS",
      "PPh 22",
      "Gratis Ongkir dari Shopee",
      "Biaya Pembayaran",
      "Biaya Transaksi",
      "Biaya Gratis Ongkir XTRA (Kategori D)",
      "Biaya Gratis Ongkir XTRA (Kategori E)",
      "Biaya Gratis Ongkir XTRA (Kategori G)",
      "Biaya Gratis Ongkir XTRA (Kategori H)",
    ];
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
      header,
      ["sku", "TEST-OCT", -23921588, -13715857, -2342735, -1296629, -1244873, -72500, -5486367, -508410, -2385273, -10650454, -91300, -409690],
    ]), "Penghasilan");
    const parsed = parseFeeWorkbook(workbook);
    expect(parsed.orders).toHaveLength(1);
    expect(sum(parsed.rows, "Komisi")).toBe(23921588);
    expect(sum(parsed.rows, "Biaya layanan/program")).toBe(27760984);
    expect(sum(parsed.rows, "Biaya proses pesanan")).toBe(2342735);
    expect(sum(parsed.rows, "Komisi afiliasi")).toBe(1296629);
    expect(sum(parsed.rows, "Pajak")).toBe(1244873);
    expect(parsed.rows.filter((row) => row.feeGroup === "Pajak").every((row) => !row.reducesProfit)).toBe(true);
    expect(sum(parsed.rows, "Ongkir ditanggung penjual")).toBe(72500);
    expect(sum(parsed.rows, "Biaya pembayaran")).toBe(5486367);
    expect(parsed.rows.find((row) => row.feeName === "Biaya Pembayaran")?.reducesProfit).toBe(true);
    expect(summarizeFees(parsed.rows).total).toBe(62125676);
  });

  it("names the missing Penghasilan columns and rejects a file that is not Laporan Penghasilan", () => {
    const missingAdmin = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(missingAdmin, XLSX.utils.aoa_to_sheet([
      ["Laporan Penghasilan"],
      ["lihat berdasarkan", "No.  Pesanan", "Nama Produk"],
    ]), "Penghasilan");
    expect(() => parseFeeWorkbook(missingAdmin)).toThrow("Sheet Penghasilan tidak punya kolom: Biaya Administrasi.");

    const missingTwo = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(missingTwo, XLSX.utils.aoa_to_sheet([
      ["Lihat berdasarkan"],
    ]), "Penghasilan");
    expect(() => parseFeeWorkbook(missingTwo)).toThrow("Sheet Penghasilan tidak punya kolom: No. Pesanan, Biaya Administrasi.");

    const other = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(other, XLSX.utils.aoa_to_sheet([["a"]]), "Sheet1");
    expect(() => parseShopee(other)).toThrow("File ini tidak terlihat seperti Shopee Laporan Penghasilan.");
  });

  it("parses Lazada fee lines as VAT-inclusive costs and skips item price", () => {
    const parsed = parseFeeWorkbook(book("lazada-transaction.xlsx"));
    expect(parsed.marketplace).toBe("lazada");
    expect(parsed.orders).toHaveLength(11);
    const order = parsed.rows.filter((row) => row.noPesanan === "2704840771640531");
    expect(order.find((row) => row.feeName === "Commission")).toMatchObject({ amountRp: 3850, sku: "MRI001001L-10", feeGroup: "Komisi", base: "Item Price Credit" });
    expect(order.find((row) => row.feeName === "Payment Fee")?.amountRp).toBe(910);
    expect(order.find((row) => row.feeName === "Free Shipping Max Fee")?.feeGroup).toBe("Biaya layanan/program");
    expect(order.find((row) => row.feeName === "SPA program Fee")?.amountRp).toBe(1942);
    expect(order.find((row) => row.feeName === "Order Processing Fee")).toMatchObject({ amountRp: 1250, feeGroup: "Biaya proses pesanan" });
    expect(order.find((row) => row.feeName === "Withholding tax - PIT")).toMatchObject({ amountRp: 250, reducesProfit: false, feeGroup: "Pajak" });
    expect(order.some((row) => row.feeName === "Item Price Credit")).toBe(false);
    expect(order.find((row) => row.feeName === "Commission")?.pct).toBeCloseTo(7.7, 1);
  });

  it("records TikTok GMV Max ad costs without treating them as a platform fee", () => {
    const sheet = XLSX.utils.aoa_to_sheet([
      ["ID Pesanan/Penyesuaian", "Jenis transaksi", "Ongkir", "Biaya komisi platform", "Biaya iklan GMV Max", "Voucher GMV Max", "PPh Pasal 22 dipungut"],
      ["T-1", "Pesanan", 0, -1000, -5000, -200, -50],
    ]);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, sheet, "Detail pesanan");
    const parsed = parseFeeWorkbook(workbook);
    expect(parsed.rows.find((row) => row.feeName === "Biaya iklan GMV Max")).toMatchObject({ amountRp: 5000, reducesProfit: false, feeGroup: "Lain-lain" });
    expect(parsed.rows.find((row) => row.feeName === "Voucher GMV Max")).toMatchObject({ amountRp: 200, reducesProfit: false });
    expect(parsed.rows.find((row) => row.feeName === "Biaya komisi platform")).toMatchObject({ amountRp: 1000, reducesProfit: true });
    expect(parsed.rows.find((row) => row.feeName === "PPh Pasal 22 dipungut")?.reducesProfit).toBe(false);
  });

  it("parses TikTok and Tokopedia order rows, using Ongkir once and keeping zero-fee settlements", () => {
    const parsed = parseFeeWorkbook(book("tiktok-settlement.xlsx"));
    expect(parsed.marketplace).toBe("tiktok");
    expect(parsed.orders.map((order) => order.noPesanan)).not.toContain("7706179217035413268");
    const zero = parsed.rows.filter((row) => row.noPesanan === "587351639263774648");
    expect(zero).toEqual([expect.objectContaining({ feeName: SETTLEMENT_MARKER, amountRp: 0, reducesProfit: false })]);
    const mismatch = parsed.rows.filter((row) => row.noPesanan === "587099108027041673");
    expect(mismatch.some((row) => row.feeName === "Biaya layanan logistik")).toBe(false);
    expect(mismatch.filter((row) => row.feeName === "Ongkir")).toEqual([expect.objectContaining({ amountRp: 12000, feeGroup: "Ongkir ditanggung penjual" })]);
    expect(sum(mismatch, "Komisi")).toBe(28900 + 37570);
    expect(mismatch.find((row) => row.feeGroup === "Pajak")).toMatchObject({ amountRp: 2604, reducesProfit: false });
    const affiliate = parsed.rows.find((row) => row.noPesanan === "587289235429361001" && row.feeGroup === "Komisi afiliasi");
    expect(affiliate).toMatchObject({ feeName: "Komisi Afiliasi", amountRp: 2398, sku: null, allocated: false });
    expect(parsed.rows.filter((row) => row.noPesanan === "587289235429361001" && row.feeName === "Ongkir")).toHaveLength(1);
    expect(parsed.rows.find((row) => row.feeName === "Komisi Iklan Toko afiliasi")?.feeGroup).toBe("Komisi afiliasi");
    expect(summarizeFees(parsed.rows).orders).toBe(parsed.orders.length);
  });

  it("parses Blibli per order item and keeps PPh out of profit", () => {
    const parsed = parseFeeWorkbook(book("blibli-ssr.xlsx"));
    expect(parsed.marketplace).toBe("blibli");
    expect(parsed.orders).toEqual([{ noPesanan: "12199979402-12276826190", orderId: "12199979402" }]);
    const rows = parsed.rows.filter((row) => row.noPesanan === "12199979402-12276826190");
    expect(rows.find((row) => row.feeName === "Regular Margin")).toMatchObject({ amountRp: 9264, feeGroup: "Komisi", sku: "40100083" });
    expect(rows.find((row) => row.feeName === "Add On Margin")).toMatchObject({ amountRp: 4053, feeGroup: "Biaya layanan/program" });
    expect(rows.find((row) => row.feeName.includes("PPh 22"))).toMatchObject({ amountRp: 522, feeGroup: "Pajak", reducesProfit: false, sku: "40100083" });
    expect(rows.some((row) => /promo seller/i.test(row.feeName))).toBe(false);
    expect(rows.some((row) => row.feeName === "Total Margin")).toBe(false);
  });

  it("parses the standard template and rejects an unknown group", () => {
    const sheet = XLSX.utils.aoa_to_sheet([
      ["no_pesanan", "sku", "grup_biaya", "nama_biaya", "nominal", "persen"],
      ["ABC1", "SKU-1", "Komisi", "Komisi toko", 1500, 9],
      ["ABC1", "", "Pajak", "PPh 22", 100, ""],
    ]);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, sheet, "Biaya");
    const parsed = parseFeeWorkbook(workbook);
    expect(parsed.marketplace).toBe("template");
    expect(parsed.rows[0]).toMatchObject({ sku: "SKU-1", amountRp: 1500, pct: 9, reducesProfit: true });
    expect(parsed.rows[1]).toMatchObject({ sku: null, reducesProfit: false, feeGroup: "Pajak" });
    const bad = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(bad, XLSX.utils.aoa_to_sheet([
      ["no_pesanan", "nominal", "grup_biaya"],
      ["ABC", 10, "Bukan biaya"],
    ]), "Biaya");
    expect(() => parseFeeWorkbook(bad)).toThrow(/Grup biaya/);
  });

  it("reads a Pembayaran sheet on its own and beside the fee template", () => {
    const only = XLSX.read(readFileSync(path.join(process.cwd(), "src/lib/fees/fixtures/pembayaran-only.xlsx")), { type: "buffer" });
    const parsed = parseFeeWorkbook(only);
    expect(parsed.rows).toEqual([]);
    expect(parsed.payments).toEqual([
      { noPesanan: "WEB-1001", paidAt: "2026-11-01", amountRp: 250000, method: "Transfer", note: "Pelunasan" },
      { noPesanan: "POS-9", paidAt: "2026-11-02", amountRp: 10000, method: "", note: "" },
    ]);
    const both = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(both, XLSX.utils.aoa_to_sheet([
      ["no_pesanan", "sku", "grup_biaya", "nama_biaya", "nominal", "persen"],
      ["WEB-1001", "", "Komisi", "Komisi", 500, ""],
    ]), "Biaya");
    XLSX.utils.book_append_sheet(both, XLSX.utils.aoa_to_sheet([
      ["no_pesanan", "tanggal_bayar", "nominal", "metode", "catatan"],
      ["WEB-1001", "2026-11-03", 9000, "Tunai", ""],
    ]), "Pembayaran");
    const mixed = parseFeeWorkbook(both);
    expect(mixed.rows).toHaveLength(1);
    expect(mixed.payments?.[0]).toMatchObject({ noPesanan: "WEB-1001", amountRp: 9000, paidAt: "2026-11-03" });
    expect(mixed.orders.map((order) => order.noPesanan)).toContain("WEB-1001");
  });

  it("writes pembayaran export headers when empty and accepts header aliases", () => {
    const empty = XLSX.read(paymentsExportBuffer([]), { type: "buffer" });
    expect(sheetMatrix(empty, "Pembayaran")[0]).toEqual([...PAYMENT_EXPORT_HEADERS]);
    expect(parseFeeWorkbook(empty).payments).toEqual([]);

    const recorded: PaymentExportRow = {
      noPesanan: "WEB-1001",
      channel: "Website",
      storeName: "Toko",
      net: 250000,
      amountRp: 250000,
      diff: 0,
      paidAt: "2026-11-01",
      method: "Transfer",
      note: "Pelunasan",
      createdBy: "kasir",
    };
    const exported = parseFeeWorkbook(paymentsWorkbook([recorded]));
    expect(exported.payments).toEqual([
      { noPesanan: "WEB-1001", paidAt: "2026-11-01", amountRp: 250000, method: "Transfer", note: "Pelunasan" },
    ]);

    const legacy = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(legacy, XLSX.utils.aoa_to_sheet([
      ["No pesanan", "Channel", "Toko", "Revenue bersih", "Nominal", "Selisih", "Tanggal", "Metode", "Catatan", "Oleh"],
      ["WEB-7", "Website", "Toko", 1500, 1500, 0, "02/11/2026", "Transfer", "Catatan lama", "kasir"],
    ]), "Pembayaran");
    expect(parseFeeWorkbook(legacy).payments?.[0]).toMatchObject({
      noPesanan: "WEB-7", paidAt: "2026-11-02", amountRp: 1500, method: "Transfer", note: "Catatan lama",
    });

    const alias = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(alias, XLSX.utils.aoa_to_sheet([
      ["Nomor Pesanan", "Tanggal Bayar", "Jumlah", "Metode Pembayaran", "Keterangan"],
      ["WEB-8", "2026-11-04", 800, "Tunai", "Alias"],
    ]), "Pembayaran");
    expect(parseFeeWorkbook(alias).payments?.[0]).toEqual({
      noPesanan: "WEB-8", paidAt: "2026-11-04", amountRp: 800, method: "Tunai", note: "Alias",
    });
  });
});

describe("fee allocation", () => {
  it("spreads an order fee by sales share and keeps the total", () => {
    const rows = allocateOrderFees([
      { noPesanan: "1", sku: null, feeGroup: "Komisi", feeName: "Komisi", amountRp: 100, pct: null, base: null, reducesProfit: true, allocated: false, marketplace: "tiktok" },
      { noPesanan: "1", sku: null, feeGroup: "Lain-lain", feeName: SETTLEMENT_MARKER, amountRp: 0, pct: null, base: null, reducesProfit: false, allocated: false, marketplace: "tiktok" },
    ], [
      { noPesanan: "1", sku: "B", productName: "B", revenue: 25, qty: 1 },
      { noPesanan: "1", sku: "A", productName: "A", revenue: 75, qty: 1 },
    ]);
    const costs = rows.filter((row) => row.feeName === "Komisi");
    expect(costs.map((row) => [row.sku, row.amountRp, row.allocated])).toEqual([["A", 75, true], ["B", 25, true]]);
    expect(rows.find((row) => row.feeName === SETTLEMENT_MARKER)?.sku).toBeNull();
    expect(splitAmount(100, [1, 1, 1])).toEqual([33.33, 33.33, 33.34]);
  });

  it("keeps an order inside one save chunk and drops orders that were not found", () => {
    const row = (noPesanan: string): FeeDraft => ({
      noPesanan, sku: null, feeGroup: "Komisi", feeName: "Komisi", amountRp: 10, pct: null, base: null, reducesProfit: true, allocated: false, marketplace: "shopee",
    });
    const chunks = chunkFeeRows([row("A"), row("A"), row("B")], 1);
    expect(chunks).toHaveLength(2);
    expect(chunks[0]).toHaveLength(2);
    expect(keepMatched([row("A"), row("B")], [{ input: "B", resolved: "B-1" }]).map((item) => item.noPesanan)).toEqual(["B-1"]);
  });

  it("values missing HPP as zero and DPP times 1.11 otherwise", () => {
    expect(extendedHpp(null, 4)).toBe(0);
    expect(extendedHpp(1000, 2)).toBe(Math.round(1000 * 1.11) * 2);
  });
});
