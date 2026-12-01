"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "@/lib/api-client";
import { ActionButton, reported, reportedOk, Spinner, TableShell } from "@/components/ui/feedback";
import { Pager, useClientPage, usePageSize } from "@/components/ui/pager";
import {
  applyHistoryPrefill,
  formatHistoryMonth,
  channelKey,
  defaultCalculatorInput,
  defaultChannelFees,
  simulateCalculator,
  type AmountMode,
  type CalculatorHistory,
  type CalculatorInput,
  type ChannelFeeInput,
  type ChannelSimulation,
  type HistoryChannel,
} from "@/lib/domain/profit-calculator";
import { formatDateTime, formatNumber, rp } from "@/lib/format";

type ProductHit = { sku: string; name: string };
type ScenarioRow = { id: string; name: string; sku: string | null; payload: CalculatorInput; createdBy: string; createdAt: string; updatedAt: string; canDelete?: boolean };
type ChannelForm = { channel: string; admin: string; payment: string; service: string; fixed: string };
type FormState = {
  hpp: string;
  price: string;
  marketingMode: AmountMode;
  marketing: string;
  discountMode: AmountMode;
  discount: string;
  voucherMode: AmountMode;
  voucher: string;
  voucherMax: string;
  voucherMin: string;
  platformPct: string;
  sellerPct: string;
  affiliate: string;
  qty: string;
  target: string;
  channels: ChannelForm[];
};

