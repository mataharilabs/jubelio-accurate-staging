"use client";

import { useEffect, useMemo, useState } from "react";
import { FeeReports } from "@/components/fee-reports";
import { PaymentEntry } from "@/components/payment-entry";
import { PembayaranView } from "@/components/pembayaran-view";
import { UnpaidSettlementCard, useSettlementSummary } from "@/components/unpaid-settlement-card";
import { ActionButton, reported, reportedOk, TableShell } from "@/components/ui/feedback";
import { Pager, usePageSize } from "@/components/ui/pager";
import { api, track } from "@/lib/api-client";
import { canMaintainMaster } from "@/lib/auth/permissions";
import { paymentStatusLabel, SELISIH_TOLERANCE_RP } from "@/lib/domain/order-list";
import {
  defaultSettlementFilters,
  parseSettlementListSearch,
  selisihSettlementHref,
  settlementDefaultRange,
  settlementGapScope,
  settlementListQuery,
  settlementPeriodLabel,
  SETTLEMENT_SOURCE_LABEL,
  type SettlementListFilters,
} from "@/lib/domain/settlement";
import type { SettlementListRow } from "@/lib/fees/service";
import { numId, rp } from "@/lib/format";

type Page = { total: number; page: number; pages: number; rows: SettlementListRow[] };

let optionsCache: { at: number; value: Promise<{ channels: string[]; stores: string[] }> } | null = null;

function loadSettlementOptions() {
  if (optionsCache && Date.now() - optionsCache.at < 60_000) return optionsCache.value;
  const value = api<{ channels?: string[]; stores?: string[] }>("/api/fees/settlement-options").then((result) => ({
    channels: result.channels ?? [],
    stores: result.stores ?? [],
  }));
  optionsCache = { at: Date.now(), value };
  value.catch(() => {
    if (optionsCache?.value === value) optionsCache = null;
  });
  return value;
}

function filtersFromUrl(): SettlementListFilters {
  if (typeof window === "undefined") return defaultSettlementFilters();
  const params = new URLSearchParams(window.location.search);
  if (![...params.keys()].length) return defaultSettlementFilters();
  const parsed = parseSettlementListSearch(params);
  return {
    from: parsed.from,
    to: parsed.to,
    q: parsed.q,
    channel: parsed.channel,
    store: parsed.store,
    source: parsed.source,
    status: parsed.status,
    excludePpn: parsed.excludePpn,
    allPeriod: parsed.allPeriod,
  };
}

