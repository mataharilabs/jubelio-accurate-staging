import * as XLSX from "xlsx";
import { describe, expect, it } from "vitest";
import type { DashboardReport } from "@/lib/db/types";
import { dashboardSheet } from "@/lib/export/files";

function report(marketing: number): DashboardReport {
  const row = { key: "Shopee", gross: 1000, net: 900, qty: 3, orders: 2, hpp: 200, fee: 50, profit: 650, marketing };
  return {
    kpis: {
      gross: 1000, disc: 100, net: 900, orders: 2, qty: 3, aov: 450, days: 1,
      hpp: 200, fee: 50, marketing, profit: 650, missingSkus: 0,
    },
    trend: [],
    channels: [row],
    stores: [{ ...row, key: "Toko" }],
    products: [],
    provinces: [],
    cities: [],
  };
}

function kpiValue(buffer: Buffer, name: string): string | number {
  const book = XLSX.read(buffer, { type: "buffer" });
  const rows = XLSX.utils.sheet_to_json<{ Metrik: string; Nilai: string | number }>(book.Sheets.KPI);
  const hit = rows.find((item) => item.Metrik === name);
  if (!hit) throw new Error(`missing ${name}`);
  return hit.Nilai;
}

describe("dashboard export profit", () => {
  it("subtracts marketing from the toko profit total", () => {
    const buffer = dashboardSheet(report(80), undefined, "toko");
    expect(kpiValue(buffer, "Profit")).toBe(570);
    expect(kpiValue(buffer, "Marketing spending")).toBe(80);
  });

  it("keeps product profit free of marketing when a SKU filter makes the spend unallocatable", () => {
    const buffer = dashboardSheet(report(80), undefined, "produk", false);
    expect(kpiValue(buffer, "Profit produk")).toBe(650);
    expect(String(kpiValue(buffer, "Catatan profit"))).toMatch(/tidak dipecah per SKU/);
  });
});
