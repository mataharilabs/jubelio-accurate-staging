import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DataStore, SyncWrite } from "@/lib/db/store";
import type { OrderLine, OrderVersion, SyncState } from "@/lib/db/types";
import { defaultSettings } from "@/lib/db/defaults";
import { reviewRow } from "@/lib/domain/review-rows";
import { AppError } from "@/lib/errors";

// AJ-35: cancel/retur executor. Offline only: every Accurate call is a vi.fn mock.
vi.mock("@/lib/db", () => ({ getStore: vi.fn() }));

vi.mock("@/lib/accurate/client", async () => {
  const actual = await vi.importActual<typeof import("@/lib/accurate/client")>("@/lib/accurate/client");
  return {
    ACCURATE_SCOPE: actual.ACCURATE_SCOPE,
    missingVoidScopes: actual.missingVoidScopes,
    createCustomer: vi.fn(),
    deleteSalesInvoice: vi.fn(),
    findCustomersByName: vi.fn(),
    findSalesInvoiceById: vi.fn(),
    findSalesInvoiceByNumber: vi.fn(),
    findSalesReturnByNumber: vi.fn(),
    openDatabase: vi.fn(),
    readSalesInvoiceDetail: vi.fn(),
    readSalesInvoiceForReturn: vi.fn(),
    refreshTokens: vi.fn(),
    saveSalesInvoice: vi.fn(),
    saveSalesReturn: vi.fn(),
    tokenNeedsRefresh: vi.fn(() => false),
  };
});

import {
  ACCURATE_SCOPE,
  deleteSalesInvoice,
  findSalesInvoiceById,
  findSalesInvoiceByNumber,
  findSalesReturnByNumber,
  openDatabase,
  readSalesInvoiceForReturn,
  saveSalesInvoice,
  saveSalesReturn,
} from "@/lib/accurate/client";
import { getStore } from "@/lib/db";
import { executeSync, NO_INVOICE_NOTE, VOID_CONFIRM_REQUIRED } from "@/lib/sync-service";

const ENV_KEYS = ["ACCURATE_SALES_PUSH", "ACCURATE_CLIENT_ID", "ACCURATE_CLIENT_SECRET", "ACCURATE_DATABASE_ID"] as const;
const previousEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
const PPN = "2026-09-30";

function line(qty = 2, sku = "MIRAI"): OrderLine {
  return { id: "l", sku, productName: sku, qty, unitPrice: 1000, subTotal: qty * 1000, unitDiskon: 0, revenuePerUnit: 1000, missingWeight: false, bundleKey: null, unitCogs: null, flags: [] };
}

function order(patch: Partial<OrderVersion> = {}): OrderVersion {
  return {
    id: `v-${patch.noPesanan ?? "SO-1"}`,
    noPesanan: "SO-1",
    versionNo: 2,
    importId: null,
    source: "import_raw",
    createdAt: "2026-12-10T00:00:00.000Z",
    createdBy: null,
    isCurrent: true,
    tanggal: "2026-12-09T02:00:00",
    day: "2026-12-09",
    channel: "Shopee",
    storeName: "Toko A",
    customerName: "",
    customerCode: "",
    province: "Jawa Barat",
    city: "Kota Bandung",
    kurir: "JNE",
    status: "CANCELED",
    lokasiGudang: null,
    totalNilaiPesanan: 2000,
    totalDiskon: 0,
    qty: 2,
    revenue: 2000,
    lines: [line()],
    dataStatus: "active",
    contentUpdatedAt: "2026-12-10T00:00:00.000Z",
    ...patch,
  };
}

function prepared(current: OrderVersion, state: Partial<SyncState> | null = null) {
  const full: SyncState | null = state
    ? { noPesanan: current.noPesanan, lastSyncedVersionId: null, accurateId: null, accurateNumber: null, lastSyncStatus: null, decision: null, decisionVersionId: null, updatedAt: current.createdAt, syncedAt: null, ...state }
    : null;
  const row = reviewRow(current, null, full);
  if (!row) throw new Error("expected a review row");
  return { row, state: full };
}