export function SettlementView() {
  const [filters, setFilters] = useState<SettlementListFilters>(defaultSettlementFilters);
  const [draftQ, setDraftQ] = useState("");
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize, ready] = usePageSize("settlements", 25);
  const [channels, setChannels] = useState<string[]>([]);
  const [stores, setStores] = useState<string[]>([]);
  const [rows, setRows] = useState<Page | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [canWrite, setCanWrite] = useState(false);
  const [adding, setAdding] = useState(false);
  const [addMode, setAddMode] = useState<"import" | "manual">("import");
  const [removing, setRemoving] = useState<SettlementListRow | null>(null);
  const [revision, setRevision] = useState(0);
  const [urlReady, setUrlReady] = useState(false);
  const scope = useMemo(() => settlementGapScope(filters), [filters]);
  const summaryState = useSettlementSummary(urlReady ? scope : null, revision);
  const reportsReady = urlReady && ready && !loading && !summaryState.loading && (summaryState.summary != null || summaryState.error != null);

  useEffect(() => {
    const next = filtersFromUrl();
    setFilters(next);
    setDraftQ(next.q);
    setUrlReady(true);
  }, []);

  useEffect(() => {
    loadSettlementOptions().then((result) => {
      setChannels(result.channels);
      setStores(result.stores);
    }).catch(() => undefined);
    api<{ role?: string; permissions?: string[] }>("/api/auth/me").then((me) => {
      setCanWrite(canMaintainMaster(me.role ?? "", me.permissions ?? [], "fees.manage"));
    }).catch(() => setCanWrite(false));
  }, []);

  useEffect(() => {
    if (!ready || !urlReady) return;
    const controller = new AbortController();
    setLoading(true);
    api<Page>(`/api/fees/settlements?${settlementListQuery({ ...filters, page, limit: pageSize })}`, { signal: controller.signal })
      .then((result) => {
        if (controller.signal.aborted) return;
        setRows(result);
        setError(null);
      })
      .catch((err: Error) => {
        if (controller.signal.aborted || err.name === "AbortError") return;
        setRows(null);
        setError(reported(err, "Gagal memuat data"));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => { controller.abort(); };
  }, [ready, urlReady, filters, page, pageSize, revision]);

  function apply(patch: Partial<SettlementListFilters>) {
    setFilters((current) => {
      const next = { ...current, ...patch };
      if (patch.allPeriod) {
        next.allPeriod = true;
        next.from = "";
        next.to = "";
      } else if (patch.from !== undefined || patch.to !== undefined) {
        next.allPeriod = false;
      }
      const range = settlementDefaultRange();
      const usingDefault = !current.allPeriod && current.from === range.from && current.to === range.to;
      if (patch.q !== undefined && patch.q.trim() && usingDefault && patch.from === undefined && patch.to === undefined && patch.allPeriod !== false) {
        next.allPeriod = true;
        next.from = "";
        next.to = "";
      }
      if (patch.q !== undefined && !patch.q.trim() && current.allPeriod && !current.from && !current.to && patch.allPeriod !== true) {
        next.from = range.from;
        next.to = range.to;
        next.allPeriod = false;
      }
      return next;
    });
    setPage(0);
  }

  function retry() {
    setRevision((value) => value + 1);
  }

  function saved() {
    setRevision((value) => value + 1);
    setAdding(false);
    reportedOk("Settlement tersimpan. Jika tanggal pesanan di luar periode aktif, pilih Semua periode untuk melihatnya.");
  }

  async function remove(row: SettlementListRow) {
    await api("/api/fees/payments", { method: "DELETE", body: JSON.stringify({ ids: row.paymentIds }) });
    setRemoving(null);
    reportedOk("Settlement manual dihapus. Pesanan kembali belum lunas bila revenue-nya bukan nol dan tidak ada impor marketplace.");
    setRevision((value) => value + 1);
  }

  async function download() {
    const response = await track(fetch(`/api/fees/settlements/export?${settlementListQuery({ ...filters, page: 0, limit: pageSize })}`));
    if (!response.ok) {
      const payload = await response.json().catch(() => ({ error: "Gagal mengunduh." }));
      throw new Error(payload.error || "Gagal mengunduh.");
    }
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "settlement.xlsx";
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    reportedOk("Excel diunduh.");
  }

  const shown = rows?.rows ?? [];
  const selisih = summaryState.summary?.selisih;
  const periodText = settlementPeriodLabel(filters);
  const defaultRange = settlementDefaultRange();

  return (
    <div>
      <div className="pagehead">
        <div className="desc">
          Settlement marketplace (impor file ke order_fees) dan settlement manual (order_payments) ada di satu daftar. Menambah settlement tetap menulis ke tabel yang sama.
        </div>
        <div className="actions">
          <button className="btn pri" onClick={() => { setAddMode("import"); setAdding(true); }}>Tambah settlement</button>
        </div>
      </div>
      {error ? (
        <div className="warnbox">
          Gagal memuat data. {error}
          <div className="mt"><button type="button" className="btn sm" onClick={retry}>Coba lagi</button></div>
        </div>
      ) : null}
      <p className="small mut">Periode aktif: <b>{periodText}</b>. Kartu, tabel, Laporan biaya, dan Excel memakai periode ini. Bawaan: 30 hari terakhir ({defaultRange.from} – {defaultRange.to}, Asia/Jakarta).</p>
      <div className="grid g2">
        <UnpaidSettlementCard scope={scope} {...summaryState} onRetry={retry} />
        <div className="card mt">
          <h3>Total diterima ≠ Revenue</h3>
          <p className="small mut">
            Pesanan yang sudah ada pembayaran tercatat dan selisihnya terhadap revenue lebih dari Rp {SELISIH_TOLERANCE_RP}. Impor marketplace tanpa nominal pembayaran tidak masuk hitungan ini. Angka sama dengan Master Pesanan, status Lunas (ada selisih).
            {scope.excludePpn ? " Revenue tanpa PPN (÷ 1,11)." : ""}
            {" "}Periode aktif: {periodText}.
          </p>
          {summaryState.error ? (
            <div className="warnbox">
              Gagal memuat data. {summaryState.error}
              <div className="mt"><button type="button" className="btn sm" onClick={retry}>Coba lagi</button></div>
            </div>
          ) : null}
          {summaryState.loading && !selisih && !summaryState.error ? <div className="table-loading" role="status">Menghitung selisih…</div> : null}
          {selisih && !summaryState.error ? (
            <a href={selisihSettlementHref(scope)} className="mt" style={{ display: "inline-block" }}>
              <b>{numId(selisih.orders)} pesanan</b>
              <span className={selisih.difference < 0 ? "dn" : selisih.difference > 0 ? "up" : "mut"}> · selisih {rp(selisih.difference)}</span>
            </a>
          ) : null}
        </div>
      </div>
      <div className="filterbar">
        <div className="f"><label>Tgl pesanan dari</label><input type="date" value={filters.from} onChange={(event) => apply({ from: event.target.value })} /></div>
        <div className="f"><label>Sampai</label><input type="date" value={filters.to} onChange={(event) => apply({ to: event.target.value })} /></div>
        <div className="f"><label>&nbsp;</label>
          <button type="button" className={`btn ${filters.allPeriod ? "pri" : ""}`} onClick={() => apply({ allPeriod: true })}>Semua periode</button>
        </div>
        <div className="f"><label>Toko</label>
          <select aria-label="Toko" value={filters.store} onChange={(event) => apply({ store: event.target.value })}>
            <option value="">Semua toko</option>
            {stores.map((item) => <option key={item}>{item}</option>)}
          </select>
        </div>
        <div className="f"><label>Channel</label>
          <select aria-label="Channel" value={filters.channel} onChange={(event) => apply({ channel: event.target.value })}>
            <option value="">Semua channel</option>
            {channels.map((item) => <option key={item}>{item}</option>)}
          </select>
        </div>
        <div className="f"><label>Sumber</label>
          <select aria-label="Sumber" value={filters.source} onChange={(event) => apply({ source: event.target.value as SettlementListFilters["source"] })}>
            <option value="">Semua</option>
            <option value="marketplace">Marketplace import</option>
            <option value="manual">Manual</option>
          </select>
        </div>
        <div className="f"><label>&nbsp;</label>
          <button type="button" className={`tog ${filters.excludePpn ? "on" : ""}`} aria-pressed={filters.excludePpn} onClick={() => apply({ excludePpn: !filters.excludePpn })}><i /><b>Exclude PPN</b></button>
        </div>
        <div className="f"><label>Status</label>
          <select aria-label="Status settlement" value={filters.status} onChange={(event) => apply({ status: event.target.value as SettlementListFilters["status"] })}>
            <option value="">Semua</option>
            <option value="paid">Lunas</option>
            <option value="paid_selisih">Lunas (ada selisih)</option>
          </select>
        </div>
        <div className="f grow"><label>No pesanan</label>
          <input value={draftQ} placeholder="No pesanan, SKU, toko" onChange={(event) => setDraftQ(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") apply({ q: draftQ }); }} />
        </div>
        <div className="f"><label>&nbsp;</label><button className="btn" onClick={() => apply({ q: draftQ })}>Cari</button></div>
        {filters.q && !filters.allPeriod ? (
          <div className="f"><label>&nbsp;</label><button type="button" className="btn" onClick={() => apply({ q: filters.q, allPeriod: true })}>Cari di semua periode</button></div>
        ) : null}
        <div className="f"><label>&nbsp;</label><ActionButton className="btn" onClick={() => download().catch((err: Error) => setError(reported(err)))}>Excel</ActionButton></div>
      </div>
      {filters.q && filters.allPeriod ? <p className="small mut">Pencarian no pesanan memakai semua periode agar pesanan lama tetap ketemu.</p> : null}
      <p className="small mut">Kartu di atas mengikuti periode aktif, toko, channel, cari, dan Exclude PPN. Retur dan batal tidak masuk kartu belum settlement. Sumber dan status hanya menyaring tabel.</p>
      <TableShell loading={loading}>
        <div className="tscroll">
          <table className="small cards">
            <thead>
              <tr>
                <th>No pesanan</th>
                <th>Tgl pesanan</th>
                <th>Tgl settlement</th>
                <th>Channel</th>
                <th>Toko</th>
                <th>Sumber</th>
                <th className="n">Revenue</th>
                <th className="n">Total diterima</th>
                <th className="n">Selisih</th>
                <th>Status</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {shown.map((row) => (
                <tr key={row.key}>
                  <td data-label="No pesanan"><a href={`/pesanan?q=${encodeURIComponent(row.noPesanan)}`}>{row.noPesanan}</a></td>
                  <td data-label="Tgl pesanan">{row.orderDay || "—"}</td>
                  <td data-label="Tgl settlement">{row.settledAt || "—"}</td>
                  <td data-label="Channel">{row.channel || "—"}</td>
                  <td data-label="Toko">{row.storeName || "—"}</td>
                  <td data-label="Sumber">{SETTLEMENT_SOURCE_LABEL[row.source]}{row.marketplace ? <div className="mut">{row.marketplace}</div> : null}{row.method ? <div className="mut">{row.method}</div> : null}</td>
                  <td data-label="Revenue" className="n">{rp(row.revenue)}</td>
                  <td data-label="Total diterima" className="n">{row.received == null ? "—" : rp(row.received)}</td>
                  <td data-label="Selisih" className="n">{row.diff == null ? "—" : rp(row.diff)}</td>
                  <td data-label="Status">{paymentStatusLabel(row.paymentStatus)}</td>
                  <td>{canWrite && row.source === "manual" && row.paymentIds.length ? <button className="btn sm danger" onClick={() => setRemoving(row)}>Hapus</button> : null}</td>
                </tr>
              ))}
              {!shown.length && !loading && !error ? <tr><td colSpan={11} className="mut">Belum ada settlement pada filter ini.</td></tr> : null}
              {!shown.length && !loading && error ? <tr><td colSpan={11} className="mut">Gagal memuat data. Gunakan Coba lagi.</td></tr> : null}
            </tbody>
          </table>
        </div>
        <Pager page={rows?.page ?? page} pageSize={pageSize} total={rows?.total ?? 0} shown={shown.length} onPage={setPage} onPageSize={(next) => { setPageSize(next); setPage(0); }} />
      </TableShell>
      <FeeReports
        enabled={reportsReady}
        scope={{ from: filters.allPeriod ? "" : filters.from, to: filters.allPeriod ? "" : filters.to, channel: filters.channel, store: filters.store, allPeriod: filters.allPeriod }}
      />
      {adding ? (
        <div className="modal-bg on"><div className="modal" style={{ maxWidth: 980, width: "min(980px, 96vw)" }}>
          <h2>Tambah settlement</h2>
          <div className="seg">
            <button type="button" className={addMode === "import" ? "on" : ""} onClick={() => setAddMode("import")}>Unggah file</button>
            <button type="button" className={addMode === "manual" ? "on" : ""} onClick={() => setAddMode("manual")}>Input manual</button>
          </div>
          <div className="mt">
            {addMode === "import" ? <PembayaranView onSaved={saved} /> : <PaymentEntry onSaved={saved} />}
          </div>
          <div className="actions mt"><button className="btn" onClick={() => setAdding(false)}>Tutup</button></div>
        </div></div>
      ) : null}
      {removing ? (
        <div className="modal-bg on"><div className="modal">
          <h2>Hapus settlement manual</h2>
          <p>Hapus catatan {removing.noPesanan}? Pesanan menjadi belum lunas bila revenue-nya bukan nol dan tidak ada impor marketplace.</p>
          <div className="actions">
            <button className="btn" onClick={() => setRemoving(null)}>Batal</button>
            <ActionButton className="btn danger" onClick={() => remove(removing).catch((err: Error) => setError(reported(err)))}>Hapus</ActionButton>
          </div>
        </div></div>
      ) : null}
    </div>
  );
}
