"use client";

import { useEffect, useRef, useState } from "react";
import { ActionButton, reported, reportedOk, Spinner } from "@/components/ui/feedback";
import { api } from "@/lib/api-client";
import { numId, rp } from "@/lib/format";
import type { HppSummary } from "@/lib/products/hpp-refresh";
import type { HppRun } from "@/lib/products/service";

type SyncInfo = {
  run: HppRun | null;
  runs?: HppRun[];
  refresh?: { today: string; closedThrough: string | null; months: string[]; autoMonths: string[] };
};

function monthLabel(day: string): string {
  if (!/^\d{4}-\d{2}/.test(day)) return "—";
  const [year, month] = day.split("-").map(Number);
  return new Intl.DateTimeFormat("id-ID", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(year, month - 1, 1)));
}

function dayLabel(day: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(day);
  if (!match) return "—";
  return new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))));
}

function diffText(value: number): string {
  if (Math.abs(value) < 0.5) return "Rp0";
  return (value > 0 ? "+" : "−") + rp(Math.abs(value));
}

/** Month picker, preview of the Accurate values, then a confirm step. Nothing is written before "Terapkan". */
export function HppRefreshButton({ onDone }: { onDone?: () => void | Promise<unknown> }) {
  const [open, setOpen] = useState(false);
  const [info, setInfo] = useState<SyncInfo["refresh"] | null>(null);
  const [month, setMonth] = useState("");
  const [run, setRun] = useState<HppRun | null>(null);
  const [reading, setReading] = useState(false);
  const [applied, setApplied] = useState<HppSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<number | null>(null);

  function stopPolling() {
    if (timer.current != null) window.clearTimeout(timer.current);
    timer.current = null;
  }
  useEffect(() => stopPolling, []);

  function close() {
    stopPolling();
    setOpen(false);
    setRun(null);
    setApplied(null);
    setReading(false);
    setError(null);
  }

  async function openDialog() {
    setError(null);
    setRun(null);
    setApplied(null);
    setOpen(true);
    try {
      const result = await api<SyncInfo>("/api/products/sync");
      const months = result.refresh?.months ?? [];
      setInfo(result.refresh ?? null);
      // Last month is what most people need. Otherwise the newest open month.
      setMonth(months.length > 1 ? months[months.length - 2] : (months[months.length - 1] ?? ""));
    } catch (err) {
      setError(reported(err, "Gagal memuat bulan HPP."));
    }
  }

  function poll(id: string) {
    stopPolling();
    timer.current = window.setTimeout(() => {
      api<SyncInfo>("/api/products/sync").then((result) => {
        const found = (result.runs ?? []).find((row) => row.id === id) ?? null;
        if (found) setRun(found);
        if (!found || found.status === "running") poll(id);
        else {
          setReading(false);
          if (found.status === "failed") setError(reported(new Error(found.error || "Pratinjau gagal.")));
        }
      }).catch((err: Error) => { setReading(false); setError(reported(err, "Gagal membaca status pratinjau.")); });
    }, 4000);
  }

  async function preview() {
    setError(null);
    setApplied(null);
    setRun(null);
    setReading(true);
    try {
      const result = await api<{ run: HppRun }>("/api/products/sync", { method: "POST", body: JSON.stringify({ action: "preview", month }) });
      setRun(result.run);
      if (result.run.status === "running") poll(result.run.id);
      else {
        setReading(false);
        if (result.run.status === "failed") setError(reported(new Error(result.run.error || "Pratinjau gagal.")));
      }
    } catch (err) {
      setReading(false);
      setError(reported(err, "Pratinjau HPP gagal."));
    }
  }

  async function apply() {
    if (!run) return;
    setError(null);
    try {
      const result = await api<{ run: HppRun }>("/api/products/sync", { method: "POST", body: JSON.stringify({ action: "apply", runId: run.id }) });
      setApplied(result.run.summary);
      setRun(result.run);
      reportedOk("HPP " + monthLabel(month) + " diperbarui dari Accurate.");
      await onDone?.();
    } catch (err) {
      setError(reported(err, "Gagal menerapkan HPP."));
    }
  }

  const summary = run?.mode === "preview" && run.status === "done" ? run.summary : null;
  const done = run ? run.skuCount - run.pendingSkus.length : 0;
  const months = info?.months ?? [];

  return (
    <>
      <button className="btn" onClick={() => { openDialog().catch(() => undefined); }}>Refresh HPP per bulan</button>
      {open ? (
        <div className="modal-bg on"><div className="modal" style={{ width: 760 }}>
          <h2>Refresh HPP per bulan dari Accurate</h2>
          <div className="small mut">
            HPP mengikuti Accurate. Nilai Accurate akan menimpa HPP bulan itu, termasuk HPP yang diubah manual. Setelah itu HPP tetap bisa diedit manual.
            {info?.closedThrough ? " Bulan sampai tutup buku (" + dayLabel(info.closedThrough) + ") tidak bisa direfresh." : ""}
          </div>
          {info?.autoMonths.length ? <div className="small mut">Otomatis tiap hari: {info.autoMonths.map(monthLabel).join(" dan ")}, sampai tutup buku. Pembaruan otomatis tidak menimpa HPP manual.</div> : null}
          {error ? <div className="warnbox mt">{error}</div> : null}
          {!applied ? (
            <div className="filters mt">
              <div className="f"><label>Bulan</label>
                <select aria-label="Bulan HPP" value={month} disabled={reading || Boolean(summary)} onChange={(event) => { setMonth(event.target.value); setRun(null); }}>
                  {months.length ? months.map((value) => <option key={value} value={value}>{monthLabel(value)}</option>) : <option value="">Tidak ada bulan yang bisa direfresh</option>}
                </select>
              </div>
              <div className="f"><label>&nbsp;</label>
                <ActionButton className="btn pri" disabled={!month || reading} onClick={preview}>{summary ? "Baca ulang dari Accurate" : "Lihat pratinjau"}</ActionButton>
              </div>
            </div>
          ) : null}
          {reading && run ? <div className="note mt"><Spinner /> Membaca HPP dari Accurate… {numId(done)} dari {numId(run.skuCount)} SKU. Belum ada yang diubah.</div> : null}
          {summary && !applied ? (
            <>
              <h3 className="mt">Pratinjau {monthLabel(summary.month)} (belum ditulis)</h3>
              <div className="grid g2">
                <div>SKU dibaca dari Accurate: <b>{numId(summary.read)}</b> dari {numId(summary.skus)}</div>
                <div>HPP berubah: <b>{numId(summary.changed)}</b> (baru {numId(summary.added)}, sama {numId(summary.unchanged)})</div>
                <div>Total HPP sebelum: {rp(summary.totalBefore)}</div>
                <div>Total HPP sesudah: {rp(summary.totalAfter)} ({diffText(summary.totalAfter - summary.totalBefore)})</div>
                <div>Tidak ada di Accurate: {numId(summary.notFound)} (tidak diubah)</div>
                <div>Gagal dibaca: {numId(summary.errors)} (tidak diubah)</div>
              </div>
              <div className="small mut">Total adalah jumlah HPP per unit (DPP) dari SKU yang dibaca, bukan dikali qty.</div>
              {summary.manualReplaced ? (
                <>
                  <div className="warnbox mt">{numId(summary.manualReplaced)} HPP manual akan diganti dengan nilai Accurate{summary.manualRows.length < summary.manualReplaced ? " (" + numId(summary.manualRows.length) + " terbesar ditampilkan)" : ""}. Nilai manual lama tercatat di riwayat.</div>
                  <div className="tscroll" style={{ maxHeight: 200, overflow: "auto" }}><table className="small">
                    <thead><tr><th>SKU</th><th className="n">HPP manual</th><th className="n">HPP Accurate</th><th className="n">Selisih</th></tr></thead>
                    <tbody>{summary.manualRows.map((row) => <tr key={row.sku}><td>{row.sku}</td><td className="n">{rp(row.manual)}</td><td className="n">{rp(row.accurate)}</td><td className="n">{diffText(row.accurate - row.manual)}</td></tr>)}</tbody>
                  </table></div>
                </>
              ) : <div className="note mt">Tidak ada HPP manual yang akan diganti.</div>}
              {summary.topChanges.length ? (
                <>
                  <h3 className="mt">Perubahan terbesar</h3>
                  <div className="tscroll" style={{ maxHeight: 220, overflow: "auto" }}><table className="small">
                    <thead><tr><th>SKU</th><th>Sumber sekarang</th><th className="n">Sekarang</th><th className="n">Accurate</th><th className="n">Selisih</th></tr></thead>
                    <tbody>{summary.topChanges.map((row) => <tr key={row.sku}><td>{row.sku}</td><td>{row.source === "manual" ? "Manual" : row.source === "accurate" ? "Accurate" : "Belum ada"}</td><td className="n">{row.before == null ? "—" : rp(row.before)}</td><td className="n">{rp(row.after)}</td><td className="n">{diffText(row.after - (row.before ?? 0))}</td></tr>)}</tbody>
                  </table></div>
                </>
              ) : null}
              {!summary.toWrite ? <div className="note mt">HPP bulan ini sudah sama dengan Accurate. Tidak ada yang perlu ditulis.</div> : null}
            </>
          ) : null}
          {applied ? (
            <div className="note mt">
              Selesai. {numId(applied.written)} baris HPP {monthLabel(applied.month)} diperbarui dari Accurate. Total HPP per unit {rp(applied.totalBefore)} menjadi {rp(applied.totalAfter)}.
              {applied.skippedNewManual ? " " + numId(applied.skippedNewManual) + " SKU dilewati karena HPP manualnya diubah setelah pratinjau." : ""}
            </div>
          ) : null}
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 14 }}>
            <button className="btn" onClick={close}>{applied ? "Tutup" : "Batal"}</button>
            {summary && !applied && summary.toWrite ? (
              <ActionButton className="btn pri" onClick={apply}>Terapkan ke {monthLabel(summary.month)}</ActionButton>
            ) : null}
          </div>
        </div></div>
      ) : null}
    </>
  );
}