function installStore(items: ReturnType<typeof prepared>[], scope = ACCURATE_SCOPE, settings: Partial<ReturnType<typeof defaultSettings>> = {}) {
  const logSync = vi.fn(async () => undefined);
  const recordSync = vi.fn(async (_by: string, writes: SyncWrite[], note: string) => ({
    id: "batch", createdAt: "2026-12-12T00:00:00.000Z", createdBy: "tester", orderCount: writes.length,
    successCount: writes.filter((row) => row.status === "berhasil").length, failCount: writes.filter((row) => row.status === "gagal").length,
    totalNilai: 0, revenue: 0, note,
  }));
  vi.mocked(getStore).mockResolvedValue({
    prepareSync: async () => items,
    getSettings: async () => ({ ...defaultSettings(), ppnReportDate: PPN, defaultWarehouse: "", defaultBranch: "", ...settings }),
    getTokens: async () => ({ accessToken: "token-test", refreshToken: "refresh-test", expiresAt: "2099-01-01T00:00:00.000Z", scope, userEmail: null, updatedAt: "2026-01-01T00:00:00.000Z" }),
    saveTokens: async () => undefined,
    findAccurateCustomer: async () => null,
    saveAccurateCustomer: async () => undefined,
    logSync,
    recordSync,
  } as unknown as DataStore);
  return { logSync, recordSync };
}

function noAccurateCalls() {
  expect(openDatabase).not.toHaveBeenCalled();
  expect(findSalesInvoiceById).not.toHaveBeenCalled();
  expect(findSalesInvoiceByNumber).not.toHaveBeenCalled();
  expect(deleteSalesInvoice).not.toHaveBeenCalled();
  expect(saveSalesReturn).not.toHaveBeenCalled();
  expect(saveSalesInvoice).not.toHaveBeenCalled();
}

