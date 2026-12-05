import { describe, expect, it } from "vitest";
import type { OrderLine, OrderVersion } from "@/lib/db/types";
import { classifyOrder } from "@/lib/domain/orders";
import { reviewRow } from "@/lib/domain/review-rows";
import {
  accurateIntent,
  needsAccurateSync,
  SYNC_FAILED_REASON,
  syncFailureForVersion,
  syncReason,
} from "@/lib/domain/phase3";
import {
  displayedQueue,
  pageSyncReview,
  queueSortInput,
  syncExportPageSize,
  syncExportRestPages,
  syncLogEmptyText,
  syncQueueEmptyText,
  sqlAccurateAction,
  sqlClassify,
  sqlDisplayedQueue,
  sqlQueueMember,
  sqlSyncFailure,
  sqlSyncReason,
  type QueueSnapshot,
} from "@/lib/domain/sync-queue";
import { SYNC_COLUMNS, normalizeSyncSort, parseSyncSort, syncSortKey, toggleSyncSort } from "@/lib/domain/sync-sort";

function line(patch: Partial<OrderLine> = {}): OrderLine {
  return {
    id: "l1",
    sku: "SKU-1",
    productName: "Sabun",
    qty: 2,
    unitPrice: 5000,
    subTotal: 10000,
    unitDiskon: 0,
    revenuePerUnit: 5000,
    missingWeight: false,
    bundleKey: null,
    unitCogs: null,
    flags: [],
    ...patch,
  };
}

function version(patch: Partial<OrderVersion> = {}): OrderVersion {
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
    customerName: "Andi",
    customerCode: "AND",
    province: "Jawa Barat",
    city: "Kota Bandung",
    kurir: "JNE",
    status: "COMPLETED",
    lokasiGudang: null,
    totalNilaiPesanan: 10000,
    totalDiskon: 0,
    qty: 2,
    revenue: 10000,
    lines: [line()],
    dataStatus: "active",
    contentUpdatedAt: "2026-11-16T00:00:00.000Z",
    ...patch,
  };
}

function snapshot(patch: Partial<QueueSnapshot> & { current?: OrderVersion } = {}): QueueSnapshot {
  return {
    current: patch.current ?? version(),
    synced: patch.synced ?? null,
    syncedAt: patch.syncedAt ?? null,
    accurateNumber: patch.accurateNumber ?? null,
    batchItems: patch.batchItems ?? [],
    orderSyncs: patch.orderSyncs ?? [],
    ppnReportDate: patch.ppnReportDate ?? null,
  };
}

