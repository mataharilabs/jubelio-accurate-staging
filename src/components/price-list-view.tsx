"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ActionButton, reported, reportedOk, Spinner, TableShell } from "@/components/ui/feedback";
import { Pager, useClientPage } from "@/components/ui/pager";
import { api } from "@/lib/api-client";
import { HPP_PPN_FACTOR } from "@/lib/domain/phase3";
import { formatNumber, rp } from "@/lib/format";
import {
  channelLabel,
  DEFAULT_PRICE_LIST_TARGET_MARGIN,
  filterPriceListProducts,
  MARKETPLACE_FEE_CHOICES,
  normalizePriceListSettings,
  parseSrpInput,
  PRICE_LIST_CHANNELS,
  priceListRows,
  ROUNDING_MODES,
  ROUNDING_STEPS,
  type MarketplaceFeeChoice,
  type PriceListCell,
  type PriceListChannelId,
  type PriceListProduct,
  type PriceListSettings,
  type RoundingMode,
} from "@/lib/pricelist/pricing";
import type { ChannelFeeInput } from "@/lib/domain/profit-calculator";

type State = {
  products: PriceListProduct[];
  brands: { id: string; name: string }[];
  categories: { id: string; name: string }[];
  settings: PriceListSettings;
  fees: ChannelFeeInput[];
  tablesMissing: boolean;
  categoryFeesMissing: boolean;
  canEdit: boolean;
};

type SettingsForm = {
  discounts: Record<PriceListChannelId, string>;
  roundingStep: string;
  roundingMode: RoundingMode;
  marketplaceFee: MarketplaceFeeChoice;
};

function toSettingsForm(settings: PriceListSettings): SettingsForm {
  const discounts = {} as Record<PriceListChannelId, string>;
  for (const channel of PRICE_LIST_CHANNELS) discounts[channel.id] = String(settings.discounts[channel.id]);
  return { discounts, roundingStep: String(settings.roundingStep), roundingMode: settings.roundingMode, marketplaceFee: settings.marketplaceFee };
}

function fromSettingsForm(form: SettingsForm): PriceListSettings {
  return normalizePriceListSettings({ discounts: form.discounts, roundingStep: form.roundingStep, roundingMode: form.roundingMode, marketplaceFee: form.marketplaceFee });
}

function tone(value: number | null, target: number): string {
  if (value == null) return "";
  if (value >= target) return "up";
  if (value < 0) return "dn";
  return "";
}

const NOTICE = "Margin = harga jual − HPP − biaya platform, per unit, dibagi revenue. HPP = HPP inkl. PPN dari master produk. Biaya platform = biaya kategori produk (menu Kategori). Produk tanpa kategori belum punya margin: tentukan kategorinya dulu di Master Produk. Internal dan Offline tanpa biaya platform. Tanpa marketing, voucher, afiliasi, dan packing; untuk itu pakai Calculator.";

