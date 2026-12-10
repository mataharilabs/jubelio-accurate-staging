"use client";

import { useEffect, useMemo, useState } from "react";
import { ActionButton, reported, reportedOk, Spinner, TableShell } from "@/components/ui/feedback";
import { Pager, useClientPage } from "@/components/ui/pager";
import { api } from "@/lib/api-client";
import {
  categoryMarginRows,
  filterCategoryMarginRows,
  summarizeCategories,
  type CategoryMarginProduct,
  type CategoryMarginRow,
} from "@/lib/calculator/category-margin";
import { channelFeesAreZero, normalizeChannelFees, zeroChannelFees, type ChannelFeeRow } from "@/lib/calculator/channel-fees";
import { HPP_PPN_FACTOR } from "@/lib/domain/phase3";
import { DEFAULT_TARGET_MARGIN_PCT } from "@/lib/domain/profit-calculator";
import { formatNumber, rp } from "@/lib/format";

type FeeForm = { channel: string; admin: string; payment: string; service: string; fixed: string };
type FeesResponse = { fees: ChannelFeeRow[]; missing: boolean; canEdit: boolean };
type MarginResponse = { products: CategoryMarginProduct[]; categories: { id: string; name: string }[]; pricesMissing: boolean };

function text(value: number): string {
  return Number.isFinite(value) ? String(Math.round(value * 10000) / 10000) : "";
}

function toForm(row: ChannelFeeRow): FeeForm {
  return { channel: row.channel, admin: text(row.adminPct), payment: text(row.paymentPct), service: text(row.servicePct), fixed: text(row.fixedPerOrder) };
}