describe("sync queue parity", () => {
  it("uses the same queue membership as needsAccurateSync", () => {
    const cases = [
      { dataStatus: "deleted", contentUpdatedAt: "2026-11-04", syncedAt: null },
      { dataStatus: "active", contentUpdatedAt: "2026-11-01", syncedAt: null },
      { dataStatus: "active", contentUpdatedAt: null, syncedAt: null },
      { dataStatus: "active", contentUpdatedAt: "2026-11-04", syncedAt: "2026-11-03" },
      { dataStatus: "active", contentUpdatedAt: "2026-11-02", syncedAt: "2026-11-03" },
      { dataStatus: "active", contentUpdatedAt: "2026-11-03", syncedAt: "2026-11-03" },
      { dataStatus: "active", contentUpdatedAt: null, syncedAt: "2026-11-03" },
      { dataStatus: "active", contentUpdatedAt: "", syncedAt: "" },
      { dataStatus: undefined, contentUpdatedAt: "2026-11-04", syncedAt: undefined },
    ];
    for (const input of cases) {
      expect(sqlQueueMember(input)).toBe(needsAccurateSync(input));
    }
  });

  it("keeps Gagal sync and the other reasons aligned with syncFailureForVersion", () => {
    const versionId = "v-now";
    const created = "2026-11-16T00:00:00.000Z";
    const cases = [
      {
        batchItems: [{ versionId, at: "2026-11-16T01:00:00.000Z", status: "gagal", error: "Pelanggan tidak ada" }],
        orderSyncs: [{ at: "2026-11-15T01:00:00.000Z", status: "gagal", error: "lama" }],
      },
      {
        batchItems: [
          { versionId, at: "2026-11-16T01:00:00.000Z", status: "gagal", error: "gagal dulu" },
          { versionId, at: "2026-11-16T02:00:00.000Z", status: "berhasil", error: null },
        ],
        orderSyncs: [],
      },
      {
        batchItems: [{ versionId: "v-old", at: "2026-11-16T03:00:00.000Z", status: "gagal", error: "versi lama" }],
        orderSyncs: [{ at: "2026-11-16T04:00:00.000Z", status: "gagal", error: "Nomor sudah dipakai" }],
      },
      {
        batchItems: [{ versionId, at: "2026-11-16T01:00:00.000Z", status: "gagal", error: "gagal" }],
        orderSyncs: [{ at: "2026-11-16T05:00:00.000Z", status: "tersinkron", error: null }],
      },
      {
        batchItems: [{ versionId, at: "2026-11-16T01:00:00.000Z", status: "gagal", error: "   " }],
        orderSyncs: [],
      },
      {
        batchItems: [{ versionId, at: "2026-11-16T01:00:00.000Z", status: "pratinjau", error: "abaikan" }],
        orderSyncs: [],
      },
    ];
    for (const input of cases) {
      const original = syncFailureForVersion({ versionId, versionCreatedAt: created, ...input });
      const sql = sqlSyncFailure({ versionId, versionCreatedAt: created, ...input });
      expect(sql).toBe(original);
      expect(sqlSyncReason("Baru", false, Boolean(sql))).toBe(syncReason("Baru", false, Boolean(original)));
    }
    expect(sqlSyncReason("Baru", false, true)).toBe(SYNC_FAILED_REASON);
    expect(sqlSyncReason("Berubah", true, false)).toBe("Data berubah");
    expect(sqlSyncReason("Returned", true, false)).toBe(syncReason("Returned", true, false));
    expect(sqlSyncReason("Batal", true, false)).toBe(syncReason("Batal", true, false));
    expect(sqlSyncReason("Status saja", true, false)).toBe(syncReason("Status saja", true, false));
  });

  it("classifies orders the same way, including line edits inside and outside the money epsilon", () => {
    const current = version();
    const synced = version({ id: "v0", isCurrent: false, lines: [line()] });
    const pairs: [OrderVersion | null, OrderVersion | null][] = [
      [null, null],
      [current, null],
      [version({ source: "manual_delete" }), null],
      [version({ source: "manual_delete" }), synced],
      [version({ source: "cancel", status: "CANCELED" }), null],
      [version({ status: "CANCELED" }), synced],
      [current, synced],
      [version({ lines: [line({ qty: 3 })], qty: 3 }), synced],
      [version({ lines: [line({ unitPrice: 5000.4 })] }), synced],
      [version({ lines: [line({ unitPrice: 5000.6 })] }), synced],
      [version({ lines: [line({ sku: "SKU-2" })] }), synced],
      [version({ lines: [] }), synced],
      [version({ status: "SHIPPED" }), synced],
      [version({ status: "RETURNED" }), synced],
      [version({ status: "RETURNED", lines: [line({ qty: 1 })] }), synced],
    ];
    for (const [next, previous] of pairs) {
      expect(sqlClassify(next, previous)).toBe(classifyOrder(next, previous));
    }
  });

  it("uses the same Accurate action labels, including tutup buku", () => {
    const cases = [
      { status: "CANCELED", everSynced: true, orderDay: "2026-11-02", ppnReportDate: "2026-09-30" },
      { status: "CANCELED", everSynced: true, orderDay: "2026-09-01", ppnReportDate: "2026-09-30" },
      { status: "RETURNED", everSynced: true, orderDay: "2026-11-02", ppnReportDate: "2026-09-30" },
      { status: "RETURNED", everSynced: true, orderDay: "2026-09-01", ppnReportDate: "2026-09-30" },
      { status: "RETURNED", everSynced: false, orderDay: "2026-11-02", ppnReportDate: null },
      { status: "CANCELED", everSynced: false, orderDay: "2026-11-02", ppnReportDate: null },
      { status: "COMPLETED", everSynced: false, orderDay: "2026-11-02", lossSibling: true },
      { status: "COMPLETED", everSynced: false, orderDay: "2026-11-02" },
      { status: "COMPLETED", everSynced: true, orderDay: "2026-11-02", ppnReportDate: "2026-09-30" },
    ];
    for (const input of cases) {
      expect(sqlAccurateAction(input)).toBe(accurateIntent(input).label);
    }
  });

  it("shows the same queue rows, Gagal sync text, and reasons as the current page", () => {
    const synced = version({ id: "v0", isCurrent: false, contentUpdatedAt: "2026-11-01T00:00:00.000Z" });
    const rows: QueueSnapshot[] = [
      snapshot(),
      snapshot({ current: version({ dataStatus: "deleted" }) }),
      snapshot({ current: version({ source: "manual_delete" }) }),
      snapshot({
        current: version({ contentUpdatedAt: "2026-11-02T00:00:00.000Z" }),
        synced,
        syncedAt: "2026-11-03T00:00:00.000Z",
      }),
      snapshot({
        current: version({ contentUpdatedAt: "2026-11-04T00:00:00.000Z", lines: [line({ qty: 9 })], qty: 9 }),
        synced,
        syncedAt: "2026-11-03T00:00:00.000Z",
        accurateNumber: "INV-1",
      }),
      snapshot({
        current: version({ status: "RETURNED", contentUpdatedAt: "2026-11-04T00:00:00.000Z" }),
        synced,
        syncedAt: "2026-11-03T00:00:00.000Z",
        accurateNumber: "INV-2",
        ppnReportDate: "2026-09-30",
      }),
      snapshot({
        current: version({ status: "CANCELED", contentUpdatedAt: "2026-11-04T00:00:00.000Z", day: "2026-09-01" }),
        synced,
        syncedAt: "2026-11-03T00:00:00.000Z",
        accurateNumber: "INV-3",
        ppnReportDate: "2026-09-30",
      }),
      snapshot({
        batchItems: [{ versionId: "v1", at: "2026-11-16T01:00:00.000Z", status: "gagal", error: "Pelanggan tidak ada" }],
        orderSyncs: [{ at: "2026-11-15T01:00:00.000Z", status: "gagal", error: "lama" }],
      }),
      snapshot({
        batchItems: [
          { versionId: "v1", at: "2026-11-16T01:00:00.000Z", status: "gagal", error: "gagal dulu" },
          { versionId: "v1", at: "2026-11-16T02:00:00.000Z", status: "berhasil", error: null },
        ],
      }),
      snapshot({
        current: version({ lossSibling: true, channel: "Internal", storeName: "Barang Hilang" }),
      }),
      snapshot({
        current: version({ status: "CANCELED" }),
      }),
    ];
    for (const row of rows) {
      expect(sqlDisplayedQueue(row)).toEqual(displayedQueue(row));
    }
    const failed = displayedQueue(rows[7]);
    expect(failed.shown).toBe(true);
    expect(failed.reason).toBe(SYNC_FAILED_REASON);
    expect(failed.failure).toBe("Pelanggan tidak ada");
  });

  it("loads 25 rows by default and leaves the rest for the next page", () => {
    const rows = Array.from({ length: 30 }, (_, index) => {
      const row = reviewOnly(index);
      return row;
    });
    const first = pageSyncReview(rows, { page: 0, pageSize: 25 });
    const second = pageSyncReview(rows, { page: 1, pageSize: 25 });
    expect(first.pageSize).toBe(25);
    expect(first.total).toBe(30);
    expect(first.rows).toHaveLength(25);
    expect(second.rows).toHaveLength(5);
    const firstNos = new Set(first.rows.map((row) => row.noPesanan));
    expect(second.rows.every((row) => !firstNos.has(row.noPesanan))).toBe(true);
    expect(pageSyncReview(rows, { page: 0, pageSize: 25, reason: "Gagal sync" }).total).toBe(0);
    expect(pageSyncReview(rows, { page: 0, pageSize: 25, reason: "Belum pernah sync" }).total).toBe(30);
  });

  it("walks a full export in the page size the database returns", () => {
    expect(syncExportPageSize(200)).toBe(200);
    expect(syncExportPageSize(0)).toBe(200);
    expect(syncExportRestPages(15525, 200)).toHaveLength(77);
    expect(syncExportRestPages(15525, 200)[0]).toBe(1);
    expect(syncExportRestPages(25, 200)).toEqual([]);
    expect(syncQueueEmptyText({ failed: true, filtered: false })).toBe("Gagal memuat data pesanan.");
    expect(syncQueueEmptyText({ failed: false, filtered: true })).toBe("Tidak ada pesanan untuk filter ini.");
    expect(syncQueueEmptyText({ failed: false, filtered: false })).toBe("Semua pesanan sudah tersinkron ke Accurate.");
    expect(syncLogEmptyText(true)).toBe("Gagal memuat log sinkron.");
    expect(syncLogEmptyText(false)).toBe("Belum ada log.");
  });

  it("uses the same sort keys as the SQL-shaped reason, action, and tutup buku", () => {
    const synced = version({ id: "v0", isCurrent: false, contentUpdatedAt: "2026-11-01T00:00:00.000Z" });
    const rows: QueueSnapshot[] = [
      snapshot(),
      snapshot({ current: version({ dataStatus: "deleted" }) }),
      snapshot({ current: version({ source: "manual_delete" }) }),
      snapshot({
        current: version({ contentUpdatedAt: "2026-11-02T00:00:00.000Z" }),
        synced,
        syncedAt: "2026-11-03T00:00:00.000Z",
      }),
      snapshot({
        current: version({ contentUpdatedAt: "2026-11-04T00:00:00.000Z", lines: [line({ qty: 9 })], qty: 9, revenue: 9000 }),
        synced,
        syncedAt: "2026-11-03T00:00:00.000Z",
        accurateNumber: "INV-1",
      }),
      snapshot({
        current: version({ status: "RETURNED", contentUpdatedAt: "2026-11-04T00:00:00.000Z", day: "2026-09-01" }),
        synced,
        syncedAt: "2026-11-03T00:00:00.000Z",
        accurateNumber: "INV-2",
        ppnReportDate: "2026-09-30",
      }),
      snapshot({
        current: version({ status: "CANCELED", contentUpdatedAt: "2026-11-04T00:00:00.000Z", day: "2026-09-01" }),
        synced,
        syncedAt: "2026-11-03T00:00:00.000Z",
        accurateNumber: "INV-3",
        ppnReportDate: "2026-09-30",
      }),
      snapshot({
        batchItems: [{ versionId: "v1", at: "2026-11-16T01:00:00.000Z", status: "gagal", error: "Pelanggan tidak ada" }],
      }),
      snapshot({
        current: version({ lossSibling: true, channel: "Internal", storeName: "Barang Hilang" }),
      }),
      snapshot({ syncedAt: null, current: version({ revenue: Number.NaN }) }),
    ];
    for (const row of rows) {
      const pageKey = queueSortInput(row, "page");
      const sqlKey = queueSortInput(row, "sql");
      expect(sqlKey).toEqual(pageKey);
      if (!pageKey || !sqlKey) continue;
      for (const column of SYNC_COLUMNS) {
        expect(syncSortKey(sqlKey, column.id)).toEqual(syncSortKey(pageKey, column.id));
      }
    }
    expect(parseSyncSort("nope")).toEqual({ field: "day", desc: true });
    expect(normalizeSyncSort("  -store ")).toBe("-store");
    expect(toggleSyncSort("", "day")).toBe("day");
    expect(toggleSyncSort("day", "day")).toBe("");
    expect(toggleSyncSort("", "revenue")).toBe("-revenue");
    expect(toggleSyncSort("-revenue", "revenue")).toBe("revenue");
    expect(toggleSyncSort("", "updatedAt")).toBe("updatedAt");
    expect(toggleSyncSort("updatedAt", "updatedAt")).toBe("-updatedAt");
  });

  it("sorts every column, keeps nulls last, and breaks ties on no pesanan", () => {
    const ppn = "2026-09-30";
    const rows = [
      sortRow({ noPesanan: "SO-B", day: "2026-11-02", storeName: "Toko B", channel: "Shopee", status: "SHIPPED", revenue: 5, contentUpdatedAt: "2026-12-02T00:00:00.000Z" }),
      sortRow({ noPesanan: "SO-A", day: "2026-11-01", storeName: "Toko A", channel: "Blibli", status: "COMPLETED", revenue: 1, contentUpdatedAt: "2026-12-01T00:00:00.000Z" }),
      sortRow({ noPesanan: "SO-C", day: "", storeName: "", channel: "", status: "", revenue: null, contentUpdatedAt: null }),
      sortRow({ noPesanan: "SO-D", day: "2026-09-01", storeName: "Toko A", channel: "Shopee", status: "COMPLETED", revenue: 5, contentUpdatedAt: "2026-12-03T00:00:00.000Z" }, { baseline: true, syncedAt: "2026-11-01T00:00:00.000Z" }),
      sortRow({ noPesanan: "SO-E", day: "2026-11-03", storeName: "Toko C", channel: "Tokopedia", status: "PAID", revenue: 9, contentUpdatedAt: "2026-12-04T00:00:00.000Z" }, { error: "gagal", syncedAt: "2026-11-20T00:00:00.000Z" }),
    ];
    const expectOrder = (sort: string, nos: string[]) => {
      expect(pageSyncReview(rows, { page: 0, pageSize: 10, sort }, ppn).rows.map((row) => row.noPesanan)).toEqual(nos);
    };
    expectOrder("noPesanan", ["SO-A", "SO-B", "SO-C", "SO-D", "SO-E"]);
    expectOrder("-noPesanan", ["SO-E", "SO-D", "SO-C", "SO-B", "SO-A"]);
    expectOrder("day", ["SO-D", "SO-A", "SO-B", "SO-E", "SO-C"]);
    expectOrder("-day", ["SO-E", "SO-B", "SO-A", "SO-D", "SO-C"]);
    expectOrder("", ["SO-E", "SO-B", "SO-A", "SO-D", "SO-C"]);
    expectOrder("store", ["SO-A", "SO-D", "SO-B", "SO-E", "SO-C"]);
    expectOrder("-store", ["SO-E", "SO-B", "SO-A", "SO-D", "SO-C"]);
    expectOrder("channel", ["SO-A", "SO-B", "SO-D", "SO-E", "SO-C"]);
    expectOrder("-channel", ["SO-E", "SO-B", "SO-D", "SO-A", "SO-C"]);
    expectOrder("status", ["SO-A", "SO-D", "SO-E", "SO-B", "SO-C"]);
    expectOrder("-status", ["SO-B", "SO-E", "SO-A", "SO-D", "SO-C"]);
    expectOrder("revenue", ["SO-A", "SO-B", "SO-D", "SO-E", "SO-C"]);
    expectOrder("-revenue", ["SO-E", "SO-B", "SO-D", "SO-A", "SO-C"]);
    expectOrder("updatedAt", ["SO-A", "SO-B", "SO-D", "SO-E", "SO-C"]);
    expectOrder("-updatedAt", ["SO-E", "SO-D", "SO-B", "SO-A", "SO-C"]);
    expectOrder("syncedAt", ["SO-D", "SO-E", "SO-A", "SO-B", "SO-C"]);
    expectOrder("-syncedAt", ["SO-E", "SO-D", "SO-A", "SO-B", "SO-C"]);
    expectOrder("closed", ["SO-A", "SO-B", "SO-C", "SO-E", "SO-D"]);
    expectOrder("-closed", ["SO-D", "SO-A", "SO-B", "SO-C", "SO-E"]);
    expectOrder("reason", ["SO-A", "SO-B", "SO-C", "SO-D", "SO-E"]);
    expectOrder("-reason", ["SO-E", "SO-D", "SO-A", "SO-B", "SO-C"]);
    expectOrder("action", ["SO-A", "SO-B", "SO-C", "SO-E", "SO-D"]);
    expectOrder("-action", ["SO-D", "SO-A", "SO-B", "SO-C", "SO-E"]);
  });

  it("keeps page 2 in the same order and sorts only the filtered rows", () => {
    const rows = Array.from({ length: 12 }, (_, index) => sortRow({
      noPesanan: `SO-${String(index).padStart(2, "0")}`,
      day: `2026-11-${String((index % 9) + 1).padStart(2, "0")}`,
      storeName: index % 2 ? "Toko A" : "Toko B",
      revenue: index,
    }));
    const full = pageSyncReview(rows, { page: 0, pageSize: 25, sort: "noPesanan" }).rows.map((row) => row.noPesanan);
    const first = pageSyncReview(rows, { page: 0, pageSize: 10, sort: "noPesanan" }).rows.map((row) => row.noPesanan);
    const second = pageSyncReview(rows, { page: 1, pageSize: 10, sort: "noPesanan" }).rows.map((row) => row.noPesanan);
    expect([...first, ...second]).toEqual(full);
    expect(first).toHaveLength(10);
    expect(second).toEqual(["SO-10", "SO-11"]);
    const filtered = pageSyncReview(rows, { page: 0, pageSize: 25, store: "Toko A", sort: "-revenue" });
    expect(filtered.rows.every((row) => row.current.storeName === "Toko A")).toBe(true);
    expect(filtered.total).toBe(6);
    const revenue = filtered.rows.map((row) => row.current.revenue ?? 0);
    expect(revenue).toEqual([...revenue].sort((a, b) => b - a));
    const tied = [
      sortRow({ noPesanan: "SO-B", day: "2026-11-02", revenue: 10 }),
      sortRow({ noPesanan: "SO-A", day: "2026-11-02", revenue: 10 }),
    ];
    expect(pageSyncReview(tied, { page: 0, pageSize: 10, sort: "revenue" }).rows.map((row) => row.noPesanan)).toEqual(["SO-A", "SO-B"]);
    expect(pageSyncReview(tied, { page: 0, pageSize: 10, sort: "-revenue" }).rows.map((row) => row.noPesanan)).toEqual(["SO-A", "SO-B"]);
    expect(pageSyncReview(tied, { page: 0, pageSize: 10, sort: "not-a-column" }).rows.map((row) => row.noPesanan)).toEqual(["SO-A", "SO-B"]);
  });
});

