import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { scenarioSheetRows, scenarioWorkbook } from "@/lib/calculator/scenario-sheet";
import { defaultCalculatorInput } from "@/lib/domain/profit-calculator";

describe("scenarioWorkbook", () => {
  it("recalculates buyer pay, deductions, and packing with the shared formula", () => {
    const payload = {
      ...defaultCalculatorInput(),
      sellingPrice: 100_000,
      hpp: 40_000,
      quantity: 2,
      packingPerOrder: 5_000,
      discount: { mode: "percent", value: 10 },
      channels: [{ channel: "Shopee", adminPct: 5, paymentPct: 0, servicePct: 0, fixedPerOrder: 1_000 }],
      voucher: {
        discount: { mode: "percent", value: 10 },
        maxDiscount: null,
        minSpend: 150_000,
        platformPct: 50,
        sellerPct: 50,
      },
    };
    const blocked = scenarioWorkbook([{ name: "Di bawah minimum", sku: "SKU-1", payload: { ...payload, quantity: 1 } }]);
    const open = scenarioWorkbook([{ name: "Voucher aktif", sku: null, payload }]);
    const below = XLSX.utils.sheet_to_json<Record<string, unknown>>(blocked.Sheets.Skenario)[0];
    const row = XLSX.utils.sheet_to_json<Record<string, unknown>>(open.Sheets.Skenario)[0];

    expect(below.Voucher).toBe("Voucher tidak berlaku");
    expect(below["Yang dibayar pembeli"]).toBe(90_000);
    expect(below["Diskon voucher"]).toBe(0);
    expect(below["Biaya packing pesanan"]).toBe(-5_000);

    expect(row.SKU).toBe("Produk baru");
    expect(row["Biaya packing"]).toBe(5_000);
    expect(row["Jumlah unit"]).toBe(2);
    expect(row.Voucher).toBe("Voucher berlaku");
    expect(row["Nilai penjualan"]).toBe(162_000);
    expect(row["Gross Revenue Seller"]).toBe(171_000);
    expect(row.Revenue).toBe(171_000);
    expect(row["Revenue dasar margin"]).toBe(171_000);
    expect(row["Yang dibayar pembeli"]).toBe(162_000);
    expect(row["Diskon voucher"]).toBe(-18_000);
    expect(row["Bagian voucher penjual"]).toBe(-9_000);
    expect(row["Biaya admin"]).toBe(-8_550);
    expect(row["Biaya tetap"]).toBe(-1_000);
    expect(row["Biaya platform"]).toBe(-9_550);
    expect(row["Nilai penjualan sebelum voucher"]).toBe(180_000);
    const waterfall = [
      row["Nilai pembelian"] ?? row["Nilai penjualan sebelum voucher"],
      row["Bagian voucher penjual"],
      row["HPP total"],
      row["Biaya admin"],
      row["Biaya pembayaran"],
      row["Biaya layanan"],
      row["Biaya tetap"],
      row["Biaya packing pesanan"],
      row["Biaya marketing"],
      row["Komisi afiliasi"],
    ].reduce<number>((total, value) => total + Number(value || 0), 0);
    expect(waterfall).toBe(row.Profit);
    expect(row.Profit).toBe(180_000 - 80_000 - 9_000 - 9_550 - 5_000);
    expect(row["Laba per unit"]).toBe(38_225);
    expect(row["% profit dari revenue"]).toBe(44.71);
    expect(row["% dari revenue"]).toBeUndefined();
    const notes = XLSX.utils.sheet_to_json<string[]>(open.Sheets.Keterangan, { header: 1 }).flat().join(" ");
    expect(notes).toContain("Diskon voucher adalah diskon penuh");
    expect(notes).toContain("Bagian voucher penjual");
  });

  it("exports the AJ-30 options: ignored voucher, Exclude PPN, and the PPN line in the waterfall", () => {
    const payload = {
      ...defaultCalculatorInput(),
      sellingPrice: 111_000,
      hpp: 55_500,
      quantity: 1,
      excludePpn: true,
      channels: [{ channel: "POS", adminPct: 0, paymentPct: 2, servicePct: 0, fixedPerOrder: 0 }],
      voucher: { discount: { mode: "percent", value: 10 }, maxDiscount: null, minSpend: null, platformPct: 0, sellerPct: 100 },
    };
    const ignored = XLSX.utils.sheet_to_json<Record<string, unknown>>(scenarioWorkbook([{ name: "PPN", sku: "A", payload: { ...payload, ignoreVoucher: true } }]).Sheets.Skenario)[0];
    expect(ignored["Abaikan voucher co-funded"]).toBe("Ya");
    expect(ignored["Exclude PPN"]).toBe("Ya");
    expect(ignored.Voucher).toBe("Voucher diabaikan");
    expect(ignored["PPN dikeluarkan"]).toBe(-11_000);
    expect(ignored["HPP total"]).toBe(-50_000);
    expect(ignored["Biaya pembayaran"]).toBe(-2_220);
    expect(ignored.Profit).toBe(100_000 - 50_000 - 2_220);
    expect(ignored.Revenue).toBe(111_000);
    expect(ignored["Revenue dasar margin"]).toBe(100_000);
    expect(ignored["% profit dari revenue"]).toBe(47.78);
    const waterfall = ["Nilai penjualan sebelum voucher", "Bagian voucher penjual", "PPN dikeluarkan", "HPP total", "Biaya pembayaran"]
      .reduce((total, key) => total + Number(ignored[key] || 0), 0);
    expect(waterfall).toBe(ignored.Profit);
    const plain = XLSX.utils.sheet_to_json<Record<string, unknown>>(scenarioWorkbook([{ name: "Biasa", sku: "A", payload: { ...payload, excludePpn: undefined } }]).Sheets.Skenario)[0];
    expect(plain["Exclude PPN"]).toBe("Tidak");
    expect(plain["PPN dikeluarkan"]).toBe(0);
    expect(plain["Revenue dasar margin"]).toBe(plain.Revenue);
  });

  it("uses each duplicate channel's own rates", () => {
    const payload = {
      ...defaultCalculatorInput(),
      sellingPrice: 100_000,
      quantity: 1,
      channels: [
        { channel: "Shopee", adminPct: 10, paymentPct: 0, servicePct: 0, fixedPerOrder: 0 },
        { channel: "Shopee", adminPct: 25, paymentPct: 0, servicePct: 0, fixedPerOrder: 0 },
      ],
    };
    const book = scenarioWorkbook([{ name: "Kembar", sku: "A", payload }]);
    const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(book.Sheets.Skenario);
    expect(rows.map((row) => row["Admin %"])).toEqual([10, 25]);
    expect(rows.map((row) => row["Biaya admin"])).toEqual([-10_000, -25_000]);
  });

  it("rejects an export whose payloads are all invalid", () => {
    expect(scenarioSheetRows([{ name: "Rusak", payload: null }, { name: "Juga", payload: "bukan-objek" }])).toEqual([]);
    expect(() => scenarioWorkbook([{ name: "Rusak", payload: null }])).toThrow(/Data skenario tidak valid/);
  });

  it("treats a saved scenario without packing as zero", () => {
    const legacy = { ...defaultCalculatorInput(), sellingPrice: 10_000, quantity: 1, channels: [{ channel: "Lazada", adminPct: 0, paymentPct: 0, servicePct: 0, fixedPerOrder: 0 }] };
    delete (legacy as { packingPerOrder?: number }).packingPerOrder;
    const book = scenarioWorkbook([{ name: "Lama", sku: "A", payload: legacy }]);
    const row = XLSX.utils.sheet_to_json<Record<string, unknown>>(book.Sheets.Skenario)[0];
    expect(row["Biaya packing"]).toBe(0);
    expect(row["Biaya packing pesanan"]).toBe(0);
    expect(row.Profit).toBe(10_000);
  });
});
