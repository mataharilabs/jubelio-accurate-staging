import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OrderLine, OrderVersion } from "@/lib/db/types";
import { accurateIntent } from "@/lib/domain/phase3";
import { displayedQueue, sqlAccurateAction, sqlDisplayedQueue, type QueueSnapshot } from "@/lib/domain/sync-queue";
import { deleteSalesInvoice, findSalesInvoiceById, missingVoidScopes, ACCURATE_SCOPE } from "@/lib/accurate/client";
import { parseInvoiceForReturn, readInvoiceById } from "@/lib/accurate/invoice";
import { buildSalesReturn, salesReturnNumber, salesReturnNumberError } from "@/lib/accurate/sales-return";
import { SEEDED_SKU_SYNC_MAPS } from "@/lib/products/sku-sync-map";
import { isRecheckJob, recheckDays, recheckIds } from "@/lib/jubelio/recheck";
import { RECHECK_TRIGGER, WEEKLY_START_OFFSET } from "@/lib/jubelio/schedule";

// AJ-35 parity and helpers. Offline only: fetch is mocked, Accurate and Jubelio are never called.

function line(patch: Partial<OrderLine> = {}): OrderLine {
  return { id: "l1", sku: "SKU-1", productName: "Sabun", qty: 2, unitPrice: 5000, subTotal: 10000, unitDiskon: 0, revenuePerUnit: 5000, missingWeight: false, bundleKey: null, unitCogs: null, flags: [], ...patch };
}

function version(patch: Partial<OrderVersion> = {}): OrderVersion {
  return {
    id: "v1", noPesanan: "SO-1", versionNo: 2, importId: null, source: "import_raw", createdAt: "2026-12-10T00:00:00.000Z", createdBy: null, isCurrent: true,
    tanggal: "2026-11-20T02:00:00", day: "2026-11-20", channel: "Shopee", storeName: "Toko A", customerName: "Andi", customerCode: "AND", province: "Jawa Barat",
    city: "Kota Bandung", kurir: "JNE", status: "CANCELED", lokasiGudang: null, totalNilaiPesanan: 10000, totalDiskon: 0, qty: 2, revenue: 10000, lines: [line()],
    dataStatus: "active", contentUpdatedAt: "2026-12-10T00:00:00.000Z", ...patch,
  };
}

function snapshot(patch: Partial<QueueSnapshot> = {}): QueueSnapshot {
  return { current: version(), synced: null, syncedAt: null, accurateNumber: null, batchItems: [], orderSyncs: [], ppnReportDate: "2026-09-30", ...patch };
}

const MANUAL_MARK = "2026-12-08T06:17:30.000Z";

