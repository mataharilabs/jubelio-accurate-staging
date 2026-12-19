"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { apiBase, basePath, Breakdown, downloadPost, formatUpdated, ProfitTable, REVENUE_HINT } from "@/components/price-list/results";
import { ActionButton, reported, reportedOk, Spinner } from "@/components/ui/feedback";
import { api } from "@/lib/api-client";
import type { CategoryFeeRow } from "@/lib/calculator/category-fees";
import { HPP_PPN_FACTOR } from "@/lib/domain/phase3";
import { formatNumber, rp } from "@/lib/format";
import {
  blankPriceList,
  channelRowsFor,
  channelSellingPrice,
  componentHpp,
  simulatePriceList,
  typeLabel,
  type ComponentType,
  type PriceListEntry,
  type PriceListInput,
  type PriceListType,
  type QtyMode,
  type SalesChannel,
} from "@/lib/price-lists/model";

type Category = { id: string; name: string; active: boolean; fees: CategoryFeeRow[] };
type Context = { channels: SalesChannel[]; categories: Category[]; feesTableMissing: boolean; canCreate: boolean };
type ProductHit = { sku: string; name: string; hpp: number | null; categoryId: string | null };
type Part = { sku: string; name: string; hpp: number | null; qty: string };
type ChannelField = { channelId: string; sold: boolean; discount: string; moq: string; acosMode: Mode; acos: string; quantity: string; useVoucher: boolean };
type Mode = "percent" | "nominal";
type Form = {
  id: string | null;
  name: string;
  componentType: ComponentType;
  sku: string;
  categoryId: string;
  hpp: string;
  hppAuto: boolean;
  hppIncludesPpn: boolean;
  srp: string;
  target: string;
  note: string;
  storeMode: Mode;
  store: string;
  acosMode: Mode;
  acos: string;
  affiliate: string;
  packing: string;
  voucherPct: string;
  voucherMax: string;
  voucherMin: string;
  platformPct: string;
  sellerPct: string;
  ignoreVoucher: boolean;
  qtyMode: QtyMode;
  qty: string;
  excludePpn: boolean;
  parts: Part[];
  channels: ChannelField[];
};

function str(value: number | null | undefined): string {
  return value == null || !Number.isFinite(value) ? "" : String(value);
}

function parse(value: string): number | null {
  if (!value.trim()) return null;
  const parsed = Number(value.trim().replace(",", "."));
  return Number.isFinite(parsed) ? parsed : null;
}

function formFrom(input: PriceListInput, channels: readonly SalesChannel[], auto: boolean): Form {
  return {
    id: input.id ?? null,
    name: input.name,
    componentType: input.componentType ?? "single",
    sku: input.sku,
    categoryId: input.categoryId ?? "",
    hpp: str(input.hpp),
    hppAuto: auto,
    hppIncludesPpn: input.hppIncludesPpn,
    srp: str(input.srp),
    target: str(input.targetMarginPct),
    note: input.note,
    storeMode: input.storeDiscount.mode,
    store: str(input.storeDiscount.value),
    acosMode: input.acos.mode,
    acos: str(input.acos.value),
    affiliate: str(input.affiliatePct),
    packing: str(input.packingPerOrder),
    voucherPct: str(input.voucher.discountPct),
    voucherMax: str(input.voucher.maxDiscount),
    voucherMin: str(input.voucher.minSpend),
    platformPct: str(input.voucher.platformPct),
    sellerPct: str(input.voucher.sellerPct),
    ignoreVoucher: input.ignoreVoucher,
    qtyMode: input.qtyMode,
    qty: str(input.quantity),
    excludePpn: input.excludePpn,
    parts: input.components.map((part) => ({ sku: part.sku, name: part.name ?? "", hpp: part.hpp ?? null, qty: str(part.qty) })),
    channels: channelRowsFor(channels, input.channels, input).map((row) => ({
      channelId: row.channelId,
      sold: row.sold,
      discount: str(row.discountPct),
      moq: str(row.moq),
      acosMode: row.acos?.mode === "nominal" ? "nominal" : "percent",
      acos: str(row.acos?.value ?? input.acos.value),
      quantity: str(row.quantity ?? input.quantity),
      useVoucher: row.useVoucher ?? input.ignoreVoucher !== true,
    })),
  };
}

