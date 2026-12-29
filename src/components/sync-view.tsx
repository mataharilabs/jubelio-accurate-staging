"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActionButton, reported, reportedOk, TableShell } from "@/components/ui/feedback";
import { ActionMenu } from "@/components/ui/action-menu";
import { Pager, usePageSize } from "@/components/ui/pager";
import { api } from "@/lib/api-client";
import type { AppMeta, SyncReviewRow } from "@/lib/db/types";
import type { SyncReviewPage } from "@/lib/db/store";
import { invoiceTotals } from "@/lib/accurate/invoice";
import { accurateIntent, RETURN_CASE_LABELS, RETURN_CASE_REQUIRED, returnCaseMissing, SYNC_FAILED_REASON, syncReason, type ReturnCase } from "@/lib/domain/phase3";
import { SYNC_COLUMNS, parseSyncSort, toggleSyncSort, type SyncSortField } from "@/lib/domain/sync-sort";
import { syncQueueEmptyText } from "@/lib/domain/sync-queue";
import { ignoreConfirmBody, ignoreConfirmNumbers, ignoreConfirmTitle, SYNC_LOG_PREVIEW, type SyncLogPage, type SyncLogRow } from "@/lib/domain/sync-log";
import { otherActiveJobCount, openJobsDropped } from "@/lib/sync-jobs/query";
import { enqueueMessage, newlyFinished, pollDelayMs, type SyncJobsResponse } from "@/lib/sync-jobs/view";
import { SyncJobsCard } from "@/components/sync-jobs-card";
import { SyncLogTable } from "@/components/sync-log-table";
import { rp } from "@/lib/format";
import { defaultLast30Days, looksLikeOrderNo } from "@/lib/list-page";

type SyncMeta = AppMeta & { salesPush?: boolean; accurateDatabaseId?: string };
type QueueItem = { row: SyncReviewRow; intent: ReturnType<typeof accurateIntent>; why: string };

const REASONS = ["Belum pernah sync", "Gagal sync", "Data berubah", "Status jadi RETURNED", "Status jadi CANCELED"];
const ACTIONS = [
  "Buat penjualan",
  "Buat penjualan (Barang Hilang)",
  "Ubah penjualan",
  "Hapus penjualan",
  "Buat Retur penjualan",
  "Tidak diproses otomatis",
];

type SyncResultItem = { noPesanan: string; status: "berhasil" | "gagal"; action: string; error: string | null; note?: string | null };

function isVoidLabel(label: string): boolean {
  return label === "Hapus penjualan" || label === "Buat Retur penjualan";
}

function needsCase(item: QueueItem): boolean {
  return isVoidLabel(item.intent.label) && returnCaseMissing({ status: item.row.current.status, returnCase: item.row.current.returnCase });
}

function canSync(item: QueueItem): boolean {
  return !item.intent.block && !item.intent.label.startsWith("Tidak dikirim") && !needsCase(item);
}

/** Result line after a batch: berhasil, hapus, tidak ada faktur, retur, gagal. */
export function syncResultText(items: SyncResultItem[]): string {
  const ok = items.filter((item) => item.status === "berhasil");
  const failed = items.filter((item) => item.status === "gagal");
  const missing = ok.filter((item) => item.note === "Tidak ada faktur di Accurate").length;
  const deleted = ok.filter((item) => item.action === "delete" && item.note !== "Tidak ada faktur di Accurate").length;
  const returns = ok.filter((item) => (item.note ?? "").startsWith("Retur Penjualan")).length;
  const parts = [`Sync selesai: ${ok.length} berhasil`];
  if (deleted) parts.push(`${deleted} faktur dihapus`);
  if (returns) parts.push(`${returns} Retur Penjualan`);
  if (missing) parts.push(`${missing} tidak ada faktur di Accurate`);
  if (failed.length) parts.push(`${failed.length} gagal (lihat kolom Alasan per pesanan)`);
  return `${parts.join(", ")}.`;
}