describe("AJ-35 intent/action parity (TS page, TS SQL mirror, migration 0039)", () => {
  it("labels cancel/retur the same with or without everSynced, including tutup buku", () => {
    const cases = [];
    for (const status of ["CANCELED", "CANCELLED", "CANCEL", "RETURNED", "COMPLETED"]) {
      for (const everSynced of [true, false]) {
        for (const orderDay of ["2026-09-01", "2026-09-30", "2026-12-09"]) {
          for (const ppnReportDate of ["2026-09-30", null]) cases.push({ status, everSynced, orderDay, ppnReportDate, lossSibling: false });
        }
      }
    }
    for (const input of cases) expect(sqlAccurateAction(input)).toBe(accurateIntent(input).label);
    const labels = new Set(cases.map((input) => accurateIntent(input).label));
    expect([...labels].some((label) => label.startsWith("Tidak dikirim"))).toBe(false);
  });

  it("makes a manually marked order actionable only when its status changed after the mark", () => {
    const changedAfterMark = snapshot({ syncedAt: MANUAL_MARK, current: version({ contentUpdatedAt: "2026-12-15T00:00:00.000Z" }) });
    const closedBeforeMark = snapshot({ syncedAt: MANUAL_MARK, current: version({ contentUpdatedAt: "2026-11-03T02:56:40.000Z" }) });
    const returnedAfterMark = snapshot({ syncedAt: MANUAL_MARK, current: version({ status: "RETURNED", returnCase: 1, contentUpdatedAt: "2026-12-15T00:00:00.000Z" }) });
    const decemberNeverSynced = snapshot({ current: version({ day: "2026-12-09", tanggal: "2026-12-09T02:00:00" }) });
    const octoberReturnAfterMark = snapshot({ syncedAt: "2026-12-04T15:24:28.000Z", current: version({ status: "RETURNED", day: "2026-10-31", contentUpdatedAt: "2026-12-20T00:00:00.000Z" }) });
    for (const row of [changedAfterMark, closedBeforeMark, returnedAfterMark, decemberNeverSynced, octoberReturnAfterMark]) {
      expect(sqlDisplayedQueue(row)).toEqual(displayedQueue(row));
    }
    expect(displayedQueue(changedAfterMark)).toMatchObject({ member: true, shown: true, action: "Hapus penjualan" });
    expect(displayedQueue(returnedAfterMark).action).toBe("Hapus penjualan");
    expect(displayedQueue(decemberNeverSynced).action).toBe("Hapus penjualan");
    // Decision 1: Oct–Nov orders already closed by the manual mark stay out of the queue.
    expect(displayedQueue(closedBeforeMark)).toMatchObject({ member: false, shown: false, action: null });
    // After tutup buku a retur becomes a Sales Return, a cancel stays Abaikan only.
    expect(displayedQueue(snapshot({ syncedAt: MANUAL_MARK, current: version({ status: "RETURNED", day: "2026-09-10", contentUpdatedAt: "2026-12-15T00:00:00.000Z" }) })).action).toBe("Buat Retur penjualan");
    expect(displayedQueue(snapshot({ syncedAt: MANUAL_MARK, current: version({ day: "2026-09-10", contentUpdatedAt: "2026-12-15T00:00:00.000Z" }) })).action).toBe("Tidak diproses otomatis");
  });

  it("keeps migration 0039 in line with accurateIntent", () => {
    const sql = readFileSync(path.join(process.cwd(), "supabase/migrations/0039_aj35_cancel_retur_accurate.sql"), "utf8");
    const body = sql.slice(sql.indexOf("as $$"), sql.lastIndexOf("$$;"));
    expect(sql).toMatch(/create or replace function public\.sync_accurate_action\(\s*p_status text,\s*p_ever_synced boolean,\s*p_order_day date,\s*p_ppn date,\s*p_loss_sibling boolean\s*\)/);
    expect(body).not.toMatch(/Tidak dikirim/);
    expect(sql).not.toMatch(/create (or replace )?(table|function public\.sync_queue)|alter table|insert into|update public|delete from/i);
    const order = ["'Tidak diproses otomatis'", "'Hapus penjualan'", "'Buat Retur penjualan'", "'Hapus penjualan'", "'Buat penjualan (Barang Hilang)'", "'Buat penjualan'", "'Ubah penjualan'"];
    let at = 0;
    for (const label of order) {
      const next = body.indexOf(label, at);
      expect(next, label).toBeGreaterThanOrEqual(0);
      at = next + label.length;
    }
    // p_ever_synced is only read after the cancel/retur branches.
    expect(body.indexOf("p_ever_synced")).toBeGreaterThan(body.lastIndexOf("'RETURNED'"));
  });
});

