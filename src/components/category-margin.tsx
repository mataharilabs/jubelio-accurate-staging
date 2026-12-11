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
import { CALCULATOR_CHANNELS, channelKey, DEFAULT_TARGET_MARGIN_PCT } from "@/lib/domain/profit-calculator";
import { formatNumber, rp } from "@/lib/format";
import { defaultPriceListSettings, type PriceListSettings } from "@/lib/pricelist/pricing";

type FeeForm = { channel: string; admin: string; payment: string; service: string; fixed: string };
type OverrideForm = FeeForm & { override: boolean };
type FeesResponse = { fees: ChannelFeeRow[]; missing: boolean; canEdit: boolean };
type CategoryFeesResponse = {
  defaults: ChannelFeeRow[];
  defaultsMissing: boolean;
  overrides: Record<string, ChannelFeeRow[]>;
  missing: boolean;
  categories: { id: string; name: string; products: number }[];
  withoutCategory: number;
  canEdit: boolean;
};
type MarginResponse = {
  products: CategoryMarginProduct[];
  categories: { id: string; name: string }[];
  pricesMissing: boolean;
  settings: PriceListSettings;
  srpMissing: boolean;
  categoryFeesMissing: boolean;
};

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

/** Editor rows for one category: overridden channels show their numbers, the others the default. */
function overrideForms(defaults: ChannelFeeRow[], overrides: ChannelFeeRow[] | undefined): OverrideForm[] {
  const byKey = new Map((overrides ?? []).map((row) => [channelKey(row.channel), row]));
  return normalizeChannelFees(defaults).slice(0, CALCULATOR_CHANNELS.length).map((row) => {
    const found = byKey.get(channelKey(row.channel));
    return { ...toForm(found ? { ...found, channel: row.channel } : row), override: Boolean(found) };
  });
}

/** Green at or above the target margin, red below zero, plain in between. */
function tone(value: number | null, target: number): string {
  if (value == null) return "";
  if (value >= target) return "up";
  if (value < 0) return "dn";
  return "";
}

/** Local stand-in for the AJ-32 helper the category fee module no longer exports. This panel is not mounted. */
function resolveCategoryFees(defaults: readonly ChannelFeeRow[], overrides?: readonly ChannelFeeRow[]) {
  const base = normalizeChannelFees(defaults).slice(0, CALCULATOR_CHANNELS.length);
  const byKey = new Map<string, ChannelFeeRow>();
  for (const row of overrides ?? []) {
    const key = channelKey(row.channel);
    if (key && !byKey.has(key)) byKey.set(key, row);
  }
  let overridden = false;
  const fees = base.map((row) => {
    const found = byKey.get(channelKey(row.channel));
    if (!found) return row;
    overridden = true;
    return { ...found, channel: row.channel };
  });
  return { fees, overridden };
}

const STATUS_LABEL: Record<CategoryMarginRow["status"], string> = {
  ok: "",
  noHpp: "Belum ada HPP",
  noPrice: "Belum ada SRP atau harga jual",
  noBoth: "Belum ada HPP dan harga jual",
};

function FeeInputs({ row, disabled, onChange }: { row: FeeForm; disabled: boolean; onChange: (change: Partial<FeeForm>) => void }) {
  return (
    <>
      <td className="n" data-label="Admin %"><input aria-label={"Admin " + row.channel} type="number" min="0" step="0.01" value={row.admin} disabled={disabled} onChange={(event) => onChange({ admin: event.target.value })} style={{ width: 100 }} /></td>
      <td className="n" data-label="Pembayaran %"><input aria-label={"Pembayaran " + row.channel} type="number" min="0" step="0.01" value={row.payment} disabled={disabled} onChange={(event) => onChange({ payment: event.target.value })} style={{ width: 100 }} /></td>
      <td className="n" data-label="Layanan %"><input aria-label={"Layanan " + row.channel} type="number" min="0" step="0.01" value={row.service} disabled={disabled} onChange={(event) => onChange({ service: event.target.value })} style={{ width: 100 }} /></td>
      <td className="n" data-label="Tetap per pesanan"><input aria-label={"Tetap " + row.channel} type="number" min="0" step="1" value={row.fixed} disabled={disabled} onChange={(event) => onChange({ fixed: event.target.value })} style={{ width: 110 }} /></td>
    </>
  );
}

