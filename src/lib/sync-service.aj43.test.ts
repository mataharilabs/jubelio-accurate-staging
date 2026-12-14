import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DataStore } from "@/lib/db/store";
import type { OrderLine, OrderVersion } from "@/lib/db/types";
import { defaultSettings } from "@/lib/db/defaults";
import { reviewRow } from "@/lib/domain/review-rows";

// AJ-43: 25 orders in one sync used to be cut off by the 60 s function limit after about 7 orders. Accurate had
// the invoices but the web saved nothing, because every result was written once at the very end. Offline only.
vi.mock("@/lib/db", () => ({ getStore: vi.fn() }));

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
import { syncBatchMock } from "@/lib/test-support/sync-batch-mock";

const ENV_KEYS = ["ACCURATE_SALES_PUSH", "ACCURATE_CLIENT_ID", "ACCURATE_CLIENT_SECRET", "ACCURATE_DATABASE_ID"] as const;
const previousEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};

const NOS = Array.from({ length: 25 }, (_, index) => `SO-${String(index + 1).padStart(3, "0")}`);

function line(): OrderLine {
  return { id: "l", sku: "MIRAI", productName: "MIRAI", qty: 2, unitPrice: 1000, subTotal: 2000, unitDiskon: 0, revenuePerUnit: 1000, missingWeight: false, bundleKey: null, unitCogs: null, flags: [] };
}

function order(no: string): OrderVersion {
  return {
    id: `v-${no}`, noPesanan: no, versionNo: 1, importId: null, source: "import_raw", createdAt: "2026-12-12T00:00:00.000Z", createdBy: null, isCurrent: true,
    tanggal: "2026-12-12T02:00:00", day: "2026-12-12", channel: "Shopee", storeName: "Toko A", customerName: "", customerCode: "", province: "Jawa Barat",
    city: "Kota Bandung", kurir: "JNE", status: "COMPLETED", lokasiGudang: null, totalNilaiPesanan: 2000, totalDiskon: 0, qty: 2, revenue: 2000,
    lines: [line()], dataStatus: "active", contentUpdatedAt: "2026-12-12T00:00:00.000Z",
  };
}

function preparedAll() {
  return NOS.map((no) => {
    const row = reviewRow(order(no), null, null);
    if (!row) throw new Error("expected a review row");
    return { row, state: null };
  });
}

function installStore(batch = syncBatchMock()) {
  vi.mocked(getStore).mockResolvedValue({
    prepareSync: async (nos: string[]) => preparedAll().filter((item) => nos.includes(item.row.noPesanan)),
    getSettings: async () => defaultSettings(),
    getTokens: async () => ({ accessToken: "token-test", refreshToken: "refresh-test", expiresAt: "2099-01-01T00:00:00.000Z", scope: "sales_invoice_view sales_invoice_save customer_view customer_save", userEmail: null, updatedAt: "2026-01-01T00:00:00.000Z" }),
    saveTokens: async () => undefined,
    findAccurateCustomer: async () => null,
    saveAccurateCustomer: async () => undefined,
    logSync: vi.fn(async () => undefined),
    beginSyncBatch: batch.beginSyncBatch,
    recordSyncItem: batch.recordSyncItem,
    finishSyncBatch: batch.finishSyncBatch,
  } as unknown as DataStore);
  return batch;
}