export function PriceListView() {
  const [state, setState] = useState<State | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [form, setForm] = useState<SettingsForm | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [brandId, setBrandId] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [q, setQ] = useState("");
  const [missingOnly, setMissingOnly] = useState(false);
  const [excludePpn, setExcludePpn] = useState(false);
  const [target, setTarget] = useState(String(DEFAULT_PRICE_LIST_TARGET_MARGIN));
  const [pdfChannels, setPdfChannels] = useState<PriceListChannelId[]>(["marketplace", "tier1"]);
  const [pdfTitle, setPdfTitle] = useState("Price List");
  const [pdfNote, setPdfNote] = useState("");
  const [busy, setBusy] = useState(false);
  const fileInput = useRef<HTMLInputElement | null>(null);

  async function load() {
    setLoading(true);
    try {
      const result = await api<State>("/api/price-list");
      setState(result);
      setForm(toSettingsForm(result.settings));
      setDrafts({});
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Gagal memuat price list.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  const liveSettings = useMemo(() => (form ? fromSettingsForm(form) : state?.settings ?? normalizePriceListSettings(null)), [form, state]);
  const settingsDirty = useMemo(() => {
    if (!state || !form) return false;
    return JSON.stringify(liveSettings) !== JSON.stringify(state.settings);
  }, [liveSettings, state, form]);
  const targetPct = target.trim() && Number.isFinite(Number(target)) ? Number(target) : DEFAULT_PRICE_LIST_TARGET_MARGIN;

  const draftState = useMemo(() => {
    const invalid = new Set<string>();
    const changed: { sku: string; srp: number | null }[] = [];
    for (const product of state?.products ?? []) {
      const draft = drafts[product.sku];
      if (draft === undefined) continue;
      const parsed = parseSrpInput(draft);
      if (!parsed.ok) invalid.add(product.sku);
      else if (parsed.srp !== product.srp) changed.push({ sku: product.sku, srp: parsed.srp });
    }
    return { invalid, changed };
  }, [drafts, state]);

  const products = useMemo(() => (state?.products ?? []).map((product) => {
    const draft = drafts[product.sku];
    if (draft === undefined) return product;
    const parsed = parseSrpInput(draft);
    return parsed.ok ? { ...product, srp: parsed.srp } : product;
  }), [state, drafts]);

  const filter = useMemo(() => ({ brandId, categoryId, q, missingSrpOnly: missingOnly }), [brandId, categoryId, q, missingOnly]);
  const shown = useMemo(() => filterPriceListProducts(products, filter), [products, filter]);
  const rows = useMemo(
    () => priceListRows(shown, liveSettings, [], { excludePpn, targetMarginPct: targetPct }),
    [shown, liveSettings, excludePpn, targetPct],
  );
  const paged = useClientPage(rows, "price-list", 25);
  const withSrp = shown.filter((product) => product.srp != null && product.srp > 0).length;
  const noCategory = shown.filter((product) => product.feeStatus === "noCategory").length;
  const incompleteFees = shown.filter((product) => product.feeStatus === "incomplete").length;
  const unsaved = settingsDirty || draftState.changed.length > 0;

  function resetPage() {
    paged.setPage(0);
  }

  async function saveSettings() {
    if (!form) return;
    try {
      await api("/api/price-list/settings", { method: "PUT", body: JSON.stringify({ settings: fromSettingsForm(form) }) });
      reportedOk("Pengaturan price list disimpan.");
      await load();
    } catch (err) {
      reported(err, "Gagal menyimpan pengaturan.");
    }
  }

  async function saveDrafts() {
    if (draftState.invalid.size) {
      reported(new Error("Ada SRP yang tidak valid. Perbaiki sel yang bertanda merah."));
      return;
    }
    try {
      const result = await api<{ saved: number }>("/api/price-list/srp", { method: "PUT", body: JSON.stringify({ items: draftState.changed }) });
      reportedOk(result.saved + " SRP disimpan.");
      await load();
    } catch (err) {
      reported(err, "Gagal menyimpan SRP.");
    }
  }

  async function fillSuggestions() {
    try {
      const result = await api<{ suggestions: { sku: string; price: number }[]; missing: boolean }>("/api/price-list/suggestions");
      if (result.missing) {
        reported(new Error("Fungsi saran harga belum ada di database. Jalankan supabase/migrations/0035_aj31_price_list.sql."));
        return;
      }
      const have = new Set((state?.products ?? []).filter((product) => product.srp != null && product.srp > 0).map((product) => product.sku));
      const next = { ...drafts };
      let count = 0;
      for (const item of result.suggestions) {
        if (have.has(item.sku) || next[item.sku] !== undefined) continue;
        if (!(state?.products ?? []).some((product) => product.sku === item.sku)) continue;
        next[item.sku] = String(Math.round(item.price));
        count += 1;
      }
      setDrafts(next);
      reportedOk(count ? count + " saran harga diisi sebagai draf. Periksa lalu klik Simpan SRP." : "Tidak ada saran baru: semua produk yang punya riwayat penjualan sudah punya SRP.");
    } catch (err) {
      reported(err, "Gagal membaca saran harga.");
    }
  }

  async function importFile(file: File) {
    setBusy(true);
    try {
      const body = new FormData();
      body.set("file", file);
      const response = await fetch("/api/price-list/import", { method: "POST", body });
      const payload = await response.json().catch(() => ({ error: "Respons tidak valid." })) as { error?: string; saved?: number; unknownCount?: number; invalidCount?: number; emptySrp?: number };
      if (!response.ok) throw new Error(payload.error || "Gagal impor.");
      const notes = [
        payload.unknownCount ? payload.unknownCount + " SKU tidak dikenal dilewati" : "",
        payload.invalidCount ? payload.invalidCount + " baris SRP tidak valid dilewati" : "",
        payload.emptySrp ? payload.emptySrp + " baris tanpa SRP tidak mengubah apa pun" : "",
      ].filter(Boolean).join(", ");
      reportedOk((payload.saved ?? 0) + " SRP diimpor." + (notes ? " " + notes + "." : ""));
      await load();
    } catch (err) {
      reported(err, "Gagal impor.");
    } finally {
      setBusy(false);
      if (fileInput.current) fileInput.current.value = "";
    }
  }

  async function downloadPdf() {
    setBusy(true);
    try {
      const response = await fetch("/api/price-list/pdf", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ channels: pdfChannels, brandId, categoryId, q, title: pdfTitle, note: pdfNote }),
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => ({ error: "Gagal membuat PDF." })) as { error?: string };
        throw new Error(payload.error || "Gagal membuat PDF.");
      }
      const skipped = Number(response.headers.get("X-Price-List-Skipped") ?? 0);
      const count = Number(response.headers.get("X-Price-List-Rows") ?? 0);
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "price-list.pdf";
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      reportedOk("PDF dibuat: " + count + " produk." + (skipped ? " " + skipped + " produk tanpa SRP tidak dicetak." : ""));
    } catch (err) {
      reported(err, "Gagal membuat PDF.");
    } finally {
      setBusy(false);
    }
  }

  function togglePdfChannel(id: PriceListChannelId) {
    setPdfChannels((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);
  }

  if (loading && !state) return <div className="note"><Spinner /> Memuat price list…</div>;
  if (!state || !form) return <div className="badbox">{error || "Price list tidak bisa dimuat."}</div>;

  const canEdit = state.canEdit;
  const exportQuery = "?brand=" + encodeURIComponent(brandId) + "&category=" + encodeURIComponent(categoryId) + "&q=" + encodeURIComponent(q);

  return (
    <div className="grid">
      <div className="note">
        SRP dipakai untuk marketplace (Shopee, TikTok Shop, Tokopedia, Lazada, Blibli). Website, POS, Internal, Offline Tier 1, Offline Tier 2, dan Offline Distributor = SRP dikurangi diskon channel, lalu dibulatkan. Margin dihitung per channel dari HPP dan biaya platform channel itu. {NOTICE}
      </div>
      {error ? <div className="badbox">{error}</div> : null}
      {state.tablesMissing ? <div className="warnbox">Tabel Price List belum dibuat di database (supabase/migrations/0035_aj31_price_list.sql). SRP belum bisa dibaca atau disimpan, dan diskon channel memakai angka bawaan.</div> : null}
      {state.categoryFeesMissing ? <div className="warnbox">Biaya per kategori belum aktif (supabase/migrations/0036_aj32_category_fees.sql belum dijalankan), jadi margin belum bisa dihitung.</div> : null}
      {noCategory > 0 ? <div className="note">{noCategory} produk belum punya kategori, margin tidak ditampilkan. Tentukan kategori dulu di Master Produk.</div> : null}
      {incompleteFees > 0 ? <div className="note">{incompleteFees} produk memakai kategori yang biaya platformnya belum lengkap, margin tidak ditampilkan. Lengkapi lewat Ubah di menu Kategori.</div> : null}

      <section className="card">
        <div className="th3">
          <b>Diskon per channel</b>
          <span className="sp" style={{ flex: 1 }} />
          {canEdit ? <ActionButton className="btn pri" disabled={!settingsDirty} onClick={saveSettings}>Simpan pengaturan</ActionButton> : null}
        </div>
        <p className="small mut">
          Diskon dihitung dari SRP. Marketplace selalu = SRP. Pembulatan berlaku untuk semua channel selain Marketplace.
          {canEdit ? "" : " Hanya Super Admin, Admin, atau pemegang izin kelola produk yang bisa menyimpan; Anda tetap bisa mengubah angka untuk melihat pratinjau."}
        </p>
        <div className="filters">
          {PRICE_LIST_CHANNELS.filter((channel) => channel.id !== "marketplace").map((channel) => (
            <div className="f" key={channel.id}>
              <label htmlFor={"pl-disc-" + channel.id}>{channel.label} (%)</label>
              <input id={"pl-disc-" + channel.id} type="number" min="0" max="100" step="0.1" value={form.discounts[channel.id]} style={{ width: 120 }} onChange={(event) => setForm({ ...form, discounts: { ...form.discounts, [channel.id]: event.target.value } })} />
            </div>
          ))}
          <div className="f">
            <label htmlFor="pl-step">Pembulatan ke</label>
            <select id="pl-step" value={form.roundingStep} onChange={(event) => setForm({ ...form, roundingStep: event.target.value })}>
              {ROUNDING_STEPS.map((step) => <option key={step} value={String(step)}>Rp{step.toLocaleString("id-ID")}</option>)}
              {(ROUNDING_STEPS as readonly number[]).includes(Number(form.roundingStep)) ? null : <option value={form.roundingStep}>Rp{Number(form.roundingStep).toLocaleString("id-ID")}</option>}
            </select>
          </div>
          <div className="f">
            <label htmlFor="pl-mode">Arah pembulatan</label>
            <select id="pl-mode" value={form.roundingMode} onChange={(event) => setForm({ ...form, roundingMode: event.target.value as RoundingMode })}>
              {ROUNDING_MODES.map((mode) => <option key={mode.id} value={mode.id}>{mode.label}</option>)}
            </select>
          </div>
          <div className="f">
            <label htmlFor="pl-mkt">Biaya marketplace untuk margin</label>
            <select id="pl-mkt" value={form.marketplaceFee} onChange={(event) => setForm({ ...form, marketplaceFee: event.target.value as MarketplaceFeeChoice })}>
              {MARKETPLACE_FEE_CHOICES.map((choice) => <option key={choice.id} value={choice.id}>{choice.label}</option>)}
            </select>
          </div>
        </div>
      </section>

      <section className="card">
        <h3>Price list <small>{shown.length} produk, {withSrp} punya SRP</small></h3>
        <div className="filters">
          <div className="f">
            <label htmlFor="pl-brand">Brand</label>
            <select id="pl-brand" value={brandId} onChange={(event) => { setBrandId(event.target.value); resetPage(); }}>
              <option value="">Semua brand</option>
              <option value="none">Tanpa brand</option>
              {state.brands.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </div>
          <div className="f">
            <label htmlFor="pl-cat">Kategori</label>
            <select id="pl-cat" value={categoryId} onChange={(event) => { setCategoryId(event.target.value); resetPage(); }}>
              <option value="">Semua kategori</option>
              <option value="none">Tanpa kategori</option>
              {state.categories.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </div>
          <div className="f grow"><label htmlFor="pl-q">Cari</label><input id="pl-q" value={q} placeholder="SKU, nama, atau brand" onChange={(event) => { setQ(event.target.value); resetPage(); }} /></div>
          <div className="f"><label htmlFor="pl-target">Target margin (%)</label><input id="pl-target" type="number" step="0.1" value={target} style={{ width: 110 }} onChange={(event) => setTarget(event.target.value)} /></div>
          <label className="small" style={{ display: "inline-flex", alignItems: "center", gap: 6, minHeight: 32 }}>
            <input type="checkbox" checked={excludePpn} onChange={(event) => setExcludePpn(event.target.checked)} /> Exclude PPN
          </label>
          <label className="small" style={{ display: "inline-flex", alignItems: "center", gap: 6, minHeight: 32 }}>
            <input type="checkbox" checked={missingOnly} onChange={(event) => { setMissingOnly(event.target.checked); resetPage(); }} /> Hanya yang belum ada SRP
          </label>
        </div>
        {excludePpn ? <p className="small mut mt">Exclude PPN aktif: harga dan HPP dibagi 1,11 untuk margin, seperti Dashboard. Biaya platform tidak dibagi 1,11. Harga yang ditampilkan dan dicetak tetap harga jual.</p> : null}
        {canEdit ? (
          <div className="filters mt">
            <ActionButton className="btn pri" disabled={!draftState.changed.length} onClick={saveDrafts}>Simpan SRP{draftState.changed.length ? " (" + draftState.changed.length + ")" : ""}</ActionButton>
            <button type="button" className="btn" disabled={!draftState.changed.length} onClick={() => setDrafts({})}>Batalkan draf</button>
            <ActionButton className="btn" title="Isi draf SRP produk yang masih kosong dari harga jual 3 bulan terakhir. Tidak disimpan sebelum Anda klik Simpan SRP." onClick={fillSuggestions}>Saran SRP dari riwayat penjualan</ActionButton>
            <button type="button" className="btn" disabled={busy} onClick={() => fileInput.current?.click()}>Impor SRP (Excel)</button>
            <input ref={fileInput} type="file" accept=".xlsx,.xls" style={{ display: "none" }} onChange={(event) => { const file = event.target.files?.[0]; if (file) void importFile(file); }} />
            <a className="btn" href={"/api/price-list/xlsx" + exportQuery}>Unduh Excel</a>
            {draftState.invalid.size ? <span className="small dn">{draftState.invalid.size} SRP tidak valid</span> : null}
          </div>
        ) : <div className="filters mt"><a className="btn" href={"/api/price-list/xlsx" + exportQuery}>Unduh Excel</a></div>}
        <TableShell loading={loading}>
          <div className="tscroll">
            <table className="cards">
              <thead>
                <tr>
                  <th>Produk</th>
                  <th className="n">{excludePpn ? "HPP tanpa PPN" : "HPP inkl. PPN"}</th>
                  {PRICE_LIST_CHANNELS.map((channel) => (
                    <th key={channel.id} className="n">
                      {channel.id === "marketplace" ? "Marketplace (SRP)" : channel.label}
                      {channel.id === "marketplace" ? null : <div className="small mut">diskon {formatNumber(liveSettings.discounts[channel.id], 2)}%</div>}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {paged.shown.map((row) => (
                  <tr key={row.sku}>
                    <td data-label="Produk">
                      <b>{row.name || row.sku}</b>
                      <div className="small mut">{[row.sku, row.brandName, row.categoryName ?? "Tanpa kategori"].filter(Boolean).join(" · ")}</div>
                      {row.feeStatus === "noCategory" ? <div className="small"><span className="pill p-warn">Tentukan kategori dulu</span></div> : null}
                      {row.feeStatus === "incomplete" ? <div className="small"><span className="pill p-warn">Biaya kategori belum lengkap</span></div> : null}
                    </td>
                    <td className="n" data-label="HPP">{row.hpp == null ? <span className="mut">Belum ada HPP</span> : rp(excludePpn ? row.hpp / HPP_PPN_FACTOR : row.hpp)}</td>
                    {PRICE_LIST_CHANNELS.map((channel) => {
                      const cell: PriceListCell | undefined = row.cells.find((item) => item.channel === channel.id);
                      const isSrp = channel.id === "marketplace";
                      const draft = drafts[row.sku];
                      const bad = draftState.invalid.has(row.sku);
                      return (
                        <td key={channel.id} className="n" data-label={channelLabel(channel.id)}>
                          {isSrp && canEdit ? (
                            <input
                              aria-label={"SRP " + row.sku}
                              type="number"
                              min="0"
                              step="1"
                              placeholder="SRP"
                              value={draft ?? (state.products.find((product) => product.sku === row.sku)?.srp ?? "")}
                              style={{ width: 120, textAlign: "right", borderColor: bad ? "var(--bad)" : draft !== undefined ? "var(--pri)" : undefined }}
                              onChange={(event) => setDrafts({ ...drafts, [row.sku]: event.target.value })}
                            />
                          ) : cell ? <b>{rp(cell.price)}</b> : <span className="mut">{isSrp ? "Belum ada SRP" : "—"}</span>}
                          {cell ? (
                            <div className={"small " + tone(cell.marginPct, targetPct)}>
                              {cell.marginPct == null ? <span className="mut">—</span> : formatNumber(cell.marginPct, 2) + "%"}
                              {cell.profit == null ? null : <span className="mut"> · {rp(cell.profit)}</span>}
                            </div>
                          ) : null}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager page={paged.page} pageSize={paged.pageSize} total={paged.total} shown={paged.shown.length} onPage={paged.setPage} onPageSize={paged.setPageSize} />
        </TableShell>
        {!state.products.length ? <div className="note mt">Belum ada produk aktif.</div> : null}
      </section>

      <section className="card">
        <h3>Cetak PDF <small>harga saja, tanpa HPP dan margin</small></h3>
        <p className="small mut">
          PDF memakai filter Brand, Kategori, dan Cari di atas, hanya produk yang sudah punya SRP, dan data yang sudah disimpan.
          Pilih kolom harga yang ikut, misalnya SRP dan Offline Tier 1 saja untuk reseller.
        </p>
        {unsaved ? <div className="warnbox mt">Ada perubahan SRP atau pengaturan yang belum disimpan. PDF memakai data yang tersimpan.</div> : null}
        <div className="filters mt">
          {PRICE_LIST_CHANNELS.map((channel) => (
            <label key={channel.id} className="small" style={{ display: "inline-flex", alignItems: "center", gap: 6, minHeight: 32 }}>
              <input type="checkbox" checked={pdfChannels.includes(channel.id)} onChange={() => togglePdfChannel(channel.id)} /> {channel.id === "marketplace" ? "Marketplace (SRP)" : channel.label}
            </label>
          ))}
        </div>
        <div className="filters mt">
          <div className="f grow"><label htmlFor="pl-title">Judul</label><input id="pl-title" maxLength={120} value={pdfTitle} onChange={(event) => setPdfTitle(event.target.value)} /></div>
          <div className="f grow"><label htmlFor="pl-note">Catatan di bawah judul (opsional)</label><input id="pl-note" maxLength={400} value={pdfNote} placeholder="Contoh: harga sudah termasuk PPN, berlaku sampai akhir bulan" onChange={(event) => setPdfNote(event.target.value)} /></div>
          <ActionButton className="btn pri" disabled={!pdfChannels.length || busy} onClick={downloadPdf}>Cetak PDF</ActionButton>
        </div>
      </section>
    </div>
  );
}