function sortRow(patch: Partial<OrderVersion> & { revenue?: number | null }, extra: { baseline?: boolean; syncedAt?: string | null; error?: string | null } = {}) {
  const current = version({
    contentUpdatedAt: "2026-12-01T00:00:00.000Z",
    ...patch,
    revenue: patch.revenue === null ? 0 : patch.revenue,
  });
  if (patch.revenue === null) (current as { revenue: number | null }).revenue = null;
  if (patch.contentUpdatedAt === null) current.contentUpdatedAt = null;
  const synced = extra.baseline
    ? version({ id: `${current.id}-old`, isCurrent: false, noPesanan: current.noPesanan, qty: current.qty + 1, lines: [line({ qty: current.qty + 1 })] })
    : null;
  const state = extra.syncedAt || extra.baseline
    ? {
      noPesanan: current.noPesanan,
      lastSyncedVersionId: synced?.id ?? null,
      accurateId: null,
      accurateNumber: extra.baseline ? "INV" : null,
      lastSyncStatus: null,
      decision: null,
      decisionVersionId: null,
      updatedAt: current.createdAt,
      syncedAt: extra.syncedAt ?? null,
    }
    : null;
  const row = reviewRow(current, synced, state);
  if (!row) throw new Error(`expected a review row for ${current.noPesanan}`);
  if (extra.error) row.lastSyncError = extra.error;
  return row;
}

function reviewOnly(index: number) {
  const current = version({
    id: `v-${index}`,
    noPesanan: `SO-${String(index).padStart(2, "0")}`,
    day: `2026-11-${String((index % 28) + 1).padStart(2, "0")}`,
    storeName: index % 2 ? "Toko A" : "Toko B",
    channel: index % 2 ? "Shopee" : "Tokopedia",
  });
  const row = reviewRow(current, null, null);
  if (!row) throw new Error("expected a review row");
  return row;
}
