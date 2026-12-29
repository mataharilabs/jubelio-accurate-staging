"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Pager, usePageSize } from "@/components/ui/pager";
import { SyncLogTable } from "@/components/sync-log-table";
import { api } from "@/lib/api-client";
import type { SyncLogPage } from "@/lib/domain/sync-log";

function problem(reason: unknown): string {
  return reason instanceof Error ? reason.message : "Permintaan gagal.";
}

export function SyncLogListView() {
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize, hydrated] = usePageSize("sync-log-all", 25);
  const [q, setQ] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  const [action, setAction] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [data, setData] = useState<SyncLogPage>({ log: [], total: 0, page: 0, pageSize: 25, lastSync: null });
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQ(q), 300);
    return () => clearTimeout(timer);
  }, [q]);

  useEffect(() => {
    if (!hydrated) return;
    let cancelled = false;
    const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
    if (debouncedQ) params.set("q", debouncedQ);
    if (action) params.set("action", action);
    if (from) params.set("from", from);
    if (to) params.set("to", to);
    setLoading(true);
    api<SyncLogPage>(`/api/sync/log?${params}`)
      .then((next) => {
        if (cancelled) return;
        setData(next);
        setFailed(false);
        setError(null);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setData({ log: [], total: 0, page, pageSize, lastSync: null });
        setFailed(true);
        setError(problem(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, [action, debouncedQ, from, to, hydrated, page, pageSize]);

  useEffect(() => {
    const pages = Math.max(1, Math.ceil(data.total / Math.max(pageSize, 1)) || 1);
    if (page > pages - 1) setPage(pages - 1);
  }, [data.total, page, pageSize]);

  return (
    <div>
      <div className="pagehead">
        <div className="desc">Setiap Sync dan Abaikan dicatat siapa dan kapan. Pesan error ditampilkan utuh.</div>
        <div className="actions">
          <Link className="btn" href="/sync">Kembali ke Pesanan</Link>
        </div>
      </div>
      {error ? <div className="warnbox" style={{ marginBottom: 12 }}>{error}</div> : null}
      <div className="filterbar">
        <div className="f grow"><label>Cari nomor pesanan</label><input value={q} placeholder="No pesanan" onChange={(event) => { setQ(event.target.value); setPage(0); }} /></div>
        <div className="f"><label>Status</label>
          <select value={action} onChange={(event) => { setAction(event.target.value); setPage(0); }}>
            <option value="">Semua</option>
            <option value="sync">Sync ke Accurate</option>
            <option value="ignore">Abaikan Sync</option>
            <option value="blocked">Ditahan</option>
          </select>
        </div>
        <div className="f"><label>Dari</label><input type="date" value={from} onChange={(event) => { setFrom(event.target.value); setPage(0); }} /></div>
        <div className="f"><label>Sampai</label><input type="date" value={to} onChange={(event) => { setTo(event.target.value); setPage(0); }} /></div>
      </div>
      <div className="tablecard">
        <div className="th3"><b>Semua log sinkron</b> <span className="small mut">terbaru dulu</span></div>
        <SyncLogTable
          rows={data.log}
          loading={loading}
          failed={failed}
          emptyFiltered={Boolean(q || action)}
          onRetry={() => { setPage(0); setFailed(false); setError(null); setLoading(true); api<SyncLogPage>(`/api/sync/log?page=0&pageSize=${pageSize}`).then(setData).catch((err: unknown) => { setFailed(true); setError(problem(err)); }).finally(() => setLoading(false)); }}
        />
        <Pager page={page} pageSize={pageSize} total={data.total} shown={data.log.length} onPage={setPage} onPageSize={(size) => { setPageSize(size); setPage(0); }} />
      </div>
    </div>
  );
}