/** HPP from the components, in the PPN basis the form shows (component HPP is inkl. PPN). */
function autoHpp(form: Form): number | null {
  const inclusive = componentHpp(form.parts.map((part) => ({ sku: part.sku, hpp: part.hpp, qty: parse(part.qty) ?? 0 })));
  if (inclusive == null) return null;
  return form.hppIncludesPpn ? inclusive : Math.round(inclusive / HPP_PPN_FACTOR * 100) / 100;
}

function toInput(form: Form, type: PriceListType): PriceListInput {
  const isPriceList = type === "price_list";
  const hpp = isPriceList && form.hppAuto ? autoHpp(form) : parse(form.hpp);
  return {
    id: form.id,
    type,
    name: form.name.trim(),
    componentType: isPriceList ? form.componentType : null,
    sku: isPriceList ? (form.componentType === "single" ? form.parts[0]?.sku ?? "" : form.sku.trim()) : "",
    categoryId: form.categoryId || null,
    hpp,
    hppIncludesPpn: form.hppIncludesPpn,
    srp: parse(form.srp),
    targetMarginPct: parse(form.target) ?? 10,
    note: form.note,
    storeDiscount: { mode: form.storeMode, value: parse(form.store) ?? 0 },
    acos: { mode: form.channels[0]?.acosMode ?? form.acosMode, value: parse(form.channels[0]?.acos ?? form.acos) ?? 0 },
    affiliatePct: parse(form.affiliate) ?? 0,
    packingPerOrder: parse(form.packing) ?? 0,
    voucher: {
      discountPct: parse(form.voucherPct) ?? 0,
      maxDiscount: parse(form.voucherMax),
      minSpend: parse(form.voucherMin),
      platformPct: parse(form.platformPct) ?? 0,
      sellerPct: parse(form.sellerPct) ?? 0,
    },
    ignoreVoucher: form.channels.filter((row) => row.sold).every((row) => !row.useVoucher),
    qtyMode: form.qtyMode,
    quantity: Math.max(1, Math.round(parse(form.channels.find((row) => row.sold)?.quantity ?? form.qty) ?? 1)),
    excludePpn: form.excludePpn,
    components: isPriceList ? form.parts.map((part) => ({ sku: part.sku, qty: form.componentType === "single" ? 1 : parse(part.qty) ?? 0 })) : [],
    channels: form.channels.map((row) => ({
      channelId: row.channelId,
      sold: row.sold,
      discountPct: parse(row.discount) ?? 0,
      moq: Math.max(1, Math.round(parse(row.moq) ?? 1)),
      acos: { mode: row.acosMode, value: parse(row.acos) ?? 0 },
      quantity: Math.max(1, Math.round(parse(row.quantity) ?? 1)),
      useVoucher: row.useVoucher,
    })),
  };
}

function applyShare(other: string, edited: string, which: "platform" | "seller"): { platformPct: string; sellerPct: string } {
  const platformN = Number(which === "platform" ? edited : other);
  const sellerN = Number(which === "seller" ? edited : other);
  if (!Number.isFinite(platformN) || !Number.isFinite(sellerN) || platformN + sellerN <= 100) {
    return which === "platform" ? { platformPct: edited, sellerPct: other } : { platformPct: other, sellerPct: edited };
  }
  if (which === "platform") return { platformPct: edited, sellerPct: String(Math.max(0, 100 - platformN)) };
  return { platformPct: String(Math.max(0, 100 - sellerN)), sellerPct: edited };
}