describe("AJ-35 Accurate client (mocked fetch)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("confirms an invoice by id and treats 404 or a not-found answer as missing", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ s: true, d: { id: 77, number: "SO-1", detailItem: [] } }), { status: 200 }))
      .mockResolvedValueOnce(new Response("{}", { status: 404 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ s: false, d: ["Data tidak ditemukan"] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(findSalesInvoiceById("t", "https://zeus.accurate.id/", "s", "77")).resolves.toEqual({ id: "77", number: "SO-1" });
    await expect(findSalesInvoiceById("t", "https://zeus.accurate.id", "s", "78")).resolves.toBeNull();
    await expect(findSalesInvoiceById("t", "https://zeus.accurate.id", "s", "79")).resolves.toBeNull();
    expect(String(fetchMock.mock.calls[0][0])).toBe("https://zeus.accurate.id/accurate/api/sales-invoice/detail.do?id=77");
    expect(fetchMock.mock.calls[0][1]?.method).toBeUndefined();
  });

  it("deletes with DELETE sales-invoice/delete.do?id= and surfaces Accurate's refusal", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ s: true, d: ["ok"] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ s: false, d: ["Faktur sudah memiliki pelunasan"] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await deleteSalesInvoice("t", "https://zeus.accurate.id", "s", "501");
    expect(String(fetchMock.mock.calls[0][0])).toBe("https://zeus.accurate.id/accurate/api/sales-invoice/delete.do?id=501");
    expect(fetchMock.mock.calls[0][1]?.method).toBe("DELETE");
    await expect(deleteSalesInvoice("t", "https://zeus.accurate.id", "s", "502")).rejects.toThrow(/pelunasan/);
  });

  it("asks for the delete and return scopes", () => {
    expect(ACCURATE_SCOPE.split(" ")).toEqual(expect.arrayContaining(["sales_invoice_delete", "sales_return_view", "sales_return_save"]));
    expect(missingVoidScopes(ACCURATE_SCOPE, { delete: true, salesReturn: true })).toEqual([]);
    expect(missingVoidScopes("sales_invoice_save", { delete: true, salesReturn: false })).toEqual(["sales_invoice_delete"]);
    expect(missingVoidScopes(null, { delete: false, salesReturn: true })).toEqual(["sales_return_view", "sales_return_save"]);
  });

  it("reads an invoice for a return and by id", () => {
    const body = { s: true, d: { id: 88, number: "SO-1", customer: { customerNo: "C.001" }, detailItem: [{ id: 1, item: { no: "MIRAI" }, quantity: 2, unitPrice: "1000", warehouse: { name: "Utama" } }] } };
    expect(parseInvoiceForReturn(body)).toEqual({ id: "88", number: "SO-1", customerNo: "C.001", lines: [{ detailId: "1", itemNo: "MIRAI", quantity: 2, unitPrice: 1000, warehouseName: "Utama" }] });
    expect(() => parseInvoiceForReturn({ s: true, d: { id: 88, detailItem: [] } })).toThrow(/pelanggan/);
    expect(readInvoiceById(body, "88")).toEqual({ id: "88", number: "SO-1" });
    expect(readInvoiceById({ s: false, d: ["Data tidak ditemukan"] }, "88")).toBeNull();
    expect(() => readInvoiceById({ s: false, d: ["Akses ditolak"] }, "88")).toThrow(/Akses/);
  });

  it("builds a full Sales Return per SOP for each case", () => {
    for (const returnCase of [1, 2, 3] as const) {
      const draft = buildSalesReturn({
        order: version({ status: "RETURNED", returnCase }),
        invoice: { id: "88", number: "SO-1", customerNo: "C.001", lines: [{ detailId: "d1", itemNo: "SKU-1", quantity: 2 }] },
        returnCase,
        settings: { defaultWarehouse: "" },
        transDay: "2026-12-12",
      });
      expect(draft.blockedReason).toBeNull();
      expect(draft.fields).toMatchObject({ number: "RJ-SO-1", returnType: "INVOICE", transDate: "12/12/2026", "detailItem[0].quantity": "2", "detailItem[0].unitPrice": "5000", "detailItem[0].warehouseName": "Utama", "detailItem[0].salesInvoiceDetailId": "d1" });
      expect(draft.fields.branchName).toBeUndefined();
    }
    expect(salesReturnNumber("X")).toBe("RJ-X");
    expect(salesReturnNumberError("A".repeat(48))).toMatch(/terlalu panjang/);
  });

  it("returns a mapped Mirai Box line with the invoice unit and RJ number", () => {
    const draft = buildSalesReturn({
      order: version({ status: "RETURNED", returnCase: 1, lines: [line({ sku: "MRI001002L", qty: 2, unitPrice: 20000 })] }),
      invoice: { id: "88", number: "SO-1", customerNo: "C.001", lines: [{ detailId: "d1", itemNo: "MRI001002L", quantity: 2, itemUnitName: "Box" }] },
      returnCase: 1,
      settings: { defaultWarehouse: "" },
      transDay: "2026-12-12",
      skuMaps: SEEDED_SKU_SYNC_MAPS,
    });
    expect(draft.blockedReason).toBeNull();
    expect(draft.fields.number).toBe("RJ-SO-1");
    expect(draft.fields["detailItem[0].itemNo"]).toBe("MRI001002L");
    expect(draft.fields["detailItem[0].quantity"]).toBe("2");
    expect(draft.fields["detailItem[0].itemUnitName"]).toBe("Box");
    expect(draft.fields["detailItem[0].unitPrice"]).toBe("20000");
  });

  it("uses the mapped Accurate SKU and qty for a return price fallback, and keeps the invoice unit when present", () => {
    const maps = [{
      sku: "WEB-A", accurateSku: "ACC-X", accurateItemType: "single" as const, accurateUnitName: "Box", accurateQty: 2,
      costSourceSku: null, hppUnitMultiplier: 1, notes: "", deletedAt: null, createdAt: null, updatedAt: null, updatedBy: null,
    }];
    const fallback = buildSalesReturn({
      order: version({ status: "RETURNED", returnCase: 1, lines: [line({ sku: "WEB-A", qty: 2, unitPrice: 20000 })] }),
      invoice: { id: "88", number: "SO-1", customerNo: "C.001", lines: [{ detailId: "d1", itemNo: "ACC-X", quantity: 4 }] },
      returnCase: 1,
      settings: { defaultWarehouse: "" },
      transDay: "2026-12-12",
      skuMaps: maps,
    });
    expect(fallback.fields["detailItem[0].itemNo"]).toBe("ACC-X");
    expect(fallback.fields["detailItem[0].quantity"]).toBe("4");
    expect(fallback.fields["detailItem[0].unitPrice"]).toBe("10000");
    expect(fallback.fields["detailItem[0].itemUnitName"]).toBeUndefined();

    const withUnit = buildSalesReturn({
      order: version({ status: "RETURNED", returnCase: 1, lines: [line({ sku: "WEB-A", qty: 2, unitPrice: 20000 })] }),
      invoice: { id: "88", number: "SO-1", customerNo: "C.001", lines: [{ detailId: "d1", itemNo: "ACC-X", quantity: 4, unitPrice: 9000, itemUnitName: "Pcs" }] },
      returnCase: 1,
      settings: { defaultWarehouse: "" },
      transDay: "2026-12-12",
      skuMaps: maps,
    });
    expect(withUnit.fields["detailItem[0].unitPrice"]).toBe("9000");
    expect(withUnit.fields["detailItem[0].itemUnitName"]).toBe("Pcs");
  });
});