/**
 * Kategori (AJ-32): default platform fees, platform fees per category, and the profit margin per
 * channel of every product that has a category. Harga jual comes from the price list (SRP and the
 * channel discounts); without a saved SRP the order-history price stands in for it.
 */
export function CategoryMarginPanel({ refresh = 0 }: { refresh?: number }) {
  const [feeForm, setFeeForm] = useState<FeeForm[]>(() => zeroChannelFees().map(toForm));
  const [canEdit, setCanEdit] = useState(false);
  const [feesMissing, setFeesMissing] = useState(false);
  const [catFees, setCatFees] = useState<CategoryFeesResponse | null>(null);
  const [overrides, setOverrides] = useState<Record<string, ChannelFeeRow[]>>({});
  const [editCategory, setEditCategory] = useState("");
  const [overrideForm, setOverrideForm] = useState<OverrideForm[]>([]);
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
    Promise.all([api<FeesResponse>("/api/channel-fees"), api<MarginResponse>("/api/category-margin"), api<CategoryFeesResponse>("/api/category-fees")])
      .then(([fees, margin, perCategory]) => {
        if (cancel) return;
        setFeeForm(normalizeChannelFees(fees.fees).map(toForm));
        setCanEdit(fees.canEdit);
        setFeesMissing(fees.missing);
        setData(margin);
        setCatFees(perCategory);
        setOverrides(perCategory.overrides);
        const first = perCategory.categories[0]?.id ?? "";
        setEditCategory(first);
        setOverrideForm(overrideForms(normalizeChannelFees(fees.fees), perCategory.overrides[first]));
      })
      .catch((err: Error) => { if (!cancel) setError(err.message); })
      .finally(() => { if (!cancel) setLoading(false); });
    return () => { cancel = true; };
  }, []);

  useEffect(() => {
    if (refresh === 0) return;
    let cancel = false;
    Promise.all([api<MarginResponse>("/api/category-margin"), api<CategoryFeesResponse>("/api/category-fees")])
      .then(([margin, perCategory]) => {
        if (cancel) return;
        setData(margin);
        setCatFees(perCategory);
      })
      .catch((err: Error) => { if (!cancel) setError(err.message); });
    return () => { cancel = true; };
  }, [refresh]);

  const defaults = useMemo(() => feeForm.map(toFee), [feeForm]);
  // Live overrides: what is saved, with the category being edited replaced by the editor.
  const liveOverrides = useMemo(() => {
    if (!editCategory) return overrides;
    return { ...overrides, [editCategory]: overrideForm.filter((row) => row.override).map(toFee) };
  }, [overrides, editCategory, overrideForm]);
  const products = useMemo(() => (data?.products ?? []).map((product) => {
    const resolved = resolveCategoryFees(defaults, liveOverrides[product.categoryId]);
    return { ...product, fees: resolved.fees, feeSource: resolved.overridden ? "category" as const : "default" as const };
  }), [data, defaults, liveOverrides]);
  const targetPct = target.trim() && Number.isFinite(Number(target)) ? Number(target) : DEFAULT_TARGET_MARGIN_PCT;
  const settings = data?.settings ?? defaultPriceListSettings();
  const rows = useMemo(
    () => categoryMarginRows(products, defaults, { excludePpn, targetMarginPct: targetPct, settings }),
    [products, defaults, excludePpn, targetPct, settings],
  );
  const shownRows = useMemo(() => filterCategoryMarginRows(rows, { categoryId, q }), [rows, categoryId, q]);
  const summary = useMemo(() => summarizeCategories(shownRows, defaults.map((fee) => fee.channel)), [shownRows, defaults]);
  const paged = useClientPage(shownRows, "category-margin", 25);
  const summaryPaged = useClientPage(summary, "category-margin-summary", 10);
  const channels = defaults.map((fee) => fee.channel);
  const simulated = shownRows.filter((row) => row.status === "ok").length;
  const fromHistory = shownRows.filter((row) => row.priceBasis === "history").length;
  const editingName = catFees?.categories.find((item) => item.id === editCategory)?.name ?? "";
  const savedForEditing = overrides[editCategory] ?? [];
  const editorDirty = JSON.stringify(overrideForm.filter((row) => row.override).map(toFee)) !== JSON.stringify(overrideForms(defaults, savedForEditing).filter((row) => row.override).map(toFee));

  function patch(index: number, change: Partial<FeeForm>) {
    setFeeForm((current) => current.map((row, rowIndex) => rowIndex === index ? { ...row, ...change } : row));
    // Channels that follow the default show the new default numbers right away.
    setOverrideForm((current) => current.map((row, rowIndex) => rowIndex === index && !row.override ? { ...row, ...change } : row));
  }

  function patchOverride(index: number, change: Partial<OverrideForm>) {
    setOverrideForm((current) => current.map((row, rowIndex) => {
      if (rowIndex !== index) return row;
      if (change.override === false) return { ...toForm(defaults[index] ?? toFee(row)), channel: row.channel, override: false };
      return { ...row, ...change };
    }));
  }

  function pickCategory(id: string) {
    if (editorDirty && !window.confirm("Biaya kategori " + editingName + " belum disimpan. Pindah kategori dan buang perubahan?")) return;
    setEditCategory(id);
    setOverrideForm(overrideForms(defaults, overrides[id]));
  }

  async function saveFees() {
    const submitted = feeForm;
    setSavingFees(true);
    try {
      const saved = await api<{ fees: ChannelFeeRow[] }>("/api/channel-fees", { method: "PUT", body: JSON.stringify({ fees: submitted.map(toFee) }) });
      setFeeForm((current) => current === submitted ? normalizeChannelFees(saved.fees).map(toForm) : current);
      setFeesMissing(false);
      reportedOk("Biaya default disimpan. Kategori tanpa biaya khusus dan Calculator memakai angka ini.");
    } catch (err) {
      reported(err, "Gagal menyimpan biaya platform.");
    } finally {
      setSavingFees(false);
    }
  }

  async function saveCategoryFees() {
    if (!editCategory) return;
    setSavingFees(true);
    try {
      await api("/api/category-fees", {
        method: "PUT",
        body: JSON.stringify({
          categoryId: editCategory,
          channels: overrideForm.map((row) => ({ ...toFee(row), override: row.override })),
        }),
      });
      setOverrides((current) => ({ ...current, [editCategory]: overrideForm.filter((row) => row.override).map(toFee) }));
      reportedOk("Biaya platform kategori " + editingName + " disimpan.");
    } catch (err) {
      reported(err, "Gagal menyimpan biaya kategori.");
    } finally {
      setSavingFees(false);
    }
  }

  if (loading) return <div className="note mt"><Spinner /> Memuat biaya dan simulasi margin…</div>;

  return (
    <div className="grid mt">
      {error ? <div className="badbox">{error}</div> : null}

      <section className="card">
        <div className="th3">
          <b>Biaya platform per kategori</b>
          <span className="sp" style={{ flex: 1 }} />
          {canEdit ? <ActionButton className="btn pri" disabled={!editCategory || !editorDirty || savingFees || catFees?.missing} onClick={saveCategoryFees}>Simpan biaya kategori</ActionButton> : null}
        </div>
        <p className="small mut">
          Centang Khusus untuk channel yang biayanya berbeda di kategori ini. Channel yang tidak dicentang mengikuti biaya default di bawah.
          Persen biaya dihitung dari nilai penjualan; Tetap adalah rupiah sekali per pesanan.
          {canEdit ? "" : " Hanya Super Admin, Admin, atau pemegang izin kelola produk yang bisa menyimpan."}
        </p>
        {catFees?.missing ? <div className="warnbox mt">Tabel biaya per kategori belum dibuat di database (supabase/migrations/0036_aj32_category_fees.sql). Semua kategori memakai biaya default, dan biaya kategori belum bisa disimpan.</div> : null}
        {catFees && !catFees.categories.length ? <div className="note mt">Belum ada kategori aktif. Tambahkan kategori di atas.</div> : null}
        {catFees && catFees.withoutCategory > 0 ? <div className="note mt">{catFees.withoutCategory} produk aktif belum punya kategori. Atur di Master Produk (ubah satu produk, centang beberapa lalu Terapkan, atau impor Excel dengan kolom Kategori).</div> : null}
        {catFees?.categories.length ? (
          <>
            <div className="filters mt">
              <div className="f">
                <label htmlFor="cf-cat">Kategori</label>
                <select id="cf-cat" value={editCategory} onChange={(event) => pickCategory(event.target.value)}>
                  {catFees.categories.map((item) => (
                    <option key={item.id} value={item.id}>{item.name} · {item.products} produk{(overrides[item.id] ?? []).length ? " · biaya khusus" : ""}</option>
                  ))}
                </select>
              </div>
            </div>
            <TableShell>
              <div className="tscroll">
                <table className="cards">
                  <thead>
                    <tr>
                      <th>Channel</th>
                      <th>Khusus</th>
                      <th className="n">Admin %</th>
                      <th className="n">Pembayaran %</th>
                      <th className="n">Layanan/program %</th>
                      <th className="n">Tetap / pesanan (Rp)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {overrideForm.map((row, index) => (
                      <tr key={row.channel}>
                        <td data-label="Channel">{row.channel}{row.override ? null : <div className="small mut">ikut default</div>}</td>
                        <td data-label="Khusus"><input type="checkbox" aria-label={"Biaya khusus " + row.channel} checked={row.override} disabled={savingFees} onChange={(event) => patchOverride(index, { override: event.target.checked })} /></td>
                        <FeeInputs row={row} disabled={savingFees || !row.override} onChange={(change) => patchOverride(index, change)} />
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </TableShell>
          </>
        ) : null}
      </section>

      <section className="card">
        <div className="th3">
          <b>Biaya platform default</b>
          <span className="sp" style={{ flex: 1 }} />
          {canEdit ? <ActionButton className="btn" onClick={saveFees}>Simpan biaya default</ActionButton> : null}
        </div>
        <p className="small mut">
          Template untuk semua kategori: dipakai untuk channel yang tidak diberi biaya khusus, untuk produk tanpa kategori, dan sebagai isian awal biaya di Calculator.
          {canEdit ? "" : " Anda bisa mengubah angka untuk melihat simulasi, tetapi hanya Admin atau pemegang izin kelola produk yang bisa menyimpannya."}
        </p>
        {feesMissing ? <div className="warnbox mt">Tabel biaya default belum dibuat di database (supabase/migrations/0034_aj30_channel_fees_category_margin.sql). Angka di bawah 0 dan belum bisa disimpan.</div> : null}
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
                    <FeeInputs row={row} disabled={savingFees} onChange={(change) => patch(index, change)} />
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </TableShell>
      </section>

      <section className="card">
        <h3>Perkiraan profit margin per produk <small>{simulated} dari {shownRows.length} produk bisa dihitung</small></h3>
        <p className="small mut">
          Hanya produk yang sudah punya kategori. Margin = harga jual − HPP − biaya platform kategori, per unit, dibagi revenue.
          Harga jual dari Price List: marketplace = SRP, Website dan POS = SRP dikurangi diskon channel ({formatNumber(settings.discounts.website, 2)}% dan {formatNumber(settings.discounts.pos, 2)}%).
          Produk tanpa SRP memakai harga jual tertinggi 3 bulan terakhir sebagai SRP (ditandai Histori). HPP = HPP inkl. PPN dari master. Tanpa marketing, diskon, voucher, afiliasi, dan packing; untuk itu pakai Calculator.
          Harga Internal dan Offline (tanpa biaya platform) ada di Price List.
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
        {fromHistory ? <div className="note mt">{fromHistory} produk belum punya SRP; harga histori dipakai sebagai SRP. Isi SRP di menu Price List agar angka ini mengikuti price list.</div> : null}
        {data?.srpMissing ? <div className="warnbox mt">Tabel Price List belum ada (supabase/migrations/0035_aj31_price_list.sql), jadi semua produk memakai harga histori.</div> : null}
        {data?.pricesMissing ? <div className="warnbox mt">Fungsi harga histori belum ada di database (supabase/migrations/0034_aj30_channel_fees_category_margin.sql). Produk tanpa SRP belum bisa dihitung.</div> : null}
        {channelFeesAreZero(defaults) && !Object.values(liveOverrides).some((list) => list.length) ? <div className="warnbox mt">Semua biaya platform masih 0, jadi margin di bawah belum realistis.</div> : null}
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
                    <th className="n">Dihitung</th>
                    {channels.map((channel) => <th key={channel} className="n">{channel}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {summaryPaged.shown.map((item) => (
                    <tr key={item.categoryId}>
                      <td data-label="Kategori">{item.categoryName}{(liveOverrides[item.categoryId] ?? []).length ? <div className="small mut">biaya khusus</div> : <div className="small mut">biaya default</div>}</td>
                      <td className="n" data-label="Produk">{item.products}</td>
                      <td className="n" data-label="Dihitung">{item.simulated}</td>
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
          <h3>Margin per produk <small>% margin, laba per unit, dan harga jual per channel, target {formatNumber(targetPct, 2)}%</small></h3>
          <TableShell>
            <div className="tscroll">
              <table className="cards">
                <thead>
                  <tr>
                    <th>Produk</th>
                    <th className="n">{excludePpn ? "HPP tanpa PPN" : "HPP inkl. PPN"}</th>
                    <th className="n">SRP</th>
                    {channels.map((channel) => <th key={channel} className="n">{channel}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {paged.shown.map((row) => {
                    const base = row.srp != null && row.srp > 0 ? row.srp : row.price;
                    return (
                      <tr key={row.sku}>
                        <td data-label="Produk"><b>{row.name || row.sku}</b><div className="small mut">{row.sku} · {row.categoryName}</div></td>
                        <td className="n" data-label="HPP">{row.hpp == null ? "—" : rp(excludePpn ? row.hpp / HPP_PPN_FACTOR : row.hpp)}</td>
                        <td className="n" data-label="SRP" title={row.priceBasis === "history" && row.priceMonth ? "Harga histori " + row.priceMonth.slice(0, 7) : undefined}>
                          {base == null ? "—" : rp(base)}
                          {row.priceBasis === "history" ? <div className="small mut">Histori</div> : null}
                        </td>
                        {row.status !== "ok"
                          ? <td colSpan={channels.length} className="mut" data-label="Margin">{STATUS_LABEL[row.status]}</td>
                          : row.cells.map((cell) => (
                            <td key={cell.channel} className={"n " + tone(cell.marginPct, targetPct)} data-label={cell.channel}>
                              {cell.marginPct == null ? "—" : formatNumber(cell.marginPct, 2) + "%"}
                              <div className="small mut">{rp(cell.profit)}{cell.price !== base ? " · @" + rp(cell.price) : ""}</div>
                            </td>
                          ))}
                      </tr>
                    );
                  })}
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