function num(value: string): number {
  if (!value.trim()) return 0;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function toFee(row: FeeForm): ChannelFeeRow {
  return { channel: row.channel, adminPct: num(row.admin), paymentPct: num(row.payment), servicePct: num(row.service), fixedPerOrder: num(row.fixed) };
}

/** Green at or above the target margin, red below zero, plain in between. */
function tone(value: number | null, target: number): string {
  if (value == null) return "";
  if (value >= target) return "up";
  if (value < 0) return "dn";
  return "";
}

const STATUS_LABEL: Record<CategoryMarginRow["status"], string> = {
  ok: "",
  noHpp: "Belum ada HPP",
  noPrice: "Belum ada harga jual",
  noBoth: "Belum ada HPP dan harga jual",
};

/**
 * Kategori: Biaya platform per channel (shared with Calculator) and the profit margin of every
 * product that already has a category. HPP and harga jual come from existing product data;
 * there is no marketing, discount, or voucher here.
 */
export function CategoryMarginPanel({ refresh = 0 }: { refresh?: number }) {
  const [feeForm, setFeeForm] = useState<FeeForm[]>(() => zeroChannelFees().map(toForm));
  const [canEdit, setCanEdit] = useState(false);
  const [feesMissing, setFeesMissing] = useState(false);
  const [data, setData] = useState<MarginResponse | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [savingFees, setSavingFees] = useState(false);
  const [excludePpn, setExcludePpn] = useState(false);
  const [target, setTarget] = useState(String(DEFAULT_TARGET_MARGIN_PCT));
  const [categoryId, setCategoryId] = useState("");
  const [q, setQ] = useState("");

  useEffect(() => {
    let cancel = false;
    Promise.all([api<FeesResponse>("/api/channel-fees"), api<MarginResponse>("/api/category-margin")])
      .then(([fees, margin]) => {
        if (cancel) return;
        setFeeForm(normalizeChannelFees(fees.fees).map(toForm));
        setCanEdit(fees.canEdit);
        setFeesMissing(fees.missing);
        setData(margin);
      })
      .catch((err: Error) => { if (!cancel) setError(err.message); })
      .finally(() => { if (!cancel) setLoading(false); });
    return () => { cancel = true; };
  }, []);

  useEffect(() => {
    if (refresh === 0) return;
    let cancel = false;
    api<MarginResponse>("/api/category-margin")
      .then((margin) => { if (!cancel) setData(margin); })
      .catch((err: Error) => { if (!cancel) setError(err.message); });
    return () => { cancel = true; };
  }, [refresh]);

  const fees = useMemo(() => feeForm.map(toFee), [feeForm]);
  const targetPct = target.trim() && Number.isFinite(Number(target)) ? Number(target) : DEFAULT_TARGET_MARGIN_PCT;
  const rows = useMemo(
    () => categoryMarginRows(data?.products ?? [], fees, { excludePpn, targetMarginPct: targetPct }),
    [data, fees, excludePpn, targetPct],
  );
  const shownRows = useMemo(() => filterCategoryMarginRows(rows, { categoryId, q }), [rows, categoryId, q]);
  const summary = useMemo(() => summarizeCategories(shownRows, fees.map((fee) => fee.channel)), [shownRows, fees]);
  const paged = useClientPage(shownRows, "category-margin", 25);
  const summaryPaged = useClientPage(summary, "category-margin-summary", 10);
  const channels = fees.map((fee) => fee.channel);
  const simulated = shownRows.filter((row) => row.status === "ok").length;

  function patch(index: number, change: Partial<FeeForm>) {
    setFeeForm((current) => current.map((row, rowIndex) => rowIndex === index ? { ...row, ...change } : row));
  }

  async function saveFees() {
    const submitted = feeForm;
    setSavingFees(true);
    try {
      const saved = await api<{ fees: ChannelFeeRow[] }>("/api/channel-fees", { method: "PUT", body: JSON.stringify({ fees: submitted.map(toFee) }) });
      setFeeForm((current) => current === submitted ? normalizeChannelFees(saved.fees).map(toForm) : current);
      setFeesMissing(false);
      reportedOk("Biaya platform disimpan. Calculator memakai angka yang sama.");
    } catch (err) {
      reported(err, "Gagal menyimpan biaya platform.");
    } finally {
      setSavingFees(false);
    }
  }

  if (loading) return <div className="note mt"><Spinner /> Memuat simulasi margin…</div>;

  return (
    <div className="grid mt">
      {error ? <div className="badbox">{error}</div> : null}

      <section className="card">
        <div className="th3">
          <b>Biaya platform per channel</b>
          <span className="sp" style={{ flex: 1 }} />
          {canEdit ? <ActionButton className="btn pri" onClick={saveFees}>Simpan biaya platform</ActionButton> : null}
        </div>
        <p className="small mut">
          Persen biaya dihitung dari nilai penjualan (harga jual, tanpa diskon di Kategori). Tetap adalah rupiah sekali per pesanan; satu pesanan di sini berisi satu unit.
          Daftar ini dipakai bersama dengan Calculator: yang disimpan di sini menjadi isian awal biaya platform di Calculator, dan sebaliknya.
          {canEdit ? "" : " Anda bisa mengubah angka untuk melihat simulasi, tetapi hanya Admin atau pemegang izin kelola produk yang bisa menyimpannya."}
        </p>
        {feesMissing ? <div className="warnbox mt">Tabel biaya bersama belum dibuat di database (supabase/migrations/0034_aj30_channel_fees_category_margin.sql). Angka di bawah 0 dan belum bisa disimpan.</div> : null}
        <TableShell>
          <div className="tscroll">
            <table className="cards">
              <thead>
                <tr>
                  <th>Channel</th>
                  <th className="n">Admin %</th>
                  <th className="n">Pembayaran %</th>
                  <th className="n">Layanan/program %</th>
                  <th className="n">Tetap / pesanan (Rp)</th>
                </tr>
              </thead>
              <tbody>
                {feeForm.map((row, index) => (
                  <tr key={row.channel}>
                    <td data-label="Channel">{row.channel}</td>
                    <td className="n" data-label="Admin %"><input aria-label={"Admin " + row.channel} type="number" min="0" step="0.01" value={row.admin} disabled={savingFees} onChange={(event) => patch(index, { admin: event.target.value })} style={{ width: 110 }} /></td>
                    <td className="n" data-label="Pembayaran %"><input aria-label={"Pembayaran " + row.channel} type="number" min="0" step="0.01" value={row.payment} disabled={savingFees} onChange={(event) => patch(index, { payment: event.target.value })} style={{ width: 110 }} /></td>
                    <td className="n" data-label="Layanan %"><input aria-label={"Layanan " + row.channel} type="number" min="0" step="0.01" value={row.service} disabled={savingFees} onChange={(event) => patch(index, { service: event.target.value })} style={{ width: 110 }} /></td>
                    <td className="n" data-label="Tetap per pesanan"><input aria-label={"Tetap " + row.channel} type="number" min="0" step="1" value={row.fixed} disabled={savingFees} onChange={(event) => patch(index, { fixed: event.target.value })} style={{ width: 120 }} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </TableShell>
      </section>

      <section className="card">
        <h3>Simulasi profit margin per produk <small>{simulated} dari {shownRows.length} produk bisa disimulasikan</small></h3>
        <p className="small mut">
          Hanya produk yang sudah punya kategori. HPP = HPP inkl. PPN dari master produk (DPP × 1,11). Harga jual = harga jual per unit tertinggi per bulan dari penjualan 3 bulan kalender penuh terakhir, sama dengan isian histori Calculator.
          Tanpa marketing, diskon, voucher co-funded, afiliasi, dan packing. Margin = laba per unit / revenue.
        </p>
        <div className="filters mt">
          <div className="f">
            <label htmlFor="cm-cat">Kategori</label>
            <select id="cm-cat" value={categoryId} onChange={(event) => { setCategoryId(event.target.value); paged.setPage(0); summaryPaged.setPage(0); }}>
              <option value="">Semua kategori</option>
              {(data?.categories ?? []).map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </div>
          <div className="f grow"><label htmlFor="cm-q">Cari</label><input id="cm-q" value={q} placeholder="SKU atau nama produk" onChange={(event) => { setQ(event.target.value); paged.setPage(0); summaryPaged.setPage(0); }} /></div>
          <div className="f"><label htmlFor="cm-target">Target margin (%)</label><input id="cm-target" type="number" step="0.1" value={target} onChange={(event) => setTarget(event.target.value)} style={{ width: 110 }} /></div>
          <label className="small" style={{ display: "inline-flex", alignItems: "center", gap: 6, minHeight: 32 }}>
            <input id="cm-ppn" type="checkbox" checked={excludePpn} onChange={(event) => setExcludePpn(event.target.checked)} /> Exclude PPN
          </label>
        </div>
        {excludePpn ? <p className="small mut mt">Exclude PPN aktif: harga jual dan HPP dibagi 1,11, seperti Dashboard. Biaya platform tidak dibagi 1,11.</p> : null}
        {data?.pricesMissing ? <div className="warnbox mt">Fungsi harga jual belum ada di database (supabase/migrations/0034_aj30_channel_fees_category_margin.sql), jadi semua produk belum punya harga jual dan belum bisa disimulasikan.</div> : null}
        {channelFeesAreZero(fees) ? <div className="warnbox mt">Semua biaya platform masih 0, jadi margin di bawah belum realistis. Isi tabel biaya platform di atas.</div> : null}
        {!data?.products.length && !error ? <div className="note mt">Belum ada produk aktif yang punya kategori. Isi kategori produk di Master Produk, lalu simulasi muncul di sini.</div> : null}
      </section>

      {summary.length ? (
        <section className="card">
          <h3>Ringkasan per kategori <small>rata-rata margin per channel</small></h3>
          <TableShell>
            <div className="tscroll">
              <table className="cards">
                <thead>
                  <tr>
                    <th>Kategori</th>
                    <th className="n">Produk</th>
                    <th className="n">Disimulasikan</th>
                    {channels.map((channel) => <th key={channel} className="n">{channel}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {summaryPaged.shown.map((item) => (
                    <tr key={item.categoryId}>
                      <td data-label="Kategori">{item.categoryName}</td>
                      <td className="n" data-label="Produk">{item.products}</td>
                      <td className="n" data-label="Disimulasikan">{item.simulated}</td>
                      {channels.map((channel) => {
                        const value = item.averageMargin[channel] ?? null;
                        return <td key={channel} className={"n " + tone(value, targetPct)} data-label={channel}>{value == null ? "—" : formatNumber(value, 2) + "%"}</td>;
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pager page={summaryPaged.page} pageSize={summaryPaged.pageSize} total={summaryPaged.total} shown={summaryPaged.shown.length} onPage={summaryPaged.setPage} onPageSize={summaryPaged.setPageSize} />
          </TableShell>
        </section>
      ) : null}

      {shownRows.length ? (
        <section className="card">
          <h3>Margin per produk <small>laba per unit dan % margin, target {formatNumber(targetPct, 2)}%</small></h3>
          <TableShell>
            <div className="tscroll">
              <table className="cards">
                <thead>
                  <tr>
                    <th>Kategori</th>
                    <th>SKU</th>
                    <th>Nama</th>
                    <th className="n">{excludePpn ? "HPP tanpa PPN" : "HPP inkl. PPN"}</th>
                    <th className="n">{excludePpn ? "Harga jual tanpa PPN" : "Harga jual"}</th>
                    {channels.map((channel) => <th key={channel} className="n">{channel}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {paged.shown.map((row) => (
                    <tr key={row.sku}>
                      <td data-label="Kategori">{row.categoryName}</td>
                      <td data-label="SKU">{row.sku}</td>
                      <td data-label="Nama">{row.name}</td>
                      <td className="n" data-label="HPP">{row.hpp == null ? "—" : rp(excludePpn ? row.hpp / HPP_PPN_FACTOR : row.hpp)}</td>
                      <td className="n" data-label="Harga jual" title={row.priceMonth ? "Dari penjualan " + row.priceMonth.slice(0, 7) : undefined}>{row.price == null ? "—" : rp(excludePpn ? row.price / HPP_PPN_FACTOR : row.price)}</td>
                      {row.status !== "ok"
                        ? <td colSpan={channels.length} className="mut" data-label="Margin">{STATUS_LABEL[row.status]}</td>
                        : row.cells.map((cell) => (
                          <td key={cell.channel} className={"n " + tone(cell.marginPct, targetPct)} data-label={cell.channel}>
                            {cell.marginPct == null ? "—" : formatNumber(cell.marginPct, 2) + "%"}
                            <div className="small mut">{rp(cell.profit)}</div>
                          </td>
                        ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pager page={paged.page} pageSize={paged.pageSize} total={paged.total} shown={paged.shown.length} onPage={paged.setPage} onPageSize={paged.setPageSize} />
          </TableShell>
        </section>
      ) : null}
    </div>
  );
}
