import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DataStore, SyncWrite } from "@/lib/db/store";
import type { OrderLine, OrderVersion, SyncState } from "@/lib/db/types";
import { defaultSettings } from "@/lib/db/defaults";
import { reviewRow } from "@/lib/domain/review-rows";
import { AppError } from "@/lib/errors";

vi.mock("@/lib/db", () => ({
  getStore: vi.fn(),
}));

vi.mock("@/lib/accurate/client", () => ({
  createCustomer: vi.fn(),
  findCustomersByName: vi.fn(),
  findSalesInvoiceByNumber: vi.fn(),
  openDatabase: vi.fn(),
  readSalesInvoiceDetail: vi.fn(),
  refreshTokens: vi.fn(),
  saveSalesInvoice: vi.fn(),
  tokenNeedsRefresh: vi.fn(() => false),
}));

import { findSalesInvoiceByNumber, openDatabase, readSalesInvoiceDetail, saveSalesInvoice } from "@/lib/accurate/client";
import { getStore } from "@/lib/db";
import { executeSync } from "@/lib/sync-service";

const ENV_KEYS = ["ACCURATE_SALES_PUSH", "ACCURATE_CLIENT_ID", "ACCURATE_CLIENT_SECRET", "ACCURATE_DATABASE_ID"] as const;
const previousEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};

function line(qty: number, sku = "MIRAI"): OrderLine {
  return {
    id: "l",
    sku,
    productName: sku,
    qty,
    unitPrice: 1000,
    subTotal: qty * 1000,
    unitDiskon: 0,
    revenuePerUnit: 1000,
    missingWeight: false,
    bundleKey: null,
    unitCogs: null,
    flags: [],
  };
}

function order(qty: number): OrderVersion {
  return {
    id: "v1",
    noPesanan: "SO-1",
    versionNo: 1,
    importId: null,
    source: "import_raw",
    createdAt: "2026-11-16T00:00:00.000Z",
    createdBy: null,
    isCurrent: true,
    tanggal: "2026-11-01T02:00:00",
    day: "2026-11-01",
    channel: "Shopee",
    storeName: "Toko A",
    customerName: "",
    customerCode: "",
    province: "Jawa Barat",
    city: "Kota Bandung",
    kurir: "JNE",
    status: "COMPLETED",
    lokasiGudang: null,
    totalNilaiPesanan: qty * 1000,
    totalDiskon: 0,
    qty,
    revenue: qty * 1000,
    lines: [line(qty)],
    dataStatus: "active",
    contentUpdatedAt: "2026-11-16T00:00:00.000Z",
  };
}

function prepared(qty: number, accurateId: string | null) {
  const current = order(qty);
  const state: SyncState | null = accurateId
    ? {
      noPesanan: current.noPesanan,
      lastSyncedVersionId: null,
      accurateId,
      accurateNumber: current.noPesanan,
      lastSyncStatus: "tersinkron",
      decision: null,
      decisionVersionId: null,
      updatedAt: current.createdAt,
      syncedAt: null,
    }
    : null;
  const row = reviewRow(current, null, state);
  if (!row) throw new Error("expected a review row");
  return { row, state };
}

function installStore(item: ReturnType<typeof prepared>) {
  const logSync = vi.fn(async (entry: { note?: string }) => entry.note ?? "");
  const recordSync = vi.fn(async (_by: string, writes: SyncWrite[], note: string) => ({
    id: "batch",
    createdAt: "2026-12-01T00:00:00.000Z",
    createdBy: "tester",
    orderCount: writes.length,
    successCount: writes.filter((row) => row.status === "berhasil").length,
    failCount: writes.filter((row) => row.status === "gagal").length,
    totalNilai: 0,
    revenue: 0,
    note,
  }));
  vi.mocked(getStore).mockResolvedValue({
    prepareSync: async () => [item],
    getSettings: async () => defaultSettings(),
    getTokens: async () => ({
      accessToken: "token-test",
      refreshToken: "refresh-test",
      expiresAt: "2099-01-01T00:00:00.000Z",
      scope: "sales_invoice_view sales_invoice_save customer_view customer_save",
      userEmail: null,
      updatedAt: "2026-01-01T00:00:00.000Z",
    }),
    saveTokens: async () => undefined,
    findAccurateCustomer: async () => null,
    saveAccurateCustomer: async () => undefined,
    logSync,
    recordSync,
  } as unknown as DataStore);
  return { logSync, recordSync };
}