describe("AJ-43 sync saves each order as soon as Accurate accepted it", () => {
  beforeEach(() => {
    for (const key of ENV_KEYS) previousEnv[key] = process.env[key];
    process.env.ACCURATE_SALES_PUSH = "enabled";
    process.env.ACCURATE_CLIENT_ID = "client-test";
    process.env.ACCURATE_CLIENT_SECRET = "secret-test";
    process.env.ACCURATE_DATABASE_ID = "db-test";
    vi.clearAllMocks();
    vi.mocked(openDatabase).mockResolvedValue({ host: "https://zeus.accurate.id", session: "session-test" });
    vi.mocked(findSalesInvoiceByNumber).mockResolvedValue(null);
    vi.mocked(saveSalesInvoice).mockImplementation(async (_token, _host, _session, draft) => ({ accurateId: `id-${draft.fields.number ?? "x"}`, accurateNumber: String(draft.fields.number ?? ""), response: { s: true } }));
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (previousEnv[key] == null) delete process.env[key];
      else process.env[key] = previousEnv[key];
    }
  });

  it("writes order N before it talks to Accurate about order N+1 (25 orders, nothing waits for the end)", async () => {
    const trail: string[] = [];
    const batch = syncBatchMock();
    const record = batch.recordSyncItem.getMockImplementation();
    batch.recordSyncItem.mockImplementation(async (b, by, item) => {
      trail.push(`saved:${item.noPesanan}`);
      await record?.(b, by, item);
    });
    installStore(batch);
    vi.mocked(findSalesInvoiceByNumber).mockImplementation(async (_t, _h, _s, no) => {
      trail.push(`find:${no}`);
      return null;
    });
    const result = await executeSync(NOS, "tester");
    expect(result.items).toHaveLength(25);
    expect(result.remaining).toEqual([]);
    expect(batch.saved.map((item) => item.noPesanan)).toEqual(NOS);
    for (let index = 0; index < NOS.length - 1; index += 1) {
      expect(trail.indexOf(`saved:${NOS[index]}`)).toBeLessThan(trail.indexOf(`find:${NOS[index + 1]}`));
    }
    expect(batch.beginSyncBatch).toHaveBeenCalledWith("tester", 25);
    expect(batch.finishSyncBatch.mock.calls[0][1]).toBe("Selesai");
    expect(result.batch.successCount).toBe(25);
  });

  it("keeps the first 7 orders saved when the function is cut off mid batch (the 8th Accurate call never returns)", async () => {
    const batch = installStore();
    let saves = 0;
    vi.mocked(saveSalesInvoice).mockImplementation(async (_t, _h, _s, draft) => {
      saves += 1;
      if (saves === 8) return new Promise(() => undefined); // the platform kills the function here
      return { accurateId: `id-${draft.fields.number}`, accurateNumber: String(draft.fields.number), response: { s: true } };
    });
    void executeSync(NOS, "tester");
    await vi.waitFor(() => expect(saves).toBe(8));
    expect(batch.beginSyncBatch).toHaveBeenCalledTimes(1);
    expect(batch.saved.map((item) => item.noPesanan)).toEqual(NOS.slice(0, 7));
    expect(batch.saved.every((item) => item.status === "berhasil" && item.accurateId)).toBe(true);
  });

  it("stops starting new orders when the time budget is used up and hands the rest back as remaining", async () => {
    const batch = installStore();
    let clock = 0;
    vi.mocked(saveSalesInvoice).mockImplementation(async (_t, _h, _s, draft) => {
      clock += 8_000; // each order costs about 8 s of Accurate round trips
      return { accurateId: `id-${draft.fields.number}`, accurateNumber: String(draft.fields.number), response: { s: true } };
    });
    const result = await executeSync(NOS, "tester", { budgetMs: 20_000, now: () => clock });
    expect(result.items.map((item) => item.noPesanan)).toEqual(NOS.slice(0, 3));
    expect(result.remaining).toEqual(NOS.slice(3));
    expect(result.items.every((item) => item.status === "berhasil")).toBe(true);
    expect(batch.finishSyncBatch.mock.calls[0][1]).toBe("Sebagian diproses (batas waktu)");
    expect(result.batch.orderCount).toBe(3);
  });

  it("always processes at least one order per request, even with a zero budget", async () => {
    installStore();
    const result = await executeSync(NOS.slice(0, 4), "tester", { budgetMs: 0 });
    expect(result.items).toHaveLength(1);
    expect(result.remaining).toEqual(NOS.slice(1, 4));
  });

  it("reports an order whose web status could not be saved, and keeps going with the others", async () => {
    const batch = installStore(syncBatchMock({ failItemSaves: (item) => item.noPesanan === "SO-002" }));
    const result = await executeSync(NOS.slice(0, 4), "tester");
    expect(result.items.map((item) => item.status)).toEqual(["berhasil", "gagal", "berhasil", "berhasil"]);
    expect(result.items[1]?.error).toMatch(/status di web gagal disimpan/);
    expect(result.items[1]?.error).toMatch(/tidak dibuat ganda/);
    expect(batch.saved.map((item) => item.noPesanan)).toEqual(["SO-001", "SO-003", "SO-004"]);
    expect(batch.finishSyncBatch.mock.calls[0][1]).toBe("Sebagian gagal");
  });

  it("retries a failed status write once before giving up", async () => {
    const batch = installStore();
    const record = batch.recordSyncItem.getMockImplementation();
    let attempts = 0;
    batch.recordSyncItem.mockImplementation(async (b, by, item) => {
      attempts += 1;
      if (attempts === 1) throw new Error("koneksi putus");
      await record?.(b, by, item);
    });
    const result = await executeSync(["SO-001"], "tester");
    expect(result.items[0]?.status).toBe("berhasil");
    expect(attempts).toBe(2);
  });

  it("re-syncing orders that already reached Accurate (web never saved them) updates them instead of creating duplicates", async () => {
    installStore();
    vi.mocked(findSalesInvoiceByNumber).mockImplementation(async (_t, _h, _s, no) => ({ id: `acc-${no}`, number: no }));
    vi.mocked(readSalesInvoiceDetail).mockResolvedValue([{ detailId: "501", itemNo: "MIRAI", quantity: 2 }]);
    const result = await executeSync(NOS.slice(0, 3), "tester");
    expect(result.items.map((item) => item.action)).toEqual(["update", "update", "update"]);
    expect(result.items.every((item) => item.status === "berhasil")).toBe(true);
    for (const call of vi.mocked(saveSalesInvoice).mock.calls) expect(call[3].fields.id).toMatch(/^acc-SO-/);
  });

  it("background mode: writes into the job's batch, never closes it, and stops when beforeOrder says the lease is gone", async () => {
    const batch = installStore();
    const jobBatch = { id: "job-batch", createdAt: "2026-12-14T00:00:00.000Z", createdBy: "tester", orderCount: 25, successCount: 0, failCount: 0, totalNilai: 0, revenue: 0, note: "Berjalan" };
    const seen: string[] = [];
    let allowed = 2;
    const result = await executeSync(NOS.slice(0, 5), "tester", {
      batch: jobBatch,
      beforeOrder: async () => allowed-- > 0,
      onItem: async (write) => { seen.push(write.noPesanan); },
    });
    expect(seen).toEqual(NOS.slice(0, 2));
    expect(result.remaining).toEqual(NOS.slice(2, 5));
    expect(batch.beginSyncBatch).not.toHaveBeenCalled();
    expect(batch.finishSyncBatch).not.toHaveBeenCalled();
    expect(batch.recordSyncItem.mock.calls.every((call) => call[0] === jobBatch)).toBe(true);
    expect(saveSalesInvoice).toHaveBeenCalledTimes(2);
  });
});