describe("AJ-35 Jubelio status re-check (60 days)", () => {
  it("covers H-29 through H-60, right after the weekly window", () => {
    const days = recheckDays("2026-12-13");
    expect(days[0]).toBe("2026-10-14");
    expect(days[days.length - 1]).toBe("2026-11-14");
    expect(days).toHaveLength(32);
    expect(WEEKLY_START_OFFSET + 1).toBe(29);
    expect(isRecheckJob({ trigger: RECHECK_TRIGGER })).toBe(true);
    expect(isRecheckJob({ trigger: "weekly" })).toBe(false);
  });

  it("reads detail only for web orders that are not cancel/retur yet and whose status may have changed", () => {
    const current = new Map([["A", "COMPLETED"], ["B", "SHIPPED"], ["C", "CANCELED"], ["D", "RETURNED"], ["E", "SHIPPED"]]);
    const ids = recheckIds([
      { salesorder_id: 1, transaction_date: "x", salesorder_no: "A", internal_status: "RETURNED" },
      { salesorder_id: 2, transaction_date: "x", salesorder_no: "B", internal_status: "SHIPPED" },
      { salesorder_id: 3, transaction_date: "x", salesorder_no: "C", internal_status: "CANCELED" },
      { salesorder_id: 4, transaction_date: "x", salesorder_no: "D" },
      { salesorder_id: 5, transaction_date: "x", salesorder_no: "E" },
      { salesorder_id: 6, transaction_date: "x", salesorder_no: "NOT-IN-WEB", internal_status: "CANCELED" },
      { salesorder_id: 7, transaction_date: "x" },
    ], current);
    expect(ids).toEqual([1, 5, 7]);
  });
});