function Seg({ value, onChange }: { value: Mode; onChange: (mode: Mode) => void }) {
  return (
    <div className="seg">
      <button type="button" className={value === "percent" ? "on" : ""} onClick={() => onChange("percent")}>%</button>
      <button type="button" className={value === "nominal" ? "on" : ""} onClick={() => onChange("nominal")}>Rp</button>
    </div>
  );
}

/**
 * Tambah / Edit / Lihat Price List atau Calculator (AJ-34). 6 card: Produk, Channel Penjualan, Marketing,
 * Co-funded Voucher, Perkiraan Profit per Channel, Simulasi Lengkap per Channel.
 */
export function PriceListForm({ type, id, view = false }: { type: PriceListType; id?: string; view?: boolean }) {
  const router = useRouter();
  const isPriceList = type === "price_list";
  const label = typeLabel(type);
  const base = basePath(type);
  const [ctx, setCtx] = useState<Context | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [entry, setEntry] = useState<PriceListEntry | null>(null);
  const [canChangeEntry, setCanChangeEntry] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<ProductHit[]>([]);
  const [searching, setSearching] = useState(false);

  useEffect(() => {
    let cancel = false;
    (async () => {
      try {
        const context = await api<Context>(apiBase(type) + "/context");
        if (cancel) return;
        setCtx(context);
        if (id) {
          const result = await api<{ entry: PriceListEntry; canChange: boolean }>(apiBase(type) + "/" + encodeURIComponent(id));
          if (cancel) return;
          setEntry(result.entry);
          setCanChangeEntry(result.canChange);
          setForm(formFrom(result.entry, context.channels, false));
        } else {
          setCanChangeEntry(context.canCreate);
          setForm(formFrom(blankPriceList(type, context.channels), context.channels, isPriceList));
        }
      } catch (err) {
        if (!cancel) setError(err instanceof Error ? err.message : "Gagal memuat data.");
      }
    })();
    return () => { cancel = true; };
  }, [type, id, isPriceList]);

  useEffect(() => {
    if (!isPriceList || view) return;
    const q = query.trim();
    if (q.length < 2) {
      setHits([]);
      return;
    }
    let cancel = false;
    const timer = window.setTimeout(() => {
      setSearching(true);
      api<{ rows: ProductHit[] }>(apiBase(type) + "/products?q=" + encodeURIComponent(q))
        .then((result) => { if (!cancel) setHits(result.rows); })
        .catch(() => { if (!cancel) setHits([]); })
        .finally(() => { if (!cancel) setSearching(false); });
    }, 250);
    return () => { cancel = true; window.clearTimeout(timer); };
  }, [query, isPriceList, view, type]);

  const input = useMemo(() => (form ? toInput(form, type) : null), [form, type]);
  const fees = useMemo(() => {
    if (!input?.categoryId || !ctx) return null;
    return ctx.categories.find((item) => item.id === input.categoryId)?.fees ?? [];
  }, [input, ctx]);
  const results = useMemo(() => (input && ctx ? simulatePriceList(input, ctx.channels, fees) : []), [input, ctx, fees]);

  if (error) return <div className="badbox">{error} <Link className="btn sm" href={base}>Kembali</Link></div>;
  if (!ctx || !form || !input) return <div className="note"><Spinner /> Memuat…</div>;

  const readOnly = view || !canChangeEntry || (entry != null && !entry.active);
  const update = (patch: Partial<Form>) => setForm((current) => (current ? { ...current, ...patch } : current));
  const channelById = new Map(ctx.channels.map((channel) => [channel.id, channel]));
  const categories = ctx.categories.filter((item) => item.active || item.id === form.categoryId);
  const computedHpp = isPriceList ? autoHpp(form) : null;
  const shareSum = (parse(form.platformPct) ?? 0) + (parse(form.sellerPct) ?? 0);
  const okResults = results.filter((result) => result.simulation);
  const missingFeeChannels = form.categoryId ? results.filter((result) => result.status === "noFee").map((result) => result.channel.name) : [];

  function pickProduct(hit: ProductHit) {
    setQuery("");
    setHits([]);
    setForm((current) => {
      if (!current) return current;
      const part: Part = { sku: hit.sku, name: hit.name, hpp: hit.hpp, qty: "1" };
      const parts = current.componentType === "single" ? [part] : current.parts.some((item) => item.sku === hit.sku) ? current.parts : [...current.parts, part];
      return {
        ...current,
        parts,
        name: current.name.trim() ? current.name : hit.name,
        categoryId: current.categoryId || hit.categoryId || "",
      };
    });
  }

  async function save() {
    if (!input) return;
    try {
      const result = await api<{ id: string }>(apiBase(type), { method: "POST", body: JSON.stringify({ action: "save", ...input }) });
      reportedOk(label + " disimpan.");
      router.push(base + "/" + result.id);
    } catch (err) {
      reported(err, "Gagal menyimpan.");
    }
  }

  const title = view ? "Detail " + label : id ? "Edit " + label : "Tambah " + label;
  async function exportOne(format: "xlsx" | "pdf") {
    if (!entry) return;
    try {
      await downloadPost(apiBase(type) + "/" + format, { ids: [entry.id] }, (type === "calculator" ? "calculator-" : "price-list-") + (entry.sku || entry.id.slice(0, 8)) + "." + format);
      reportedOk((format === "pdf" ? "PDF" : "Excel") + " diunduh.");
    } catch (err) {
      reported(err, "Gagal mengunduh " + (format === "pdf" ? "PDF" : "Excel") + ".");
    }
  }

  const actions = (
    <div className="actions" style={{ display: "flex", gap: 8 }}>
      <Link className="btn" href={base}>{readOnly ? "Kembali" : "Batal"}</Link>
      {view && entry ? <ActionButton className="btn" onClick={() => exportOne("xlsx")}>Download Excel</ActionButton> : null}
      {view && entry ? <ActionButton className="btn" onClick={() => exportOne("pdf")}>Download PDF</ActionButton> : null}
      {view && canChangeEntry && entry?.active ? <Link className="btn pri" href={base + "/" + entry.id + "/edit"}>Edit</Link> : null}
      {!readOnly ? <ActionButton className="btn pri" disabled={!form.name.trim()} onClick={save}>Simpan</ActionButton> : null}
    </div>
  );

  return (
    <div>
      <div className="pagehead">
        <div className="desc"><b>{title}</b>{entry ? <span className="mut"> · diupdate {formatUpdated(entry.updatedAt)}{entry.updatedBy ? " oleh " + entry.updatedBy : ""}{entry.active ? "" : " · Dihapus"}</span> : null}</div>
        {actions}
      </div>
      {entry && !entry.active ? <div className="warnbox">Data ini berstatus Dihapus. Pulihkan dari daftar (filter Status Dihapus) untuk mengubahnya.</div> : null}
      {!view && !canChangeEntry ? <div className="warnbox">Anda hanya bisa melihat data ini.</div> : null}

      <fieldset disabled={readOnly} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
        <section className="card">
          <h3>Produk</h3>
          <div className="filters">
            <div className="f grow"><label htmlFor="pl-name">Nama</label><input id="pl-name" maxLength={160} value={form.name} onChange={(event) => update({ name: event.target.value })} /></div>
            <div className="f"><label htmlFor="pl-category">Kategori</label>
              <select id="pl-category" value={form.categoryId} onChange={(event) => update({ categoryId: event.target.value })}>
                <option value="">Pilih kategori…</option>
                {categories.map((item) => <option key={item.id} value={item.id}>{item.name}{item.active ? "" : " (dihapus)"}</option>)}
              </select>
            </div>
          </div>
          {isPriceList ? (
            <>
              <div className="filters mt">
                <div className="f"><label>Komponen</label>
                  <div className="seg">
                    <button type="button" className={form.componentType === "single" ? "on" : ""} onClick={() => update({ componentType: "single", parts: form.parts.slice(0, 1).map((part) => ({ ...part, qty: "1" })) })}>Single</button>
                    <button type="button" className={form.componentType === "bundle" ? "on" : ""} onClick={() => update({ componentType: "bundle", sku: form.componentType === "single" ? "" : form.sku })}>Bundle</button>
                  </div>
                </div>
                <div className="f"><label htmlFor="pl-sku">SKU</label>
                  {form.componentType === "single"
                    ? <input id="pl-sku" readOnly value={form.parts[0]?.sku ?? ""} placeholder="Otomatis dari produk" />
                    : <input id="pl-sku" maxLength={80} value={form.sku} placeholder="Isi SKU bundle" onChange={(event) => update({ sku: event.target.value })} />}
                </div>
                {!readOnly ? (
                  <div className="f grow" style={{ position: "relative" }}>
                    <label htmlFor="pl-product">{form.componentType === "single" ? "Pilih produk" : "Tambah produk ke bundle"}</label>
                    <input id="pl-product" value={query} placeholder="Ketik SKU atau nama produk (min. 2 huruf)" onChange={(event) => setQuery(event.target.value)} />
                    {searching ? <div className="small mut"><Spinner /> Mencari…</div> : null}
                    {hits.length ? (
                      <div className="card" style={{ position: "absolute", zIndex: 20, left: 0, right: 0, top: "100%", maxHeight: 280, overflowY: "auto", padding: 4 }}>
                        {hits.map((hit) => (
                          <button key={hit.sku} type="button" className="btn sm" style={{ display: "block", width: "100%", textAlign: "left", marginBottom: 2 }} onClick={() => pickProduct(hit)}>
                            <b>{hit.sku}</b> <span className="mut">{hit.name}</span> <span className="small mut">· HPP {hit.hpp == null ? "belum ada" : rp(hit.hpp)}</span>
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
              <div className="tscroll mt">
                <table className="small">
                  <thead><tr><th>SKU</th><th>Nama produk</th><th className="n">HPP inkl. PPN</th>{form.componentType === "bundle" ? <th className="n">Qty</th> : null}<th className="n">Subtotal</th>{!readOnly ? <th></th> : null}</tr></thead>
                  <tbody>
                    {form.parts.map((part, index) => {
                      const qty = form.componentType === "single" ? 1 : parse(part.qty) ?? 0;
                      return (
                        <tr key={part.sku}>
                          <td>{part.sku}</td>
                          <td>{part.name || "—"}</td>
                          <td className="n">{part.hpp == null ? <span className="pill p-warn">HPP belum ada</span> : rp(part.hpp)}</td>
                          {form.componentType === "bundle" ? <td className="n"><input aria-label={"Qty " + part.sku} type="number" min="0" step="1" style={{ width: 80 }} value={part.qty} onChange={(event) => update({ parts: form.parts.map((item, at) => (at === index ? { ...item, qty: event.target.value } : item)) })} /></td> : null}
                          <td className="n">{part.hpp == null ? "—" : rp(part.hpp * qty)}</td>
                          {!readOnly ? <td><button type="button" className="btn sm" onClick={() => update({ parts: form.parts.filter((_, at) => at !== index) })}>Hapus</button></td> : null}
                        </tr>
                      );
                    })}
                    {!form.parts.length ? <tr><td colSpan={6} className="mut">{form.componentType === "single" ? "Belum ada produk dipilih." : "Belum ada produk di bundle."}</td></tr> : null}
                  </tbody>
                </table>
              </div>
            </>
          ) : null}
          <div className="filters mt">
            <div className="f">
              <label htmlFor="pl-hpp">HPP (Rp per unit)</label>
              <input
                id="pl-hpp"
                type="number"
                min="0"
                step="0.01"
                value={isPriceList && form.hppAuto ? str(computedHpp) : form.hpp}
                placeholder={isPriceList ? "Dihitung dari komponen" : "Isi HPP"}
                onChange={(event) => update({ hpp: event.target.value, hppAuto: false })}
              />
              <label className="small" style={{ display: "inline-flex", alignItems: "center", gap: 6, marginTop: 4 }}>
                <input type="checkbox" checked={form.hppIncludesPpn} onChange={(event) => update({ hppIncludesPpn: event.target.checked })} /> Include PPN
              </label>
              {isPriceList ? (
                <div className="small mut">
                  {form.hppAuto ? "Otomatis: jumlah HPP komponen × qty." : "Diisi manual."}
                  {!form.hppAuto && !readOnly ? <> <button type="button" className="btn sm" onClick={() => update({ hppAuto: true })}>Hitung dari komponen</button></> : null}
                  {form.hppAuto && form.parts.length && computedHpp == null ? <div className="warn">Ada komponen tanpa HPP. Isi HPP manual.</div> : null}
                </div>
              ) : <div className="small mut">Diisi manual.</div>}
            </div>
            <div className="f"><label htmlFor="pl-srp">SRP (Rp)</label><input id="pl-srp" type="number" min="0" step="1" value={form.srp} onChange={(event) => update({ srp: event.target.value })} /></div>
            <div className="f"><label htmlFor="pl-target">Target margin (%)</label><input id="pl-target" type="number" step="0.1" value={form.target} onChange={(event) => update({ target: event.target.value })} /></div>
          </div>
          <div className="f mt"><label htmlFor="pl-note">Keterangan</label><textarea id="pl-note" rows={2} maxLength={1000} value={form.note} onChange={(event) => update({ note: event.target.value })} /></div>
        </section>

        <section className="card">
          <h3>Channel Penjualan <small>urutan sesuai Daftar Channel</small></h3>
          <div className="tscroll">
            <table className="cards">
              <thead><tr><th>Channel</th><th>Dijual</th><th className="n">Disc dari SRP (%)</th><th className="n">Nilai jual</th><th className="n">MoQ</th><th className="n">Qty</th><th>ACOS</th><th>Voucher</th></tr></thead>
              <tbody>
                {form.channels.map((row, index) => {
                  const channel = channelById.get(row.channelId);
                  const set = (patch: Partial<ChannelField>) => update({ channels: form.channels.map((item, at) => (at === index ? { ...item, ...patch } : item)) });
                  const qtyValue = form.qtyMode === "moq" ? row.moq : row.quantity;
                  return (
                    <tr key={row.channelId} className={row.sold ? "" : "deleted"}>
                      <td data-label="Channel">{channel?.name ?? "—"}{channel?.hasPlatformFee ? <div className="small mut">biaya platform dari kategori</div> : null}</td>
                      <td data-label="Dijual"><input type="checkbox" aria-label={"Dijual di " + (channel?.name ?? "")} checked={row.sold} onChange={(event) => set({ sold: event.target.checked })} /></td>
                      <td className="n" data-label="Disc dari SRP"><input aria-label={"Disc " + (channel?.name ?? "")} type="number" min="0" max="100" step="0.01" style={{ width: 80 }} value={row.discount} onChange={(event) => set({ discount: event.target.value })} /></td>
                      <td className="n" data-label="Nilai jual"><b>{input.srp ? rp(channelSellingPrice(input.srp, parse(row.discount) ?? 0)) : "—"}</b></td>
                      <td className="n" data-label="MoQ"><input aria-label={"MoQ " + (channel?.name ?? "")} type="number" min="1" step="1" style={{ width: 70 }} value={row.moq} onChange={(event) => set({ moq: event.target.value })} /></td>
                      <td className="n" data-label="Qty"><input aria-label={"Qty " + (channel?.name ?? "")} type="number" min="1" step="1" style={{ width: 70 }} value={qtyValue} disabled={form.qtyMode === "moq"} onChange={(event) => set({ quantity: event.target.value })} /></td>
                      <td data-label="ACOS">
                        <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
                          <Seg value={row.acosMode} onChange={(mode) => set({ acosMode: mode })} />
                          <input aria-label={"ACOS " + (channel?.name ?? "")} type="number" min="0" step="0.01" style={{ width: 80 }} value={row.acos} onChange={(event) => set({ acos: event.target.value })} />
                        </div>
                      </td>
                      <td data-label="Voucher"><input type="checkbox" aria-label={"Voucher co-funded " + (channel?.name ?? "")} checked={row.useVoucher} onChange={(event) => set({ useVoucher: event.target.checked })} /></td>
                    </tr>
                  );
                })}
                {!form.channels.length ? <tr><td colSpan={8} className="mut">Belum ada channel aktif. Tambah di card Daftar Channel menu Price List.</td></tr> : null}
              </tbody>
            </table>
          </div>
          <p className="small mut">Nilai jual = SRP − Disc dari SRP, dibulatkan ke rupiah. Qty, ACOS, dan voucher co-funded diatur per channel. Parameter voucher (persen, maks, min, porsi) tetap satu untuk semua channel.</p>
        </section>

        <section className="card">
          <h3>Marketing</h3>
          <div className="filters">
            <div className="f"><label htmlFor="pl-store">Disc toko</label><Seg value={form.storeMode} onChange={(mode) => update({ storeMode: mode })} /><input id="pl-store" type="number" min="0" step="0.01" value={form.store} onChange={(event) => update({ store: event.target.value })} /></div>
            <div className="f"><label htmlFor="pl-aff">Affiliate (%)</label><input id="pl-aff" type="number" min="0" max="100" step="0.01" value={form.affiliate} onChange={(event) => update({ affiliate: event.target.value })} /></div>
            <div className="f"><label htmlFor="pl-pack">Biaya packing (Rp per pesanan)</label><input id="pl-pack" type="number" min="0" step="1" value={form.packing} onChange={(event) => update({ packing: event.target.value })} /></div>
          </div>
          <p className="small mut">Disc toko: % dari subtotal (harga jual × qty), atau Rp sekali per pesanan. Affiliate: % dari Gross Revenue Seller. ACOS diatur per channel di tabel Channel Penjualan (% dari Gross Revenue Seller, atau Rp per unit). Biaya packing sekali per pesanan.</p>
        </section>

        <section className="card">
          <h3>Co-funded Voucher <small>bagian penjual dihitung sebagai biaya</small></h3>
          <div className="filters">
            <div className="f"><label htmlFor="pl-vpct">Diskon pembeli (%)</label><input id="pl-vpct" type="number" min="0" max="100" step="0.01" value={form.voucherPct} onChange={(event) => update({ voucherPct: event.target.value })} /></div>
            <div className="f"><label htmlFor="pl-vmax">Maksimal diskon (Rp)</label><input id="pl-vmax" type="number" min="0" step="1" placeholder="Tanpa batas" value={form.voucherMax} onChange={(event) => update({ voucherMax: event.target.value })} /></div>
            <div className="f"><label htmlFor="pl-vmin">Minimal belanja (Rp)</label><input id="pl-vmin" type="number" min="0" step="1" placeholder="Tanpa minimum" value={form.voucherMin} onChange={(event) => update({ voucherMin: event.target.value })} /></div>
            <div className="f"><label htmlFor="pl-vplat">Ditanggung platform (%)</label><input id="pl-vplat" type="number" min="0" max="100" step="0.01" value={form.platformPct} onChange={(event) => update(applyShare(form.sellerPct, event.target.value, "platform"))} /></div>
            <div className="f"><label htmlFor="pl-vsell">Ditanggung penjual (%)</label><input id="pl-vsell" type="number" min="0" max="100" step="0.01" value={form.sellerPct} onChange={(event) => update(applyShare(form.platformPct, event.target.value, "seller"))} /></div>
          </div>
          {(parse(form.voucherPct) ?? 0) > 0 && shareSum > 0 && Math.abs(shareSum - 100) > 0.001 ? <div className="badbox mt">Jumlah bagian {formatNumber(shareSum, 2)}%, belum 100%. Perhitungan menskalakan keduanya.</div> : null}
          <p className="small mut">Diskon voucher dihitung sekali per pesanan dari nilai pembelian, lalu dipotong maksimal diskon. Penjual hanya menanggung persentase Ditanggung penjual. Centang Voucher di tiap channel untuk menerapkan voucher ini. Gross Revenue Seller = nilai pembelian − porsi voucher penjual; subsidi platform tidak mengurangi dasar biaya.</p>
        </section>

        <section className="card">
          <h3>Perkiraan Profit per Channel <small>target margin {formatNumber(input.targetMarginPct, 2)}%</small></h3>
          <div className="filters">
            <div className="f"><label>Jumlah qty dibeli</label>
              <div className="seg">
                <button type="button" className={form.qtyMode === "manual" ? "on" : ""} onClick={() => update({ qtyMode: "manual" })}>Isi manual</button>
                <button type="button" className={form.qtyMode === "moq" ? "on" : ""} onClick={() => update({ qtyMode: "moq" })}>Sesuai MoQ channel</button>
              </div>
            </div>
            <label className="small" style={{ display: "inline-flex", alignItems: "center", gap: 6, minHeight: 32 }}>
              <input type="checkbox" checked={form.excludePpn} onChange={(event) => update({ excludePpn: event.target.checked })} /> Exclude PPN
            </label>
          </div>
          {form.excludePpn ? <p className="small mut">Exclude PPN: profit dengan DPP Gross Revenue Seller (÷ 1,11) dan DPP HPP (÷ 1,11). Biaya platform, packing, marketing, dan afiliasi tidak dibagi 1,11.</p> : null}
          {!form.categoryId ? <div className="warnbox">Tentukan kategori dulu: channel dengan biaya platform belum bisa dihitung.</div> : null}
          {ctx.feesTableMissing && form.categoryId ? <div className="warnbox">Tabel biaya kategori belum ada di database.</div> : null}
          {missingFeeChannels.length ? <div className="note">Biaya platform belum diisi untuk: {missingFeeChannels.join(", ")}. Margin channel lain tetap dihitung. Isi lewat Ubah di menu Kategori.</div> : null}
          <p className="small mut" title={REVENUE_HINT}>Margin = profit / Gross Revenue Seller. Gross Revenue Seller = nilai pembelian − porsi voucher penjual. Channel yang tidak dicentang Dijual tidak ditampilkan. Qty manual memakai Qty masing-masing channel.</p>
          <ProfitTable results={results} excludePpn={form.excludePpn} targetMarginPct={input.targetMarginPct} />
        </section>
      </fieldset>

      <section className="card">
        <h3>Simulasi Lengkap per Channel <small>Exclude PPN {form.excludePpn ? "aktif" : "tidak aktif"}</small></h3>
        {form.excludePpn ? <p className="small mut">Mengikuti checkbox Exclude PPN di Perkiraan Profit: PPN dikeluarkan dari Gross Revenue Seller dan HPP dihitung tanpa PPN (dibagi 1,11).</p> : null}
        <p className="small mut" title={REVENUE_HINT}>{REVENUE_HINT} Laba per unit = profit pesanan / jumlah unit.</p>
        {okResults.length ? <div className="grid mt">{okResults.map((result) => result.simulation ? <Breakdown key={result.channel.id} row={result.simulation} /> : null)}</div> : <div className="note">Belum ada channel yang bisa dihitung.</div>}
      </section>

      <div className="pagehead">{actions}</div>
    </div>
  );
}
