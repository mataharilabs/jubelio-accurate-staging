import { describe, expect, it } from "vitest";
import { ignoreConfirmBody, ignoreConfirmNumbers, ignoreConfirmTitle, pageSyncLog, parseSyncLogQuery, syncLogActionLabel, type SyncLogRow } from "@/lib/domain/sync-log";

const rows: SyncLogRow[] = [
  { at: "2026-12-23T07:00:00.000Z", actor: "a", action: "sync", noPesanan: "SO-5", note: "ok" },
  { at: "2026-12-22T07:00:00.000Z", actor: "a", action: "ignore", noPesanan: "SO-4", note: "Abaikan sync" },
  { at: "2026-12-21T07:00:00.000Z", actor: "a", action: "sync", noPesanan: "SO-3", note: "Gagal: pesan error yang panjang harus tetap utuh di halaman log." },
  { at: "2026-12-20T07:00:00.000Z", actor: "a", action: "blocked", noPesanan: "SO-2", note: "Ditahan" },
  { at: "2026-12-19T07:00:00.000Z", actor: "a", action: "sync", noPesanan: "SO-1", note: "ok" },
  { at: "2026-12-18T07:00:00.000Z", actor: "a", action: "sync", noPesanan: "SO-0", note: "ok" },
];

describe("sync log page", () => {
  it("previews five rows and paginates the rest with search", () => {
    expect(parseSyncLogQuery(new URLSearchParams("limit=5"))).toMatchObject({ preview: true, page: 0, pageSize: 5 });
    expect(parseSyncLogQuery(new URLSearchParams("page=1&pageSize=25&q=SO-1&action=sync"))).toMatchObject({ preview: false, page: 1, pageSize: 25, q: "SO-1", action: "sync" });
    expect(pageSyncLog(rows, { page: 0, pageSize: 5 }).log.map((row) => row.noPesanan)).toEqual(["SO-5", "SO-4", "SO-3", "SO-2", "SO-1"]);
    expect(pageSyncLog(rows, { page: 0, pageSize: 25, q: "so-3" }).log).toHaveLength(1);
    expect(pageSyncLog(rows, { page: 0, pageSize: 25, action: "ignore" }).total).toBe(1);
  });

  it("labels actions and writes an ignore confirmation with order numbers", () => {
    expect(syncLogActionLabel({ action: "ignore", note: "Abaikan sync" })).toBe("Abaikan Sync");
    expect(ignoreConfirmTitle(["SO-1"])).toBe("Abaikan pesanan SO-1?");
    expect(ignoreConfirmTitle(["SO-1", "SO-2"])).toBe("Abaikan 2 pesanan?");
    expect(ignoreConfirmNumbers(["SO-1", "SO-2"])).toBe("SO-1, SO-2");
    expect(ignoreConfirmBody()).toMatch(/tidak ada data yang dikirim ke Accurate/);
  });
});