function parseNum(value: string): number {
  if (!value.trim()) return 0;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function parseNullable(value: string): number | null {
  if (!value.trim()) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function text(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "";
  return String(Math.round(value * 10000) / 10000);
}

function channelForms(rows: ChannelFeeInput[]): ChannelForm[] {
  const pending = new Map(rows.map((row) => [channelKey(row.channel), row]));
  const base = defaultChannelFees().map((row) => {
    const found = pending.get(channelKey(row.channel));
    pending.delete(channelKey(row.channel));
    return toChannelForm(found ?? row);
  });
  for (const extra of pending.values()) {
    if (extra.channel.trim()) base.push(toChannelForm(extra));
  }
  return base;
}

function toChannelForm(row: ChannelFeeInput): ChannelForm {
  return {
    channel: row.channel,
    admin: text(row.adminPct),
    payment: text(row.paymentPct),
    service: text(row.servicePct),
    fixed: text(row.fixedPerOrder),
  };
}

function blankForm(): FormState {
  const base = defaultCalculatorInput();
  return {
    hpp: "",
    price: "",
    marketingMode: "percent",
    marketing: "",
    discountMode: "percent",
    discount: "",
    voucherMode: "percent",
    voucher: "",
    voucherMax: "",
    voucherMin: "",
    platformPct: "0",
    sellerPct: "100",
    affiliate: "",
    qty: "1",
    target: "10",
    channels: channelForms(base.channels),
  };
}

function formFromInput(value: CalculatorInput): FormState {
  return {
    hpp: text(value.hpp),
    price: text(value.sellingPrice),
    marketingMode: value.marketing.mode,
    marketing: text(value.marketing.value),
    discountMode: value.discount.mode,
    discount: text(value.discount.value),
    voucherMode: value.voucher.discount.mode,
    voucher: text(value.voucher.discount.value),
    voucherMax: value.voucher.maxDiscount == null ? "" : text(value.voucher.maxDiscount),
    voucherMin: value.voucher.minSpend == null ? "" : text(value.voucher.minSpend),
    platformPct: text(value.voucher.platformPct),
    sellerPct: text(value.voucher.sellerPct),
    affiliate: text(value.affiliatePct),
    qty: text(value.quantity),
    target: text(value.targetMarginPct),
    channels: channelForms(value.channels),
  };
}

function toInput(form: FormState): CalculatorInput {
  return {
    hpp: parseNum(form.hpp),
    sellingPrice: parseNum(form.price),
    marketing: { mode: form.marketingMode, value: parseNum(form.marketing) },
    discount: { mode: form.discountMode, value: parseNum(form.discount) },
    voucher: {
      discount: { mode: form.voucherMode, value: parseNum(form.voucher) },
      maxDiscount: parseNullable(form.voucherMax),
      minSpend: parseNullable(form.voucherMin),
      platformPct: parseNum(form.platformPct),
      sellerPct: parseNum(form.sellerPct),
    },
    affiliatePct: parseNum(form.affiliate),
    channels: form.channels.map((row) => ({
      channel: row.channel,
      adminPct: parseNum(row.admin),
      paymentPct: parseNum(row.payment),
      servicePct: parseNum(row.service),
      fixedPerOrder: parseNum(row.fixed),
    })),
    quantity: parseNum(form.qty),
    targetMarginPct: form.target.trim() ? parseNum(form.target) : 10,
  };
}

function moneyClass(value: number): string {
  if (value > 0) return "up";
  if (value < 0) return "dn";
  return "";
}

function applyShare(other: string, edited: string, which: "platform" | "seller"): { platformPct: string; sellerPct: string } {
  const platformN = Number(which === "platform" ? edited : other);
  const sellerN = Number(which === "seller" ? edited : other);
  if (!Number.isFinite(platformN) || !Number.isFinite(sellerN) || platformN + sellerN <= 100) {
    return which === "platform" ? { platformPct: edited, sellerPct: other } : { platformPct: other, sellerPct: edited };
  }
  if (which === "platform") return { platformPct: edited, sellerPct: text(Math.max(0, 100 - platformN)) };
  return { platformPct: text(Math.max(0, 100 - sellerN)), sellerPct: edited };
}

export function CalculatorView() {
  const [allowed, setAllowed] = useState<boolean | null>(null);
  const [form, setForm] = useState<FormState>(blankForm);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<ProductHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [openHits, setOpenHits] = useState(false);
  const [sku, setSku] = useState("");
  const [productName, setProductName] = useState("");
  const [historyNote, setHistoryNote] = useState("");
  const [historyWarnings, setHistoryWarnings] = useState<string[]>([]);
  const [feeSources, setFeeSources] = useState<HistoryChannel[]>([]);
  const [scenarioName, setScenarioName] = useState("");
  const [scenarios, setScenarios] = useState<ScenarioRow[]>([]);
  const [scenarioTotal, setScenarioTotal] = useState(0);
  const [scenarioPage, setScenarioPage] = useState(0);
  const [scenarioLoading, setScenarioLoading] = useState(true);
  const [scenarioError, setScenarioError] = useState("");
  const [pageSize, setPageSize, hydrated] = usePageSize("calculator-scenarios", 25);
  const [historyBusy, setHistoryBusy] = useState(false);
  const historyToken = useRef(0);

  const model = useMemo(() => toInput(form), [form]);
  const results = useMemo(() => simulateCalculator(model), [model]);
  const paged = useClientPage(results, "calculator-results", 10);

  async function loadScenarios(page: number, size: number) {
    setScenarioLoading(true);
    try {
      const result = await api<{ rows: ScenarioRow[]; total: number }>("/api/calculator/scenarios?page=" + page + "&pageSize=" + size);
      setScenarios(result.rows);
      setScenarioTotal(result.total);
      setScenarioError("");
      setAllowed(true);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Gagal memuat skenario.";
      if (/izin/i.test(message)) {
        setAllowed(false);
        return;
      }
      setScenarioError(message);
      reported(error, "Gagal memuat skenario.");
      setAllowed(true);
    } finally {
      setScenarioLoading(false);
    }
  }

  useEffect(() => {
    if (!hydrated) return;
    void loadScenarios(scenarioPage, pageSize);
  }, [hydrated, scenarioPage, pageSize]);

  useEffect(() => {
    const term = query.trim();
    if (term.length < 1) {
      setHits([]);
      setSearching(false);
      return;
    }
    setSearching(true);
    let cancel = false;
    const timer = window.setTimeout(() => {
      api<{ rows: ProductHit[] }>("/api/calculator/products?q=" + encodeURIComponent(term))
        .then((result) => { if (!cancel) setHits(result.rows); })
        .catch((error) => {
          if (cancel) return;
          setHits([]);
          reported(error, "Gagal mencari produk.");
        })
        .finally(() => { if (!cancel) setSearching(false); });
    }, 300);
    return () => {
      cancel = true;
      window.clearTimeout(timer);
    };
  }, [query]);

  function describeHistory(history: CalculatorHistory): string {
    const hpp = history.dpp == null ? "" : ` HPP inkl. PPN ${rp(history.hpp)} dari DPP ${rp(history.dpp)}${history.hppPeriod ? `, periode ${history.hppPeriod.slice(0, 7)}` : ""}${history.hppCarried ? ", dibawa dari bulan sebelumnya" : ""}.`;
    return history.note + hpp;
  }

  async function applyHistory(scope: "all" | "fees", targetSku: string, nameFallback = productName) {
    const token = historyToken.current + 1;
    historyToken.current = token;
    setHistoryBusy(true);
    try {
      const history = await api<CalculatorHistory>("/api/calculator/history?sku=" + encodeURIComponent(targetSku));
      if (token !== historyToken.current) return;
      setForm((current) => formFromInput(applyHistoryPrefill(toInput(current), history, scope)));
      setProductName(history.name || nameFallback);
      setHistoryNote(describeHistory(history));
      setHistoryWarnings(history.warnings ?? []);
      setFeeSources(history.channels.filter((row) => row.covered && row.month));
      reportedOk(history.warnings?.length ? "Histori dimuat. Periksa peringatan settlement." : scope === "fees" ? "Biaya channel diisi dari histori." : "Input diisi dari histori.");
    } catch (error) {
      if (token === historyToken.current) reported(error, "Gagal membaca histori.");
    } finally {
      if (token === historyToken.current) setHistoryBusy(false);
    }
  }

  function chooseProduct(hit: ProductHit) {
    setSku(hit.sku);
    setProductName(hit.name);
    setQuery("");
    setOpenHits(false);
    setHits([]);
    void applyHistory("all", hit.sku, hit.name);
  }

  function patchChannel(index: number, patch: Partial<ChannelForm>) {
    setForm((current) => ({
      ...current,
      channels: current.channels.map((row, rowIndex) => rowIndex === index ? { ...row, ...patch } : row),
    }));
  }

  async function saveScenario() {
    try {
      await api("/api/calculator/scenarios", {
        method: "POST",
        body: JSON.stringify({ name: scenarioName, sku, input: toInput(form) }),
      });
      setScenarioName("");
      setScenarioPage(0);
      await loadScenarios(0, pageSize);
      reportedOk("Skenario disimpan.");
    } catch (error) {
      reported(error, "Gagal menyimpan skenario.");
    }
  }

  async function removeScenario(id: string) {
    if (!window.confirm("Hapus skenario ini?")) return;
    await api("/api/calculator/scenarios", { method: "DELETE", body: JSON.stringify({ id }) });
    const nextPage = scenarios.length === 1 && scenarioPage > 0 ? scenarioPage - 1 : scenarioPage;
    setScenarioPage(nextPage);
    await loadScenarios(nextPage, pageSize);
    reportedOk("Skenario dihapus.");
  }

  if (allowed === null) return <div className="note"><Spinner /> Memuat…</div>;
  if (allowed === false) return <div className="note">Tidak punya izin untuk kalkulator. Perlu izin melihat dashboard.</div>;

  const shareSum = parseNum(form.platformPct) + parseNum(form.sellerPct);

  return (
    <div className="grid">
      <div className="note">
        Perkiraan laba sebelum ikut kampanye atau meluncurkan produk. Harga bersih = harga jual − diskon penjual − bagian voucher yang ditanggung penjual.
        Laba = harga bersih − HPP inkl. PPN − biaya platform − komisi afiliasi − marketing. Margin = laba / harga bersih.
        Laba produk di dashboard tidak memasukkan marketing; kalkulator ini memasukkannya karena marketing adalah biaya kampanye.
      </div>

      <section className="card">
        <h3>Produk <small>kosongkan untuk simulasi produk baru</small></h3>
        <div className="filters">
          <div className="f" style={{ minWidth: 280, flex: 1, position: "relative" }}>
            <label htmlFor="calc-product">Cari SKU atau nama</label>
            <input
              id="calc-product"
              value={query}
              placeholder="Ketik minimal 1 huruf"
              autoComplete="off"
              onFocus={() => setOpenHits(true)}
              onChange={(event) => { setQuery(event.target.value); setOpenHits(true); }}
            />
            {openHits && query.trim() ? (
              <div className="card" style={{ position: "absolute", zIndex: 30, left: 0, right: 0, top: "100%", maxHeight: 240, overflow: "auto", padding: 6 }}>
                {searching ? <div className="small mut"><Spinner /> Mencari…</div> : null}
                {!searching && !hits.length ? <div className="small mut">Tidak ada produk.</div> : null}
                {hits.map((hit) => (
                  <button
                    key={hit.sku}
                    type="button"
                    className="btn"
                    style={{ display: "flex", width: "100%", marginBottom: 4, textAlign: "left" }}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => chooseProduct(hit)}
                  >
                    <b>{hit.sku}</b> <span className="mut">{hit.name || "—"}</span>
                  </button>
                ))}
              </div>
            ) : null}
          </div>
          {sku ? <div className="f"><label>Terpilih</label><div><b>{sku}</b> <span className="mut">{productName}</span></div></div> : null}
          {sku ? <button type="button" className="btn" onClick={() => { setSku(""); setProductName(""); setHistoryNote(""); setHistoryWarnings([]); setFeeSources([]); }}>Lepas produk</button> : null}
        </div>
        {historyNote ? <div className="small mut mt">{historyNote}</div> : null}
        {historyWarnings.map((warning) => <div key={warning} className="badbox mt">{warning}</div>)}
        {feeSources.length ? <div className="small mut mt">{feeSources.map((row) => `${row.channel}: ${formatHistoryMonth(row.month || "")}, cakupan ${row.coverage == null ? "—" : `${Math.round(row.coverage * 1000) / 10}%`}`).join(" · ")}</div> : null}
      </section>

      <section className="card">
        <h3>Asumsi per unit</h3>
        <div className="filters">
          <div className="f"><label htmlFor="calc-hpp">Perkiraan HPP inkl. PPN</label><input id="calc-hpp" type="number" min="0" step="1" value={form.hpp} onChange={(event) => setForm({ ...form, hpp: event.target.value })} /></div>
          <div className="f"><label htmlFor="calc-price">Perkiraan harga jual</label><input id="calc-price" type="number" min="0" step="1" value={form.price} onChange={(event) => setForm({ ...form, price: event.target.value })} /></div>
          <div className="f">
            <label htmlFor="calc-mkt">{form.marketingMode === "percent" ? "Marketing (% dari harga jual)" : "Marketing (Rp per unit)"}</label>
            <div className="seg">
              <button type="button" className={form.marketingMode === "percent" ? "on" : ""} onClick={() => setForm({ ...form, marketingMode: "percent" })}>%</button>
              <button type="button" className={form.marketingMode === "nominal" ? "on" : ""} onClick={() => setForm({ ...form, marketingMode: "nominal" })}>Rp</button>
            </div>
            <input id="calc-mkt" type="number" min="0" step="0.01" value={form.marketing} onChange={(event) => setForm({ ...form, marketing: event.target.value })} />
          </div>
          <div className="f">
            <label htmlFor="calc-disc">Diskon penjual</label>
            <div className="seg">
              <button type="button" className={form.discountMode === "percent" ? "on" : ""} onClick={() => setForm({ ...form, discountMode: "percent" })}>%</button>
              <button type="button" className={form.discountMode === "nominal" ? "on" : ""} onClick={() => setForm({ ...form, discountMode: "nominal" })}>Rp</button>
            </div>
            <input id="calc-disc" type="number" min="0" step="0.01" value={form.discount} onChange={(event) => setForm({ ...form, discount: event.target.value })} />
          </div>
          <div className="f"><label htmlFor="calc-aff">Komisi afiliasi (%)</label><input id="calc-aff" type="number" min="0" step="0.01" value={form.affiliate} onChange={(event) => setForm({ ...form, affiliate: event.target.value })} /></div>
          <div className="f"><label htmlFor="calc-qty">Jumlah unit</label><input id="calc-qty" type="number" min="0" step="1" value={form.qty} onChange={(event) => setForm({ ...form, qty: event.target.value })} /></div>
          <div className="f"><label htmlFor="calc-target">Target margin (%)</label><input id="calc-target" type="number" step="0.1" value={form.target} onChange={(event) => setForm({ ...form, target: event.target.value })} /></div>
        </div>
      </section>

      <section className="card">
        <h3>Voucher co-funded <small>bagian penjual dihitung sebagai biaya</small></h3>
        <div className="filters">
          <div className="f">
            <label htmlFor="calc-voucher">Diskon pembeli</label>
            <div className="seg">
              <button type="button" className={form.voucherMode === "percent" ? "on" : ""} onClick={() => setForm({ ...form, voucherMode: "percent" })}>%</button>
              <button type="button" className={form.voucherMode === "nominal" ? "on" : ""} onClick={() => setForm({ ...form, voucherMode: "nominal" })}>Rp</button>
            </div>
            <input id="calc-voucher" type="number" min="0" step="0.01" value={form.voucher} onChange={(event) => setForm({ ...form, voucher: event.target.value })} />
          </div>
          <div className="f"><label htmlFor="calc-max">Maks. diskon (Rp)</label><input id="calc-max" type="number" min="0" step="1" placeholder="Tanpa batas" value={form.voucherMax} onChange={(event) => setForm({ ...form, voucherMax: event.target.value })} /></div>
          <div className="f"><label htmlFor="calc-min">Min. belanja setelah diskon (Rp)</label><input id="calc-min" type="number" min="0" step="1" placeholder="Tanpa minimum" value={form.voucherMin} onChange={(event) => setForm({ ...form, voucherMin: event.target.value })} /></div>
          <div className="f"><label htmlFor="calc-plat">Ditanggung platform (%)</label><input id="calc-plat" type="number" min="0" step="0.01" value={form.platformPct} onChange={(event) => setForm({ ...form, ...applyShare(form.sellerPct, event.target.value, "platform") })} /></div>
          <div className="f"><label htmlFor="calc-seller">Ditanggung penjual (%)</label><input id="calc-seller" type="number" min="0" step="0.01" value={form.sellerPct} onChange={(event) => setForm({ ...form, ...applyShare(form.platformPct, event.target.value, "seller") })} /></div>
        </div>
        {shareSum > 100 ? <div className="small mut mt">Jumlah bagian {formatNumber(shareSum, 2)}%. Keduanya diskalakan agar tetap 100%.</div> : null}
      </section>

      <section className="card">
        <div className="th3">
          <b>Biaya platform per channel</b>
          <span className="sp" style={{ flex: 1 }} />
          <ActionButton className="btn" disabled={!sku || historyBusy} title={sku ? "Timpa tabel dari rata-rata histori" : "Pilih produk dulu"} onClick={() => applyHistory("fees", sku)}>Isi dari data histori</ActionButton>
        </div>
        <p className="small mut">Persen biaya dihitung dari harga bersih. Tetap adalah rupiah per pesanan: jumlah unit 1 membebankan penuh, jumlah di atas 1 membagi biaya itu sekali ke seluruh unit. Histori memakai bulan settlement terbaru dalam 6 bulan yang menutupi minimal setengah pesanan. Bulan tanpa settlement tidak menimpa angka yang sudah ada. Tetap histori = biaya proses + ongkir ditanggung penjual. Pajak dan iklan GMV Max tidak masuk.</p>
        <TableShell loading={historyBusy}>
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
                {form.channels.map((row, index) => (
                  <tr key={row.channel}>
                    <td data-label="Channel">{row.channel}</td>
                    <td className="n" data-label="Admin %"><input aria-label={`Admin ${row.channel}`} type="number" min="0" step="0.01" value={row.admin} onChange={(event) => patchChannel(index, { admin: event.target.value })} style={{ width: 110 }} /></td>
                    <td className="n" data-label="Pembayaran %"><input aria-label={`Pembayaran ${row.channel}`} type="number" min="0" step="0.01" value={row.payment} onChange={(event) => patchChannel(index, { payment: event.target.value })} style={{ width: 110 }} /></td>
                    <td className="n" data-label="Layanan %"><input aria-label={`Layanan ${row.channel}`} type="number" min="0" step="0.01" value={row.service} onChange={(event) => patchChannel(index, { service: event.target.value })} style={{ width: 110 }} /></td>
                    <td className="n" data-label="Tetap per pesanan"><input aria-label={`Tetap ${row.channel}`} type="number" min="0" step="1" value={row.fixed} onChange={(event) => patchChannel(index, { fixed: event.target.value })} style={{ width: 120 }} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </TableShell>
      </section>

      <section className="card">
        <h3>Hasil per channel <small>target margin {formatNumber(model.targetMarginPct, 2)}%</small></h3>
        <TableShell>
          <div className="tscroll">
            <table className="cards">
              <thead>
                <tr>
                  <th>Channel</th>
                  <th>Status</th>
                  <th className="n">Harga bersih</th>
                  <th className="n">Laba / unit</th>
                  <th className="n">Margin</th>
                  <th className="n">Laba total</th>
                  <th className="n">Harga impas</th>
                </tr>
              </thead>
              <tbody>
                {paged.shown.map((row) => (
                  <tr key={row.channel}>
                    <td data-label="Channel">{row.channel}</td>
                    <td data-label="Status"><span className="pill" style={{ background: row.feasible ? "var(--okb)" : "var(--badb)", color: row.feasible ? "var(--ok)" : "var(--bad)" }}>{row.verdict}</span></td>
                    <td className="n" data-label="Harga bersih">{rp(row.netPrice)}</td>
                    <td className={`n ${moneyClass(row.profitPerUnit)}`} data-label="Laba / unit">{rp(row.profitPerUnit)}</td>
                    <td className={`n ${row.marginPct == null ? "" : moneyClass(row.marginPct)}`} data-label="Margin">{row.marginPct == null ? "—" : `${formatNumber(row.marginPct, 2)}%`}</td>
                    <td className={`n ${moneyClass(row.totalProfit)}`} data-label="Laba total">{rp(row.totalProfit)}</td>
                    <td className="n" data-label="Harga impas">{row.breakEvenPrice == null ? "Tidak tercapai" : rp(row.breakEvenPrice)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager page={paged.page} pageSize={paged.pageSize} total={paged.total} shown={paged.shown.length} onPage={paged.setPage} onPageSize={paged.setPageSize} />
        </TableShell>
        <div className="grid mt">
          {paged.shown.map((row) => <Breakdown key={row.channel} row={row} />)}
        </div>
      </section>

      <section className="card">
        <h3>Skenario tersimpan</h3>
        <div className="filters">
          <div className="f" style={{ minWidth: 220, flex: 1 }}><label htmlFor="calc-name">Nama skenario</label><input id="calc-name" maxLength={160} value={scenarioName} onChange={(event) => setScenarioName(event.target.value)} /></div>
          <ActionButton className="btn pri" disabled={!scenarioName.trim()} onClick={saveScenario}>Simpan</ActionButton>
        </div>
        {scenarioError ? <div className="badbox mt">{scenarioError}</div> : null}
        <TableShell className="tablecard mt" loading={scenarioLoading}>
          <div className="tscroll">
            <table className="cards">
              <thead><tr><th>Nama</th><th>SKU</th><th>Diperbarui</th><th></th></tr></thead>
              <tbody>
                {!scenarioLoading && !scenarios.length ? <tr><td colSpan={4} className="mut">Belum ada skenario.</td></tr> : null}
                {scenarios.map((row) => (
                  <tr key={row.id}>
                    <td data-label="Nama">{row.name}</td>
                    <td data-label="SKU">{row.sku || "Produk baru"}</td>
                    <td data-label="Diperbarui">{formatDateTime(row.updatedAt)}</td>
                    <td data-label="">
                      <button type="button" className="btn sm" onClick={() => { setForm(formFromInput(row.payload)); setSku(row.sku ?? ""); setProductName(""); setHistoryNote(row.sku ? "" : "Simulasi produk baru."); setHistoryWarnings([]); setFeeSources([]); setScenarioName(row.name); }}>Muat</button>
                      {row.canDelete === false ? null : <button type="button" className="btn sm danger" onClick={() => void removeScenario(row.id).catch((error) => reported(error))}>Hapus</button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager page={scenarioPage} pageSize={pageSize} total={scenarioTotal} shown={scenarios.length} onPage={setScenarioPage} onPageSize={(size) => { setPageSize(size); setScenarioPage(0); }} />
        </TableShell>
      </section>
    </div>
  );
}

function Breakdown({ row }: { row: ChannelSimulation }) {
  const lines: [string, string, string?][] = [
    ["Harga jual", rp(row.sellingPrice)],
    ["Diskon penjual", rp(row.sellerDiscount)],
    ["Harga setelah diskon", rp(row.priceAfterDiscount)],
    ["Voucher pembeli", rp(row.voucherDiscount)],
    ["Subsidi platform", rp(row.platformVoucher)],
    ["Bagian voucher penjual", rp(row.sellerVoucher)],
    ["Harga pembeli", rp(row.buyerPays)],
    ["Harga bersih", rp(row.netPrice)],
    ["HPP", rp(row.hpp)],
    ["Admin", rp(row.adminFee)],
    ["Pembayaran", rp(row.paymentFee)],
    ["Layanan/program", rp(row.serviceFee)],
    ["Tetap per pesanan", rp(row.fixedFee)],
    ["Biaya platform", rp(row.platformFee)],
    ["Komisi afiliasi", rp(row.affiliateFee)],
    ["Marketing", rp(row.marketing)],
    ["Laba per unit", rp(row.profitPerUnit), moneyClass(row.profitPerUnit)],
  ];
  return (
    <div className="card" style={{ padding: 12 }}>
      <b>{row.channel}</b>
      <div className="small" style={{ marginTop: 8 }}>
        {lines.map(([label, value, tone]) => (
          <div key={label} style={{ display: "flex", justifyContent: "space-between", gap: 12, padding: "2px 0" }}>
            <span className="mut">{label}</span>
            <span className={tone || ""}>{value}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