describe("executeSync invoice lines", () => {
  beforeEach(() => {
    for (const key of ENV_KEYS) previousEnv[key] = process.env[key];
    process.env.ACCURATE_SALES_PUSH = "enabled";
    process.env.ACCURATE_CLIENT_ID = "client-test";
    process.env.ACCURATE_CLIENT_SECRET = "secret-test";
    process.env.ACCURATE_DATABASE_ID = "db-test";
    vi.clearAllMocks();
    vi.mocked(openDatabase).mockResolvedValue({ host: "https://zeus.accurate.id", session: "session-test" });
    vi.mocked(saveSalesInvoice).mockResolvedValue({ accurateId: "99", accurateNumber: "SO-1", response: { s: true } });
    vi.mocked(findSalesInvoiceByNumber).mockResolvedValue(null);
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (previousEnv[key] == null) delete process.env[key];
      else process.env[key] = previousEnv[key];
    }
  });

  it("sends the existing line id when Accurate already has the invoice", async () => {
    const { logSync } = installStore(prepared(10, "99"));
    vi.mocked(readSalesInvoiceDetail).mockResolvedValue([{ detailId: "501", itemNo: "MIRAI", quantity: 10 }]);
    const result = await executeSync(["SO-1"], "tester");
    expect(result.items[0]?.status).toBe("berhasil");
    expect(result.items[0]?.action).toBe("update");
    const draft = vi.mocked(saveSalesInvoice).mock.calls[0][3];
    expect(draft.fields.id).toBe("99");
    expect(draft.fields["detailItem[0].id"]).toBe("501");
    expect(draft.fields["detailItem[0].quantity"]).toBe("10");
    expect(draft.fields["detailItem[1].itemNo"]).toBeUndefined();
    expect(readSalesInvoiceDetail).toHaveBeenCalledTimes(2);
    expect(logSync.mock.calls.map((call) => call[0].note)).toContain("Baris faktur Accurate diganti sesuai pesanan web, bukan ditambah.");
  });

  it("does not save when the detail read fails", async () => {
    installStore(prepared(10, "99"));
    vi.mocked(readSalesInvoiceDetail).mockRejectedValue(new AppError("Database terkunci"));
    const result = await executeSync(["SO-1"], "tester");
    expect(result.items).toEqual([expect.objectContaining({
      status: "gagal",
      action: "update",
      error: expect.stringMatching(/Update dibatalkan agar baris tidak bertambah/),
    })]);
    expect(result.items[0]?.error).toMatch(/Database terkunci/);
    expect(saveSalesInvoice).not.toHaveBeenCalled();
  });

  it("marks the order gagal when the saved quantities do not match", async () => {
    const { logSync } = installStore(prepared(10, "99"));
    vi.mocked(readSalesInvoiceDetail)
      .mockResolvedValueOnce([{ detailId: "501", itemNo: "MIRAI", quantity: 10 }])
      .mockResolvedValueOnce([{ detailId: "501", itemNo: "MIRAI", quantity: 20 }]);
    const result = await executeSync(["SO-1"], "tester");
    expect(saveSalesInvoice).toHaveBeenCalledTimes(1);
    expect(result.items[0]?.status).toBe("gagal");
    expect(result.items[0]?.error).toMatch(/SKU MIRAI: Accurate 20, pesanan 10/);
    expect(logSync.mock.calls.map((call) => call[0].note).join(" ")).not.toMatch(/diganti/);
  });

  it("keeps the create payload free of line ids", async () => {
    installStore(prepared(10, null));
    const result = await executeSync(["SO-1"], "tester");
    expect(result.items[0]?.status).toBe("berhasil");
    expect(result.items[0]?.action).toBe("create");
    const draft = vi.mocked(saveSalesInvoice).mock.calls[0][3];
    expect(draft.fields.id).toBeUndefined();
    expect(draft.fields["detailItem[0].id"]).toBeUndefined();
    expect(draft.fields["detailItem[0].itemNo"]).toBe("MIRAI");
    expect(draft.fields["detailItem[0].quantity"]).toBe("10");
    expect(readSalesInvoiceDetail).not.toHaveBeenCalled();
    expect(findSalesInvoiceByNumber).toHaveBeenCalledTimes(1);
  });

  it("updates an invoice found by number and still replaces its lines", async () => {
    installStore(prepared(5, null));
    vi.mocked(findSalesInvoiceByNumber).mockResolvedValue({ id: "77", number: "SO-1" });
    vi.mocked(readSalesInvoiceDetail).mockResolvedValue([{ detailId: "501", itemNo: "MIRAI", quantity: 5 }]);
    const result = await executeSync(["SO-1"], "tester");
    expect(result.items[0]?.action).toBe("update");
    expect(result.items[0]?.status).toBe("berhasil");
    const draft = vi.mocked(saveSalesInvoice).mock.calls[0][3];
    expect(draft.fields.id).toBe("77");
    expect(draft.fields["detailItem[0].id"]).toBe("501");
    expect(draft.fields["detailItem[0].quantity"]).toBe("5");
    expect(draft.fields["detailItem[1].id"]).toBeUndefined();
  });
});