function VoidSummary({ items }: { items: QueueItem[] }) {
  const deletes = items.filter((item) => item.intent.label === "Hapus penjualan");
  const returns = items.filter((item) => item.intent.label === "Buat Retur penjualan");
  if (!deletes.length && !returns.length) return null;
  const sum = (rows: QueueItem[]) => rows.reduce((total, item) => total + (item.row.current.revenue ?? 0), 0);
  const table = (title: string, rows: QueueItem[]) => rows.length ? (
    <div className="mt">
      <div className="small"><b>{title}: {rows.length} pesanan</b> · nilai {rp(sum(rows))}</div>
      <div className="tscroll" style={{ maxHeight: 180 }}>
        <table className="small">
          <thead><tr><th>No pesanan</th><th>Status</th><th>Tgl</th><th className="n">Nilai</th></tr></thead>
          <tbody>
            {rows.map((item) => (
              <tr key={item.row.noPesanan}>
                <td>{item.row.noPesanan}</td>
                <td>{item.row.current.status}{item.row.current.returnCase ? ` · Case ${item.row.current.returnCase}` : ""}</td>
                <td>{item.row.day}</td>
                <td className="n">{rp(item.row.current.revenue)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  ) : null;
  return (
    <div className="warnbox mt">
      <div><b>Ringkasan cancel/retur:</b> {deletes.length} faktur akan dihapus, {returns.length} Retur Penjualan akan dibuat.</div>
      <div className="small">Setiap faktur dibaca dulu di Accurate. Bila faktur tidak ada, pesanan ditandai &quot;Tidak ada faktur di Accurate&quot; tanpa perubahan apa pun. Bila Accurate menolak (misalnya faktur sudah ada pelunasan), error tampil per pesanan dan pesanan lain tetap diproses. Penghapusan faktur tidak bisa dibatalkan.</div>
      {table("Hapus faktur (belum tutup buku)", deletes)}
      {table("Buat Retur Penjualan (sudah tutup buku)", returns)}
    </div>
  );
}

function stamp(value?: string | null) {
  if (!value) return "—";
  return value.slice(0, 16).replace("T", " ");
}

function problem(reason: unknown): string {
  return reason instanceof Error ? reason.message : "Permintaan gagal.";
}

function queueItem(row: SyncReviewRow, ppn: string | null): QueueItem {
  const everSynced = Boolean(row.baseline || row.accurateNumber);
  return {
    row,
    intent: accurateIntent({
      status: row.current.status,
      everSynced,
      orderDay: row.day,
      ppnReportDate: ppn,
      lossSibling: Boolean(row.current.lossSibling),
    }),
    why: syncReason(row.category, everSynced, Boolean(row.lastSyncError)),
  };
}

function InvoicePreview({ rows }: { rows: { noPesanan: string; total: number }[] }) {
  if (!rows.length) return null;
  return (
    <div className="mt">
      <div className="small"><b>Pratinjau faktur</b></div>
      <div className="small mut">Nomor faktur sama dengan nomor pesanan. Total sudah termasuk PPN 11%. Accurate memecah DPP dan PPN di dalam faktur, dan total faktur tetap sama dengan total pesanan.</div>
      <div className="tscroll" style={{ maxHeight: 200 }}>
        <table className="small">
          <thead><tr><th>No faktur</th><th className="n">Total termasuk PPN</th></tr></thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.noPesanan}>
                <td>{row.noPesanan}</td>
                <td className="n">{rp(row.total)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function SyncView() {
  const [meta, setMeta] = useState<SyncMeta | null>(null);
  const [rows, setRows] = useState<SyncReviewRow[]>([]);
  const [total, setTotal] = useState(0);
  const [stores, setStores] = useState<string[]>([]);
  const [channels, setChannels] = useState<string[]>([]);
  const [log, setLog] = useState<SyncLogRow[]>([]);
  const [lastSync, setLastSync] = useState<SyncLogPage["lastSync"]>(null);
  const [q, setQ] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  const initialRange = defaultLast30Days();
  const [from, setFrom] = useState(initialRange.from);
  const [to, setTo] = useState(initialRange.to);
  const [allPeriod, setAllPeriod] = useState(false);
  const [store, setStore] = useState("");
  const [channel, setChannel] = useState("");
  const [reason, setReason] = useState("");
  const [action, setAction] = useState("");
  const [sort, setSort] = useState("");
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize, hydrated] = usePageSize("sync-queue", 25);
  const [loading, setLoading] = useState(true);
  const [alias, setAlias] = useState("");
  const [selected, setSelected] = useState<Map<string, QueueItem>>(new Map());
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [jobs, setJobs] = useState<SyncJobsResponse>({ jobs: [], items: [], openNos: [] });
  const [jobsFailed, setJobsFailed] = useState<string | null>(null);
  const [jobsTick, setJobsTick] = useState(0);
  const [clock, setClock] = useState(() => Date.now());
  const [reviewFailed, setReviewFailed] = useState(false);
  const [logFailed, setLogFailed] = useState(false);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [confirm, setConfirm] = useState<string[] | null>(null);
  const [ignoreAsk, setIgnoreAsk] = useState<string[] | null>(null);
  const requestRef = useRef(0);
  const metaRef = useRef<SyncMeta | null>(null);
  const loadRef = useRef<(opts?: { keepError?: boolean }) => Promise<void>>(async () => undefined);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQ(q), 300);
    return () => clearTimeout(timer);
  }, [q]);

  const load = useCallback(async (opts?: { keepError?: boolean }) => {
    const id = ++requestRef.current;
    setLoading(true);
    const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
    if (debouncedQ) params.set("q", debouncedQ);
    if (allPeriod || looksLikeOrderNo(debouncedQ)) params.set("period", "all");
    else {
      if (from) params.set("from", from);
      if (to) params.set("to", to);
    }
    if (store) params.set("store", store);
    if (channel) params.set("channel", channel);
    if (reason) params.set("reason", reason);
    if (action) params.set("action", action);
    if (sort) params.set("sort", sort);
    try {
      const [metaResult, reviewResult, historyResult] = await Promise.allSettled([
        api<SyncMeta>("/api/meta"),
        api<SyncReviewPage>(`/api/sync/review?${params}`),
        api<SyncLogPage>(`/api/sync/log?limit=${SYNC_LOG_PREVIEW}`),
      ]);
      if (id !== requestRef.current) return;
      if (metaResult.status === "fulfilled") setMeta(metaResult.value);
      if (historyResult.status === "fulfilled") {
        setLog(historyResult.value.log ?? []);
        setLastSync(historyResult.value.lastSync ?? null);
        setLogFailed(false);
      } else {
        setLog([]);
        setLastSync(null);
        setLogFailed(true);
      }
      const ppn = (metaResult.status === "fulfilled" ? metaResult.value.ppnReportDate : metaRef.current?.ppnReportDate) || null;
      if (reviewResult.status === "fulfilled") {
        setReviewFailed(false);
        setRows(reviewResult.value.rows);
        setTotal(reviewResult.value.total);
        setStores(reviewResult.value.facets?.stores ?? []);
        setChannels(reviewResult.value.facets?.channels ?? []);
        const fresh = new Map(reviewResult.value.rows.map((row) => [row.noPesanan, queueItem(row, ppn)] as const));
        setSelected((current) => {
          if (!current.size) return current;
          const next = new Map<string, QueueItem>();
          for (const [no, item] of current) next.set(no, fresh.get(no) ?? queueItem(item.row, ppn));
          return next;
        });
      } else {
        setReviewFailed(true);
        setRows([]);
        setTotal(0);
      }
      const problems = [
        reviewResult.status === "rejected" ? problem(reviewResult.reason) : "",
        metaResult.status === "rejected" ? problem(metaResult.reason) : "",
        historyResult.status === "rejected" ? problem(historyResult.reason) : "",
      ].filter(Boolean);
      if (problems.length) setError(problems.join(" "));
      else if (!opts?.keepError) setError(null);
    } finally {
      if (id === requestRef.current) setLoading(false);
    }
  }, [action, allPeriod, channel, debouncedQ, from, page, pageSize, reason, sort, store, to]);

  metaRef.current = meta;
  loadRef.current = load;

  useEffect(() => {
    if (!hydrated) return;
    load().catch((err: Error) => setError(err.message));
  }, [hydrated, load]);

  // AJ-43: background job status. Fast poll while a job is open; reload the queue when one finishes.
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let previous: SyncJobsResponse["jobs"] = [];
    let previousOpen = 0;
    const poll = async () => {
      try {
        const next = await api<SyncJobsResponse>("/api/sync/jobs?limit=1");
        if (cancelled) return;
        setJobs(next);
        setJobsFailed(null);
        setClock(next.serverTime ? Date.parse(next.serverTime) : Date.now());
        const openCount = next.openCount ?? next.jobs.filter((job) => job.status === "queued" || job.status === "running").length;
        if (newlyFinished(previous, next.jobs).length || openJobsDropped(previousOpen, openCount)) loadRef.current({ keepError: true }).catch(() => undefined);
        previous = next.jobs;
        previousOpen = openCount;
        timer = setTimeout(poll, pollDelayMs(next.jobs, next.openCount));
      } catch (err) {
        if (cancelled) return;
        setJobsFailed(problem(err));
        timer = setTimeout(poll, 30_000);
      }
    };
    poll();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [jobsTick]);

  useEffect(() => {
    const pages = Math.max(1, Math.ceil(total / Math.max(pageSize, 1)) || 1);
    if (page > pages - 1) setPage(pages - 1);
  }, [page, pageSize, total]);

  const ppn = meta?.ppnReportDate || null;
  const described = useMemo(() => rows.map((row) => queueItem(row, ppn)), [rows, ppn]);
  const parsedSort = parseSyncSort(sort);

  function onSort(field: SyncSortField) {
    setSort((current) => toggleSyncSort(current, field));
    setPage(0);
  }

  const chosen = [...selected.values()];
  const queuedNos = useMemo(() => new Set(jobs.openNos), [jobs.openNos]);
  const syncable = chosen.filter((item) => canSync(item) && !queuedNos.has(item.row.noPesanan));
  const waitingCase = chosen.filter(needsCase).length;
  const salesPush = meta?.salesPush === true;
  const databaseId = meta?.accurateDatabaseId ?? "";
  const databaseLabel = alias && databaseId ? `${alias} (${databaseId})` : databaseId;
  useEffect(() => {
    if (!salesPush || !databaseId) return;
    api<{ databases: { id: string; alias: string }[] }>("/api/accurate/databases")
      .then((result) => setAlias(result.databases.find((item) => item.id === databaseId)?.alias ?? ""))
      .catch(() => setAlias(""));
  }, [salesPush, databaseId]);
  const lastLabel = lastSync ? `${stamp(lastSync.at)} oleh ${lastSync.actor || "sistem"}` : "belum pernah";
  const otherActive = otherActiveJobCount(jobs.openCount ?? 0, jobs.jobs);
  const pageNos = described.map((item) => item.row.noPesanan);
  const allOnPage = pageNos.length > 0 && pageNos.every((no) => selected.has(no));
  const storeOptions = store && !stores.includes(store) ? [store, ...stores] : stores;
  const channelOptions = channel && !channels.includes(channel) ? [channel, ...channels] : channels;

  function clearFilters() {
    setPage(0);
    setSelected(new Map());
  }

  function detailsFor(nos: string[]): QueueItem[] {
    const byNo = new Map(selected);
    for (const item of described) byNo.set(item.row.noPesanan, item);
    return nos.flatMap((no) => {
      const item = byNo.get(no);
      return item ? [item] : [];
    });
  }

  async function ignore(nos: string[]) {
    setBusy(true);
    setError(null);
    try {
      for (const noPesanan of nos) {
        await api("/api/sync/decision", { method: "POST", body: JSON.stringify({ noPesanan, decision: "ignored" }) });
      }
      setMessage(reportedOk(`${nos.length} pesanan diabaikan. Tgl Synced diisi dan pesanan keluar dari antrean.`));
      setSelected(new Map());
      setConfirm(null);
      setIgnoreAsk(null);
      await loadRef.current();
    } catch (err) {
      setError(reported(err, "Gagal mengabaikan."));
    } finally {
      setBusy(false);
    }
  }

  async function chooseCase(noPesanan: string, value: string) {
    const returnCase = Number(value) as ReturnCase;
    if (returnCase !== 1 && returnCase !== 2 && returnCase !== 3) return;
    setBusy(true);
    setError(null);
    try {
      await api("/api/orders/return", { method: "POST", body: JSON.stringify({ noPesanan, status: "RETURNED", returnCase }) });
      setMessage(reportedOk(`Retur Case ${returnCase} disimpan untuk ${noPesanan}.`));
      await loadRef.current();
    } catch (err) {
      setError(reported(err, "Gagal menyimpan Retur Case."));
    } finally {
      setBusy(false);
    }
  }

  async function syncNow(nos: string[]) {
    setBusy(true);
    setError(null);
    try {
      const hasVoid = detailsFor(nos).some((item) => isVoidLabel(item.intent.label));
      // AJ-43: queue a background job and return at once. The server keeps going without this page.
      const result = await api<{ jobId: string | null; accepted: string[]; alreadyQueued: string[]; notSent: string[] }>("/api/sync/execute", { method: "POST", body: JSON.stringify({ nos, confirmVoid: hasVoid }) });
      setMessage(reportedOk(enqueueMessage(result)));
      setConfirm(null);
      setSelected(new Map());
      setJobsTick((tick) => tick + 1);
    } catch (err) {
      setError(reported(err, "Sync gagal."));
      setConfirm(null);
      await loadRef.current({ keepError: true }).catch(() => undefined);
    } finally {
      setBusy(false);
    }
  }

  function toggle(no: string, on: boolean) {
    const item = described.find((entry) => entry.row.noPesanan === no);
    setSelected((current) => {
      const next = new Map(current);
      if (on && item) next.set(no, item);
      else next.delete(no);
      return next;
    });
  }

  function togglePage(on: boolean) {
    setSelected((current) => {
      const next = new Map(current);
      if (on) {
        for (const item of described) if (!queuedNos.has(item.row.noPesanan)) next.set(item.row.noPesanan, item);
      } else {
        for (const no of pageNos) next.delete(no);
      }
      return next;
    });
  }

  return (
    <div>
      <div className="pagehead">
        <div className="desc">Hanya pesanan yang <b>Tgl Updated lebih baru dari Tgl Synced</b> (atau belum pernah sync), dan bukan Dihapus. Setelah Sync atau Abaikan, pesanan hilang dari daftar. Tutup buku mengikuti tanggal lapor PPN terakhir{ppn ? <> (<b>{ppn}</b>)</> : null}.</div>
        <div className="actions">
          <span className="small mut">Terakhir sync: <b>{lastLabel}</b></span>
          <button className="btn pri" disabled={!syncable.length || busy} title={waitingCase ? `${waitingCase} retur belum punya Case dan tidak ikut.` : undefined} onClick={() => setConfirm(syncable.map((item) => item.row.noPesanan))}>Sync ke Accurate ({syncable.length})</button>
          <ActionMenu
            label="Aksi lain untuk pesanan terpilih"
            disabled={busy || !chosen.length}
            items={[{ label: `Abaikan Sync (${chosen.length})`, danger: true, disabled: !chosen.length, onSelect: () => setIgnoreAsk(chosen.map((item) => item.row.noPesanan)) }]}
          />
          <button className="btn" onClick={() => setRulesOpen(true)}>Aturan Accurate</button>
        </div>
      </div>
      {error ? <div className="warnbox" style={{ marginBottom: 12 }}>{error}</div> : null}
      <SyncJobsCard jobs={jobs.jobs} items={jobs.items} nowMs={clock} failed={jobsFailed} otherActive={otherActive} />
      {message ? <div className="note" style={{ marginBottom: 12 }}>{message}</div> : null}
      {!allPeriod && !looksLikeOrderNo(debouncedQ) ? <div className="note" style={{ marginBottom: 12 }}>Antrean menampilkan {from} s/d {to} (WIB). Pesanan lebih lama tetap ada: pilih Semua periode, atau cari nomor pesanannya.</div> : null}
      {meta && salesPush && databaseId ? <div className="note" style={{ marginBottom: 12 }}>Pengiriman penjualan aktif. Sync mengirim data ke Accurate, database <b>{databaseLabel}</b>.</div> : null}
      {meta && salesPush && !databaseId ? <div className="warnbox" style={{ marginBottom: 12 }}>Pengiriman penjualan aktif, tetapi ID database Accurate kosong. Isi database di Koneksi Accurate sebelum sync.</div> : null}
      {meta && !salesPush ? <div className="warnbox" style={{ marginBottom: 12 }}>Pengiriman jual, cancel, dan retur ke Accurate tetap ditahan sampai <b>ACCURATE_SALES_PUSH=enabled</b>. Tombol Sync tidak mengirim data selama guard itu mati.</div> : null}
      <div className="filterbar">
        <div className="f grow"><label>Cari</label><input value={q} placeholder="No pesanan, pelanggan…" onChange={(event) => { setQ(event.target.value); clearFilters(); }} /></div>
        <div className="f"><label>Dari</label><input type="date" value={from} onChange={(event) => { setFrom(event.target.value); clearFilters(); }} /></div>
        <div className="f"><label>Sampai</label><input type="date" value={to} onChange={(event) => { setTo(event.target.value); clearFilters(); }} /></div>
        <div className="f"><label>&nbsp;</label><button type="button" className={`tog ${allPeriod ? "on" : ""}`} onClick={() => { setAllPeriod((value) => !value); clearFilters(); }}><i /><b>Semua periode</b></button></div>
        <div className="f"><label>Toko</label><select value={store} onChange={(event) => { setStore(event.target.value); clearFilters(); }}><option value="">Semua</option>{storeOptions.map((item) => <option key={item}>{item}</option>)}</select></div>
        <div className="f"><label>Channel</label><select value={channel} onChange={(event) => { setChannel(event.target.value); clearFilters(); }}><option value="">Semua</option>{channelOptions.map((item) => <option key={item}>{item}</option>)}</select></div>
        <div className="f"><label>Alasan</label><select value={reason} onChange={(event) => { setReason(event.target.value); clearFilters(); }}><option value="">Semua</option>{REASONS.map((item) => <option key={item}>{item}</option>)}</select></div>
        <div className="f"><label>Tindakan di Accurate</label><select value={action} onChange={(event) => { setAction(event.target.value); clearFilters(); }}><option value="">Semua</option>{ACTIONS.map((item) => <option key={item}>{item}</option>)}</select></div>
      </div>
      <TableShell loading={loading}>
        <div className="tscroll">
          <table className="cards small sync-queue">
            <thead>
              <tr>
                <th><input type="checkbox" aria-label="Pilih semua di halaman ini" checked={allOnPage} disabled={!pageNos.length} onChange={(event) => togglePage(event.target.checked)} /></th>
                {SYNC_COLUMNS.map((column) => {
                  const active = parsedSort.field === column.id;
                  return (
                    <th key={column.id} className={column.numeric ? "n" : undefined}>
                      <button type="button" className="btn sm" onClick={() => onSort(column.id)}>
                        {column.label}{active ? (parsedSort.desc ? " ↓" : " ↑") : ""}
                      </button>
                    </th>
                  );
                })}
                <th></th>
              </tr>
            </thead>
            <tbody>
              {described.map(({ row, intent, why }) => {
                const closed = row.day && ppn ? row.day <= ppn : false;
                return (
                  <tr key={row.noPesanan} className={selected.has(row.noPesanan) ? "sel" : ""}>
                    <td><input type="checkbox" checked={selected.has(row.noPesanan)} disabled={queuedNos.has(row.noPesanan)} title={queuedNos.has(row.noPesanan) ? "Sudah ada di job sync yang berjalan" : undefined} onChange={(event) => toggle(row.noPesanan, event.target.checked)} /></td>
                    <td data-label="No Pesanan"><b>{row.noPesanan}</b>{queuedNos.has(row.noPesanan) ? <div><span className="pill p-info">Dalam job sync</span></div> : null}{row.current.lossSibling ? <div><span className="pill p-pur">-R · Barang Hilang</span></div> : null}<div className="mut">{row.current.customerName}</div></td>
                    <td data-label="Tgl">{row.day}</td>
                    <td data-label="Toko">{row.current.storeName}</td>
                    <td data-label="Channel">{row.current.channel}</td>
                    <td data-label="Status">
                      {row.current.status}
                      {row.current.status.trim().toUpperCase() === "RETURNED" ? (
                        <div>
                          <select className={row.current.returnCase ? "small" : "small warn"} aria-label={`Retur Case ${row.noPesanan}`} value={row.current.returnCase ? String(row.current.returnCase) : ""} disabled={busy} onChange={(event) => { chooseCase(row.noPesanan, event.target.value).catch(() => undefined); }}>
                            <option value="" disabled>Pilih Case…</option>
                            {([1, 2, 3] as const).map((value) => <option key={value} value={value}>{RETURN_CASE_LABELS[value]}</option>)}
                          </select>
                          {!row.current.returnCase ? <div className="small" style={{ color: "var(--bad, #b42318)" }}>Wajib pilih Case sebelum sync</div> : null}
                        </div>
                      ) : null}
                    </td>
                    <td data-label="Revenue" className="n">{rp(row.current.revenue)}</td>
                    <td data-label="Alasan">
                      <span className={`pill ${why === SYNC_FAILED_REASON ? "p-bad" : "p-warn"}`} title={row.lastSyncError || undefined}>{why}</span>
                      {why === SYNC_FAILED_REASON && row.lastSyncError ? <div className="small" style={{ maxWidth: 280, whiteSpace: "normal" }} title={row.lastSyncError}>{row.lastSyncError}</div> : null}
                    </td>
                    <td data-label="Tutup buku">{closed ? <span className="pill p-gray">Sudah</span> : <span className="pill p-ok">Belum</span>}</td>
                    <td data-label="Tindakan"><span className={`pill ${intent.block ? "p-gray" : intent.label.startsWith("Hapus") ? "p-bad" : intent.label.startsWith("Buat Retur") || intent.label.startsWith("Ubah") ? "p-warn" : "p-info"}`}>{intent.label}</span></td>
                    <td data-label="Updated">{stamp(row.current.contentUpdatedAt)}</td>
                    <td data-label="Synced">{stamp(row.syncedAt)}</td>
                    <td className="nowrap" data-label="Aksi">
                      <span className="row-actions">
                        <button className="btn sm pri" disabled={busy || queuedNos.has(row.noPesanan) || !canSync({ row, intent, why })} title={intent.block ? "Sudah tutup buku — hanya Abaikan" : needsCase({ row, intent, why }) ? RETURN_CASE_REQUIRED : intent.label.startsWith("Tidak dikirim") ? "Tidak dikirim. Gunakan Abaikan." : "Sync"} onClick={() => setConfirm([row.noPesanan])}>Sync</button>
                        <ActionMenu
                          compact
                          label={`Aksi lain untuk ${row.noPesanan}`}
                          disabled={busy}
                          items={[{ label: "Abaikan", danger: true, onSelect: () => setIgnoreAsk([row.noPesanan]) }]}
                        />
                      </span>
                    </td>
                  </tr>
                );
              })}
              {!loading && !described.length ? (
                <tr>
                  <td colSpan={13} className="empty">
                    {syncQueueEmptyText({ failed: reviewFailed, filtered: Boolean(q || from || to || store || channel || reason || action) })}
                    {reviewFailed ? <button type="button" className="btn sm" style={{ marginLeft: 8 }} onClick={() => { loadRef.current().catch((err: Error) => setError(err.message)); }}>Coba lagi</button> : null}
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
        <Pager page={page} pageSize={pageSize} total={total} shown={described.length} onPage={setPage} onPageSize={(size) => { setPageSize(size); setPage(0); }} />
      </TableShell>
      <div className="tablecard mt">
        <div className="th3">
          <b>Log sinkron</b>
          <span className="small mut">lima terakhir · setiap Sync dan Abaikan dicatat siapa dan kapan</span>
          <Link className="more-link" href="/sync/log">Lihat semua log</Link>
        </div>
        <SyncLogTable rows={log} loading={loading} failed={logFailed} onRetry={() => { loadRef.current().catch((err: Error) => setError(err.message)); }} />
      </div>
      {ignoreAsk ? (
        <div className="modal-bg on" onClick={(event) => { if (event.target === event.currentTarget) setIgnoreAsk(null); }}>
          <div className="modal">
            <h2>{ignoreConfirmTitle(ignoreAsk)}</h2>
            <div className="warnbox mt">{ignoreConfirmBody()}</div>
            <div className="small mt"><b>Nomor pesanan:</b> {ignoreConfirmNumbers(ignoreAsk)}</div>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 14 }}>
              <button className="btn" onClick={() => setIgnoreAsk(null)}>Batal</button>
              <ActionButton className="btn danger" disabled={busy} onClick={() => ignore(ignoreAsk)}>Ya, abaikan</ActionButton>
            </div>
          </div>
        </div>
      ) : null}
      {confirm ? (
        <div className="modal-bg on" onClick={(event) => { if (event.target === event.currentTarget) setConfirm(null); }}>
          <div className="modal">
            <h2>Sync {confirm.length} pesanan ke Accurate?</h2>
            {!meta ? <div className="small mut">Memeriksa status pengiriman…</div> : null}
            {meta && salesPush && databaseId ? <div className="note mt">Data AKAN dikirim ke Accurate (database {databaseLabel}). Cancel yang sudah tutup buku dan retur tanpa Case tidak masuk tombol ini.</div> : null}
            {meta && salesPush && !databaseId ? <div className="warnbox mt">ID database Accurate kosong. Sync ditahan sampai database diisi di Koneksi Accurate.</div> : null}
            {meta && !salesPush ? <div className="small mut">Tidak ada data yang dikirim selama ACCURATE_SALES_PUSH belum enabled. Cancel yang sudah tutup buku tidak masuk tombol ini.</div> : null}
            {meta && !salesPush ? <div className="warnbox mt">Guard penjualan masih aktif. Accurate production tidak menerima penjualan, cancel, atau retur dari tombol ini.</div> : null}
            <VoidSummary items={detailsFor(confirm)} />
            <InvoicePreview rows={detailsFor(confirm).filter((item) => !isVoidLabel(item.intent.label)).map((item) => ({
              noPesanan: item.row.noPesanan,
              total: invoiceTotals(item.row.current).net,
            }))} />
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 14 }}>
              <button className="btn" onClick={() => setConfirm(null)}>Batal</button>
              <ActionButton className="btn pri" disabled={busy || (salesPush && !databaseId)} onClick={() => syncNow(confirm)}>{(() => {
                const items = detailsFor(confirm);
                const deletes = items.filter((item) => item.intent.label === "Hapus penjualan").length;
                const returns = items.filter((item) => item.intent.label === "Buat Retur penjualan").length;
                return deletes || returns ? `Ya, proses (${deletes} hapus faktur, ${returns} retur)` : "Sync sekarang";
              })()}</ActionButton>
            </div>
          </div>
        </div>
      ) : null}
      {rulesOpen ? (
        <div className="modal-bg on" onClick={(event) => { if (event.target === event.currentTarget) setRulesOpen(false); }}>
          <div className="modal" style={{ width: 760 }}>
            <h2>Aturan ke Accurate · Cancel / Retur / Tutup buku</h2>
            <ol className="rules">
              <li>Cancel belum tutup buku: faktur di Accurate dihapus saat sync. Faktur dibaca dulu; bila tidak ada, pesanan ditandai &quot;Tidak ada faktur di Accurate&quot;. {salesPush ? "Pengiriman penjualan sedang aktif." : "Pengiriman masih ditahan guard."}</li>
              <li>Cancel sudah tutup buku: tidak diproses otomatis. Hanya Abaikan, lalu Finance menangani manual.</li>
              <li>Retur wajib memilih Case 1, 2, atau 3 di kolom Status sebelum sync. Harga web tetap. Belum tutup buku = faktur dihapus. Sudah tutup buku = dibuat Retur Penjualan (RJ-nomor pesanan) yang merujuk faktur asal, gudang Utama, cabang kosong.</li>
              <li>Retur Case 2 dan 3: pesanan asal diproses sama seperti Case 1. Pesanan -R dibuat admin di Jubelio (channel Internal, toko Barang Hilang, harga 0), lalu masuk lewat tarikan Jubelio dan sync sebagai penjualan biasa. Aplikasi tidak membuat pesanan -R.</li>
              <li>Sebelum menghapus faktur atau membuat retur, muncul ringkasan jumlah, nomor pesanan, dan nilai. Proses hanya jalan setelah dikonfirmasi. Bila Accurate menolak satu pesanan, error tampil per pesanan dan pesanan lain tetap diproses.</li>
            </ol>
            <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 12 }}><button className="btn pri" onClick={() => setRulesOpen(false)}>Mengerti</button></div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
