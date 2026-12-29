"use client";

import { useEffect, useState } from "react";
import { ActionButton, reported, reportedOk, TableShell } from "@/components/ui/feedback";
import { Pager, usePageSize } from "@/components/ui/pager";
import { api, track } from "@/lib/api-client";
import { settlementDefaultRange } from "@/lib/domain/settlement";
import { rp } from "@/lib/format";

type Kind = "affiliate" | "group" | "sku";
type Row = {
  noPesanan?: string;
  day?: string;
  channel?: string;
  storeName?: string;
  feeGroup?: string;
  feeName?: string;
  sku?: string;
  amount?: number;
  orders?: number;
};
type Page = { total: number; page: number; pages: number; rows: Row[] };
type Scope = { from: string; to: string; channel: string; store: string; allPeriod?: boolean };

const TITLE: Record<Kind, string> = {
  affiliate: "Komisi afiliasi per pesanan",
  group: "Biaya per grup",
  sku: "Biaya per SKU",
};

async function saveBlob(response: Response, filename: string) {
  if (!response.ok) {
    const payload = await response.json().catch(() => ({ error: "Gagal mengunduh." }));
    throw new Error(payload.error || "Gagal mengunduh.");
  }
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function FeeReports({
  scope,
  enabled = true,
}: {
  scope?: Scope;
  enabled?: boolean;
} = {}) {
  const initial = settlementDefaultRange();
  const [kind, setKind] = useState<Kind>("group");
  const [ownFrom, setFrom] = useState(initial.from);
  const [ownTo, setTo] = useState(initial.to);
  const [ownAllPeriod, setOwnAllPeriod] = useState(false);
  const [ownChannel, setChannel] = useState("");
  const [ownStore, setStoreName] = useState("");
  const from = scope ? scope.from : ownFrom;
  const to = scope ? scope.to : ownTo;
  const allPeriod = scope ? Boolean(scope.allPeriod) : ownAllPeriod;
  const channel = scope ? scope.channel : ownChannel;
  const storeName = scope ? scope.store : ownStore;
  const sharedScope = Boolean(scope);
  const [channels, setChannels] = useState<string[]>([]);
  const [stores, setStores] = useState<string[]>([]);
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize, ready] = usePageSize("fee-report", 25);
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<Page | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);

  function query(nextPage = page, nextKind = kind, nextFrom = from, nextTo = to, nextChannel = channel, nextStore = storeName, nextLimit = pageSize, nextAll = allPeriod) {
    const params = new URLSearchParams({ kind: nextKind, page: String(nextPage), limit: String(nextLimit) });
    if (nextAll) params.set("period", "all");
    else {
      if (nextFrom) params.set("from", nextFrom);
      if (nextTo) params.set("to", nextTo);
    }
    if (nextChannel) params.set("channels", nextChannel);
    if (nextStore) params.set("stores", nextStore);
    return params.toString();
  }

  useEffect(() => {
    if (sharedScope) return;
    const controller = new AbortController();
    api<{ options?: { channels?: string[]; stores?: string[] } }>("/api/dashboard", {
      method: "POST",
      body: JSON.stringify({ optionsOnly: true }),
      signal: controller.signal,
    }).then((result) => {
      if (controller.signal.aborted) return;
      setChannels(result.options?.channels ?? []);
      setStores(result.options?.stores ?? []);
    }).catch(() => undefined);
    return () => { controller.abort(); };
  }, [sharedScope]);

  useEffect(() => {
    if (!ready || !enabled) return;
    const controller = new AbortController();
    setLoading(true);
    setPage(0);
    api<Page>(`/api/fees/report?${query(0, kind, from, to, channel, storeName, pageSize, allPeriod)}`, { signal: controller.signal })
      .then((result) => {
        if (controller.signal.aborted) return;
        setData(result);
        setError(null);
      })
      .catch((err: Error) => {
        if (controller.signal.aborted || err.name === "AbortError") return;
        setData(null);
        setError(reported(err, "Gagal memuat data"));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => { controller.abort(); };
    // Filter state is read when the shared settlement scope, page size, or kind changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, enabled, pageSize, kind, from, to, channel, storeName, allPeriod, reload, scope?.from, scope?.to, scope?.channel, scope?.store, scope?.allPeriod]);

  async function loadPage(nextPage: number, nextLimit = pageSize) {
    setLoading(true);
    try {
      setData(await api<Page>(`/api/fees/report?${query(nextPage, kind, from, to, channel, storeName, nextLimit, allPeriod)}`));
      setError(null);
    } catch (err) {
      setData(null);
      setError(reported(err, "Gagal memuat data"));
    } finally {
      setLoading(false);
    }
  }

  async function download(format: "xlsx" | "pdf") {
    const response = await track(fetch(`/api/fees/export?${query(0)}&format=${format}`));
    await saveBlob(response, `biaya-${kind}.${format}`);
    reportedOk(format === "pdf" ? "PDF diunduh." : "Excel diunduh.");
  }

  const rows = data?.rows ?? [];

  return (
    <div className="card mt">
      <h3>Laporan biaya</h3>
      {scope ? <p className="small mut">Tanggal, toko, dan channel mengikuti filter settlement di atas. Periode aktif: {allPeriod ? "Semua periode" : `${from || "…"} – ${to || "…"}`}.</p> : null}
      {!enabled ? <p className="small mut">Laporan biaya dimuat setelah tabel dan kartu selesai.</p> : null}
      <div className="filterbar">
        <div className="f"><label>Laporan</label>
          <select aria-label="Jenis laporan biaya" value={kind} onChange={(event) => { setKind(event.target.value as Kind); setPage(0); }}>
            {(Object.keys(TITLE) as Kind[]).map((item) => <option key={item} value={item}>{TITLE[item]}</option>)}
          </select>
        </div>
        {scope ? null : (
          <>
            <div className="f"><label>Dari</label><input type="date" value={from} onChange={(event) => { setFrom(event.target.value); setOwnAllPeriod(false); setPage(0); }} /></div>
            <div className="f"><label>Sampai</label><input type="date" value={to} onChange={(event) => { setTo(event.target.value); setOwnAllPeriod(false); setPage(0); }} /></div>
            <div className="f"><label>&nbsp;</label>
              <button type="button" className={`btn ${ownAllPeriod ? "pri" : ""}`} onClick={() => { setOwnAllPeriod(true); setFrom(""); setTo(""); setPage(0); }}>Semua periode</button>
            </div>
            <div className="f"><label>Channel</label>
              <select value={channel} onChange={(event) => { setChannel(event.target.value); setPage(0); }}>
                <option value="">Semua</option>
                {channels.map((item) => <option key={item}>{item}</option>)}
              </select>
            </div>
            <div className="f"><label>Toko</label>
              <select value={storeName} onChange={(event) => { setStoreName(event.target.value); setPage(0); }}>
                <option value="">Semua</option>
                {stores.map((item) => <option key={item}>{item}</option>)}
              </select>
            </div>
          </>
        )}
        <div className="f"><label>&nbsp;</label><ActionButton className="btn" onClick={() => download("xlsx")}>Excel</ActionButton></div>
        <div className="f"><label>&nbsp;</label><ActionButton className="btn" onClick={() => download("pdf")}>PDF</ActionButton></div>
      </div>
      {error ? (
        <div className="warnbox">
          Gagal memuat data. {error}
          <div className="mt"><button type="button" className="btn sm" onClick={() => setReload((value) => value + 1)}>Coba lagi</button></div>
        </div>
      ) : null}
      <TableShell loading={enabled && loading}>
        <div className="tscroll">
          <table className="small cards">
            <thead>
              <tr>
                {kind === "affiliate" ? <th>No pesanan</th> : null}
                {kind === "affiliate" ? <th>Tanggal</th> : null}
                <th>Channel</th>
                <th>Toko</th>
                {kind === "group" ? <th>Grup</th> : null}
                {kind === "sku" ? <th>SKU</th> : null}
                {kind === "affiliate" ? <th>Nama</th> : null}
                {kind !== "affiliate" ? <th className="n">Pesanan</th> : null}
                <th className="n">Nominal</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => (
                <tr key={`${row.noPesanan ?? ""}-${row.channel}-${row.storeName}-${row.feeGroup ?? row.sku ?? row.feeName}-${index}`}>
                  {kind === "affiliate" ? <td data-label="No pesanan">{row.noPesanan}</td> : null}
                  {kind === "affiliate" ? <td data-label="Tanggal">{row.day}</td> : null}
                  <td data-label="Channel">{row.channel}</td>
                  <td data-label="Toko">{row.storeName}</td>
                  {kind === "group" ? <td data-label="Grup">{row.feeGroup}</td> : null}
                  {kind === "sku" ? <td data-label="SKU">{row.sku}</td> : null}
                  {kind === "affiliate" ? <td data-label="Nama">{row.feeName}</td> : null}
                  {kind !== "affiliate" ? <td data-label="Pesanan" className="n">{row.orders ?? 0}</td> : null}
                  <td data-label="Nominal" className="n">{rp(Number(row.amount ?? 0))}</td>
                </tr>
              ))}
              {!rows.length && enabled && !loading && !error ? <tr><td colSpan={7} className="mut">Tidak ada data</td></tr> : null}
            </tbody>
          </table>
        </div>
        <Pager
          page={data?.page ?? page}
          pageSize={pageSize}
          total={data?.total ?? 0}
          shown={rows.length}
          onPage={(next) => { setPage(next); loadPage(next).catch(() => undefined); }}
          onPageSize={(next) => { setPageSize(next); setPage(0); loadPage(0, next).catch(() => undefined); }}
        />
      </TableShell>
    </div>
  );
}