describe("AJ-35 cancel/retur to Accurate", () => {
  beforeEach(() => {
    for (const key of ENV_KEYS) previousEnv[key] = process.env[key];
    process.env.ACCURATE_SALES_PUSH = "enabled";
    process.env.ACCURATE_CLIENT_ID = "client-test";
    process.env.ACCURATE_CLIENT_SECRET = "secret-test";
    process.env.ACCURATE_DATABASE_ID = "db-test";
    vi.clearAllMocks();
    vi.mocked(openDatabase).mockResolvedValue({ host: "https://zeus.accurate.id", session: "session-test" });
    vi.mocked(deleteSalesInvoice).mockResolvedValue({ response: { s: true } });
    vi.mocked(findSalesReturnByNumber).mockResolvedValue(null);
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (previousEnv[key] == null) delete process.env[key];
      else process.env[key] = previousEnv[key];
    }
  });

  it("deletes the invoice after a GET by number when the order was never synced by the app (manual mark / December)", async () => {
    const { recordSync } = installStore([prepared(order(), { syncedAt: "2026-12-08T06:17:30.000Z" })]);
    vi.mocked(findSalesInvoiceByNumber).mockResolvedValue({ id: "501", number: "SO-1" });
    const result = await executeSync(["SO-1"], "admin@test", { confirmVoid: true });
    expect(findSalesInvoiceByNumber).toHaveBeenCalledWith("token-test", "https://zeus.accurate.id", "session-test", "SO-1");
    expect(deleteSalesInvoice).toHaveBeenCalledWith("token-test", "https://zeus.accurate.id", "session-test", "501");
    expect(vi.mocked(findSalesInvoiceByNumber).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(deleteSalesInvoice).mock.invocationCallOrder[0]);
    expect(result.items[0]).toMatchObject({ status: "berhasil", action: "delete", accurateId: "501" });
    expect(result.items[0].note).toMatch(/dihapus karena cancel/);
    expect(recordSync).toHaveBeenCalledTimes(1);
  });

  it("uses accurate_id first and confirms it with detail.do before deleting", async () => {
    installStore([prepared(order({ status: "RETURNED", returnCase: 1 }), { accurateId: "77", accurateNumber: "SO-1", lastSyncStatus: "tersinkron" })]);
    vi.mocked(findSalesInvoiceById).mockResolvedValue({ id: "77", number: "SO-1" });
    const result = await executeSync(["SO-1"], "admin@test", { confirmVoid: true });
    expect(findSalesInvoiceById).toHaveBeenCalledWith("token-test", "https://zeus.accurate.id", "session-test", "77");
    expect(findSalesInvoiceByNumber).not.toHaveBeenCalled();
    expect(deleteSalesInvoice).toHaveBeenCalledWith("token-test", "https://zeus.accurate.id", "session-test", "77");
    expect(result.items[0].note).toMatch(/retur Case 1/);
  });

  it("marks 'Tidak ada faktur di Accurate' and deletes nothing when the invoice is missing", async () => {
    installStore([prepared(order({ status: "CANCELED" }))]);
    vi.mocked(findSalesInvoiceByNumber).mockResolvedValue(null);
    const result = await executeSync(["SO-1"], "admin@test", { confirmVoid: true });
    expect(deleteSalesInvoice).not.toHaveBeenCalled();
    expect(result.items[0]).toMatchObject({ status: "berhasil", action: "delete", accurateId: null, note: NO_INVOICE_NOTE });
  });

  it("falls back to the number when accurate_id no longer exists", async () => {
    installStore([prepared(order(), { accurateId: "70", accurateNumber: "SO-1", lastSyncStatus: "tersinkron" })]);
    vi.mocked(findSalesInvoiceById).mockResolvedValue(null);
    vi.mocked(findSalesInvoiceByNumber).mockResolvedValue(null);
    const result = await executeSync(["SO-1"], "admin@test", { confirmVoid: true });
    expect(findSalesInvoiceByNumber).toHaveBeenCalled();
    expect(deleteSalesInvoice).not.toHaveBeenCalled();
    expect(result.items[0].note).toBe(NO_INVOICE_NOTE);
  });

  it("shows Accurate's refusal per order and continues with the others", async () => {
    const { recordSync } = installStore([
      prepared(order({ noPesanan: "SO-PAID" })),
      prepared(order({ noPesanan: "SO-OK" })),
    ]);
    vi.mocked(findSalesInvoiceByNumber).mockImplementation(async (_t, _h, _s, number) => ({ id: number === "SO-PAID" ? "1" : "2", number }));
    vi.mocked(deleteSalesInvoice).mockImplementation(async (_t, _h, _s, id) => {
      if (id === "1") throw new AppError("Faktur sudah ada pelunasan, tidak bisa dihapus.");
      return { response: { s: true } };
    });
    const result = await executeSync(["SO-PAID", "SO-OK"], "admin@test", { confirmVoid: true });
    expect(deleteSalesInvoice).toHaveBeenCalledTimes(2);
    expect(result.items[0]).toMatchObject({ noPesanan: "SO-PAID", status: "gagal", action: "delete", accurateId: "1" });
    expect(result.items[0].error).toMatch(/pelunasan/);
    expect(result.items[1]).toMatchObject({ noPesanan: "SO-OK", status: "berhasil" });
    expect(recordSync.mock.calls[0][2]).toBe("Sebagian gagal");
  });

  it("creates a Sales Return after tutup buku (every invoice line, warehouse Utama, no branch) and never deletes", async () => {
    installStore([prepared(order({ status: "RETURNED", returnCase: 2, day: "2026-09-15", tanggal: "2026-09-15T02:00:00" }), { accurateId: "88", accurateNumber: "SO-1", lastSyncStatus: "tersinkron" })]);
    vi.mocked(findSalesInvoiceById).mockResolvedValue({ id: "88", number: "SO-1" });
    vi.mocked(readSalesInvoiceForReturn).mockResolvedValue({
      id: "88",
      number: "SO-1",
      customerNo: "C.001",
      lines: [{ detailId: "d1", itemNo: "MIRAI", quantity: 2, unitPrice: 1000 }, { detailId: "d2", itemNo: "SABUN", quantity: 1 }],
    });
    vi.mocked(saveSalesReturn).mockResolvedValue({ accurateId: "9", accurateNumber: "RJ-SO-1" });
    const result = await executeSync(["SO-1"], "admin@test", { confirmVoid: true });
    expect(deleteSalesInvoice).not.toHaveBeenCalled();
    expect(findSalesReturnByNumber).toHaveBeenCalledWith("token-test", "https://zeus.accurate.id", "session-test", "RJ-SO-1");
    const draft = vi.mocked(saveSalesReturn).mock.calls[0][3];
    expect(draft.fields).toMatchObject({
      number: "RJ-SO-1",
      returnType: "INVOICE",
      invoiceNumber: "SO-1",
      customerNo: "C.001",
      "detailItem[0].itemNo": "MIRAI",
      "detailItem[0].quantity": "2",
      "detailItem[0].warehouseName": "Utama",
      "detailItem[1].itemNo": "SABUN",
      "detailItem[1].quantity": "1",
    });
    expect(draft.fields.branchName).toBeUndefined();
    expect(result.items[0]).toMatchObject({ status: "berhasil", accurateId: "88" });
    expect(result.items[0].note).toMatch(/Retur Penjualan RJ-SO-1 dibuat/);
  });

  it("does not create a second Sales Return when RJ-<no> already exists", async () => {
    installStore([prepared(order({ status: "RETURNED", returnCase: 1, day: "2026-09-15" }), { accurateId: "88" })]);
    vi.mocked(findSalesInvoiceById).mockResolvedValue({ id: "88", number: "SO-1" });
    vi.mocked(findSalesReturnByNumber).mockResolvedValue({ id: "5", number: "RJ-SO-1" });
    const result = await executeSync(["SO-1"], "admin@test", { confirmVoid: true });
    expect(saveSalesReturn).not.toHaveBeenCalled();
    expect(result.items[0].note).toMatch(/sudah ada/);
  });

  it("never deletes a cancel after tutup buku: Abaikan only, no Accurate call", async () => {
    installStore([prepared(order({ status: "CANCELED", day: "2026-09-15" }), { accurateId: "88" })]);
    await expect(executeSync(["SO-1"], "admin@test", { confirmVoid: true })).rejects.toThrow(/Abaikan/);
    noAccurateCalls();
  });

  it("requires a Retur Case before any Accurate call", async () => {
    installStore([prepared(order({ status: "RETURNED", returnCase: null }))]);
    await expect(executeSync(["SO-1"], "admin@test", { confirmVoid: true })).rejects.toThrow(/Retur Case/);
    noAccurateCalls();
  });

  it("requires the confirmed summary for delete and return", async () => {
    installStore([prepared(order())]);
    await expect(executeSync(["SO-1"], "admin@test")).rejects.toThrow(VOID_CONFIRM_REQUIRED);
    noAccurateCalls();
  });

  it("stays behind ACCURATE_SALES_PUSH", async () => {
    delete process.env.ACCURATE_SALES_PUSH;
    installStore([prepared(order())]);
    await expect(executeSync(["SO-1"], "admin@test", { confirmVoid: true })).rejects.toThrow(/ACCURATE_SALES_PUSH/);
    noAccurateCalls();
  });

  it("asks to reconnect Accurate when the token lacks the new scopes", async () => {
    installStore([prepared(order())], "sales_invoice_view sales_invoice_save customer_view customer_save");
    await expect(executeSync(["SO-1"], "admin@test", { confirmVoid: true })).rejects.toThrow(/sales_invoice_delete/);
    noAccurateCalls();
  });
});
