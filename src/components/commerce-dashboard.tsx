"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { BarChart, CHART_PAL, OTHERS_COLOR, ShareDonut } from "@/components/charts";
import { CompletenessBanner, ScrollRank, type RankItem } from "@/components/dashboard-profit";
import { UnpaidSettlementPanel } from "@/components/unpaid-settlement-card";
import { downloadExport } from "@/components/download";
import { ActionButton, reported, reportedOk, Spinner } from "@/components/ui/feedback";
import { api } from "@/lib/api-client";
import type { DashboardOrderRow, DashboardQuery, DashboardReport, FilterOptions } from "@/lib/db/types";
import { dayShort } from "@/lib/domain/aggregate";
import { PRODUK_SECTIONS, normalizeProductSkus, shareSlices, type ShareInput } from "@/lib/domain/dashboard-share";
import {
  DASHBOARD_LIST_PRELOAD,
  DASHBOARD_METRICS,
  DASHBOARD_UNPAID_LIMIT,
  DEFAULT_DASHBOARD_METRIC,
  METRIC_LABEL,
  TOKO_SECTIONS,
  marketingHref,
  metricSortParam,
  dashboardProfit,
  metricValue,
  profitIncludesMarketing,
  rankByMetric,
  type DashboardMetric,
} from "@/lib/domain/dashboard-toko";
import { dashboardOrderHref } from "@/lib/domain/order-list";
import type { SettlementScope } from "@/lib/domain/settlement";
import { currentMonthRange, lastNDays, previousEqualWindow, previousMonthRange } from "@/lib/domain/phase3";
import { feeCoverageRatio } from "@/lib/marketing/allocate";
import { numId, rp, rpCompact } from "@/lib/format";

type Mode = "toko" | "produk";
type Metric = DashboardMetric;
type Preset = "month" | "prev" | "oct2026" | "d7" | "d30" | "custom";
type DimKind = "store" | "channel" | "province" | "city" | "sku" | "brand";

type DimRow = {
  key: string;
  orders: number;
  qty?: number;
  gross?: number;
  net?: number;
  profit?: number;
  hpp?: number;
  fee?: number;
  miss?: boolean;
  sku?: string;
  name?: string;
  mpNet?: number;
  mpCovered?: number;
};

function trendValue(row: { gross?: number; net?: number; profit?: number; hpp?: number; fee?: number; marketing?: number } | undefined, metric: Metric, includeMarketing: boolean): number {
  return metricValue(row, metric, includeMarketing);
}

function rowNotes(row: { miss?: boolean; mpNet?: number; mpCovered?: number }, kind: string): string | undefined {
  const notes: string[] = [];
  if (row.miss) notes.push("HPP belum lengkap");
  if ((kind === "store" || kind === "channel") && row.mpNet != null) {
    const coverage = feeCoverageRatio(row.mpNet, row.mpCovered ?? 0);
    if (coverage != null && coverage < 0.999) notes.push("Sementara");
  }
  return notes.length ? notes.join(" · ") : undefined;
}

function pct(current: number, previous: number) {
  if (!previous) return null;
  return ((current - previous) / Math.abs(previous)) * 100;
}

export function CommerceDashboard({ mode }: { mode: Mode }) {
  const [options, setOptions] = useState<FilterOptions & { brands?: string[]; categories?: string[] } | null>(null);
  const [catalog, setCatalog] = useState<{ skus: { sku: string; name: string }[] }>({ skus: [] });
  const [catalogReady, setCatalogReady] = useState(mode !== "produk");
  const [preset, setPreset] = useState<Preset>("month");
  const initial = currentMonthRange();
  const [from, setFrom] = useState(initial.from);
  const [to, setTo] = useState(initial.to);
  const [compare, setCompare] = useState(true);
  const [metric, setMetric] = useState<Metric>(DEFAULT_DASHBOARD_METRIC);
  const [excludePpn, setExcludePpn] = useState(false);
  const urlReady = useRef(false);
  const [optionsReady, setOptionsReady] = useState(false);
  const [store, setStore] = useState("");
  const [channel, setChannel] = useState("");
  const [status, setStatus] = useState("");
  // Status Pesanan decides on returns: RETURNED shows them, every other choice leaves them out.
  const includeReturns = status === "RETURNED";
  const [skus, setSkus] = useState<string[]>([]);
  const [geo, setGeo] = useState<"provinces" | "cities">("provinces");
  const [report, setReport] = useState<DashboardReport | null>(null);
  const [previous, setPrevious] = useState<DashboardReport | null>(null);
  const [linked, setLinked] = useState<{
    from: string;
    to: string;
    preset: Preset;
    includeReturns: boolean;
    excludePpn: boolean;
    statuses: string[];
    channels: string[];
    stores: string[];
    provinces: string[];
    cities: string[];
    skus: string[];
    brands: string[];
    store: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api<{ reports: { report: DashboardReport }[]; options: FilterOptions }>("/api/dashboard", {
      method: "POST",
      body: JSON.stringify({ query: { ...currentMonthRange(), granularity: "day" }, includeOptions: true }),
    }).then((result) => setOptions(result.options)).catch((err: Error) => setError(err.message)).finally(() => setOptionsReady(true));
    if (mode === "produk") {
      api<{ rows: { sku: string; name: string }[] }>("/api/products/search?limit=20")
        .then((products) => setCatalog({ skus: products.rows ?? [] }))
        .catch(() => undefined)
        .finally(() => setCatalogReady(true));
    }
  }, [mode]);

  // Exclude PPN lives in the URL (?excludePpn=1) so a reload or a shared link keeps it.
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("excludePpn") === "1") setExcludePpn(true);
  }, []);
  useEffect(() => {
    // Skip the first run so the initial false does not wipe ?excludePpn=1 before it is read.
    if (!urlReady.current) { urlReady.current = true; return; }
    const url = new URL(window.location.href);
    if (excludePpn) url.searchParams.set("excludePpn", "1");
    else url.searchParams.delete("excludePpn");
    window.history.replaceState(window.history.state, "", url);
  }, [excludePpn]);

  const query = useMemo<DashboardQuery>(() => ({
    from,
    to,
    granularity: "day",
    channels: channel ? [channel] : [],
    stores: store ? [store] : [],
    provinces: [],
    cities: [],
    statuses: status ? [status] : [],
    couriers: [],
    skus: mode === "produk" ? skus : [],
    brands: [],
    categories: [],
    includeReturns,
    excludePpn,
    scope: mode,
  }), [from, to, channel, store, status, skus, includeReturns, excludePpn, mode]);

  useEffect(() => {
    const compareWindow = previousEqualWindow(from, to);
    const periods = compare
      ? [{ label: "Periode", from, to }, { label: "Pembanding", from: compareWindow.from, to: compareWindow.to }]
      : [{ label: "Periode", from, to }];
    if (!optionsReady) return;
    let cancel = false;
    setLoading(true);
    api<{ reports: { report: DashboardReport }[] }>("/api/dashboard", {
      method: "POST",
      body: JSON.stringify({ query, periods, listPage: 0, listPageSize: 25 }),
    }).then((result) => {
      if (cancel) return;
      setReport(result.reports[0]?.report ?? null);
      setPrevious(compare ? result.reports[1]?.report ?? null : null);
      setLinked({
        from,
        to,
        preset,
        includeReturns,
        excludePpn,
        statuses: query.statuses,
        channels: query.channels,
        stores: query.stores,
        provinces: query.provinces,
        cities: query.cities,
        skus: query.skus,
        brands: query.brands ?? [],
        store,
      });
      setError(null);
    }).catch((err: Error) => { if (!cancel) setError(reported(err, "Gagal memuat dashboard.")); }).finally(() => { if (!cancel) setLoading(false); });
    return () => { cancel = true; };
  }, [query, compare, from, to, status, optionsReady, preset, includeReturns, excludePpn, store]);

  function applyPreset(next: Preset) {
    setPreset(next);
    const today = currentMonthRange().to;
    const range = next === "month" ? currentMonthRange(today)
      : next === "prev" ? previousMonthRange(today)
        : next === "oct2026" ? { from: "2026-10-01", to: "2026-10-31" }
          : next === "d7" ? lastNDays(7, today)
            : next === "d30" ? lastNDays(30, today)
              : null;
    if (range) {
      setFrom(range.from);
      setTo(range.to);
    }
  }

  function reset() {
    const range = currentMonthRange();
    setPreset("month");
    setFrom(range.from);
    setTo(range.to);
    setCompare(true);
    setMetric(DEFAULT_DASHBOARD_METRIC);
    setExcludePpn(false);
    setStore("");
    setChannel("");
    setStatus("");
    setSkus([]);
  }

  const A = report?.kpis;
  const C = previous?.kpis;
  const marketingInProfit = profitIncludesMarketing(mode, skus);
  const headline = A ? dashboardProfit(A.net, A.hpp, A.fee, marketingInProfit ? A.marketing : 0) : 0;
  const priorHeadline = C ? dashboardProfit(C.net, C.hpp, C.fee, marketingInProfit ? C.marketing : 0) : undefined;
  const contribution = A ? A.net - A.fee : 0;
  const priorContribution = C ? C.net - C.fee : undefined;

  function orderHref(extra: { loss?: boolean; unpaid?: boolean; channel?: string; store?: string; province?: string; city?: string; brand?: string; skus?: string; sort?: string; payment?: "paid" | "unpaid" | "paid_selisih"; special?: "profit" | "loss" | "zero" | "hppMissing"; q?: string } = {}) {
    const source = linked ?? { from, to, preset, includeReturns, excludePpn, statuses: query.statuses, channels: query.channels, stores: query.stores, provinces: query.provinces, cities: query.cities, skus: query.skus, brands: query.brands, store };
    return dashboardOrderHref({
      from: source.from,
      to: source.to,
      preset: source.preset,
      statuses: source.statuses,
      channels: source.channels,
      stores: source.stores,
      provinces: source.provinces,
      cities: source.cities,
      skus: source.skus,
      brands: source.brands,
      includeReturns: source.includeReturns,
      excludePpn: source.excludePpn,
      extra: { ...extra, excludeCancelled: true },
    });
  }

  const metricHint = metric === "profit"
    ? (marketingInProfit
      ? "urut Profit · revenue − HPP − biaya platform − marketing"
      : "urut Profit · revenue − HPP − biaya platform · marketing tidak dipecah per SKU")
    : `urut ${METRIC_LABEL[metric]}`;
  const rowHint = metric === "profit"
    ? `${metricHint} · baris SKU, wilayah, brand, dan pesanan tidak memotong marketing`
    : metricHint;
  const productScope = mode === "produk" && skus.length ? `${numId(skus.length)} produk terpilih` : "semua produk";
  const ordersReady = report?.topOrders != null && report?.worstOrders != null;
  const trendColor = metric === "profit" ? "#16a34a" : metric === "gross" ? "#4f46e5" : "#0284c7";
  const productChoices = useMemo(() => {
    const map = new Map<string, string>();
    const remember = (sku: string, name?: string) => {
      const id = sku.trim();
      if (!id) return;
      const label = (name ?? "").trim();
      const current = map.get(id);
      if (current == null) map.set(id, label);
      else if (!current && label && label !== id) map.set(id, label);
    };
    for (const item of catalog.skus) remember(item.sku, item.name);
    for (const row of report?.products ?? []) remember(row.sku || row.key, row.name);
    for (const sku of options?.skus ?? []) remember(sku);
    return [...map.entries()]
      .map(([sku, name]) => ({ sku, name }))
      .sort((a, b) => a.sku.localeCompare(b.sku, "id") || a.name.localeCompare(b.name, "id"));
  }, [catalog.skus, options?.skus, report?.products]);

  function dimHref(kind: DimKind, key: string): string | undefined {
    if (!key) return undefined;
    if (kind === "store") return orderHref({ store: key });
    if (kind === "channel") return orderHref({ channel: key });
    if (kind === "province") return orderHref({ province: key });
    if (kind === "city") return orderHref({ city: key });
    if (kind === "sku") return orderHref({ skus: key });
    return orderHref({ brand: key });
  }

  function dimItems(rows: DimRow[], kind: DimKind): RankItem[] {
    return rankByMetric(rows, metric, "best", DASHBOARD_LIST_PRELOAD, marketingInProfit).map((row) => {
      const key = kind === "sku" ? (row.sku || row.key) : row.key;
      return {
        key: `${kind}:${key || "kosong"}`,
        href: dimHref(kind, key),
        title: kind === "sku" ? (row.name || key || "—") : (key || "—"),
        meta: kind === "sku" && row.name ? `${key} · ${numId(row.orders)} pesanan` : `${numId(row.orders)} pesanan · ${numId(row.qty ?? 0)} pcs`,
        value: metricValue(row, metric, marketingInProfit),
        profit: metricValue(row, "profit", marketingInProfit),
        valueIsProfit: metric === "profit",
        warn: rowNotes(row, kind),
      };
    });
  }

  function contributionChart(rows: DimRow[], kind: DimKind, othersHref: string): ReactNode {
    const input: ShareInput[] = rows.map((row) => {
      const key = kind === "sku" ? (row.sku || row.key) : row.key;
      return {
        key: key || "kosong",
        label: kind === "sku" ? (row.name || key || "—") : (key || "—"),
        value: metricValue(row, metric, marketingInProfit),
        href: dimHref(kind, key),
      };
    });
    const chart = shareSlices(input, { othersHref });
    if (!chart.slices.length) return null;
    let colorIndex = 0;
    const slices = chart.slices.map((slice) => ({
      ...slice,
      color: slice.others ? OTHERS_COLOR : CHART_PAL[colorIndex++ % CHART_PAL.length],
    }));
    return (
      <div className="share-chart">
        <ShareDonut slices={slices} centerLabel={METRIC_LABEL[metric]} />
        {chart.omittedNegative ? <div className="mut small">Irisan memakai nilai positif. {numId(chart.omittedNegative)} baris negatif tetap ada di daftar.</div> : null}
      </div>
    );
  }

  function orderItems(rows: DashboardOrderRow[] | undefined, direction: "best" | "worst"): RankItem[] {
    const sort = metricSortParam(metric, direction);
    return (rows ?? []).map((row) => ({
      key: `${direction}:${row.noPesanan}`,
      href: orderHref({ q: row.noPesanan, sort }),
      title: row.noPesanan || "—",
      meta: [row.storeName, row.channel, row.day].filter(Boolean).join(" · "),
      value: metricValue(row, metric, false),
      profit: row.profit,
      valueIsProfit: metric === "profit",
      warn: row.miss ? "HPP belum lengkap" : undefined,
    }));
  }

  const geoRows = (geo === "provinces" ? report?.provinces : report?.cities) ?? [];
  const geoKind: DimKind = geo === "provinces" ? "province" : "city";
  const marketingRows: RankItem[] = [...(report?.marketingLines ?? [])]
    .sort((a, b) => b.spend - a.spend)
    .slice(0, DASHBOARD_LIST_PRELOAD)
    .map((row) => ({
      key: `${row.store}:${row.platform}`,
      href: marketingHref({ from: linked?.from ?? from, to: linked?.to ?? to, store: row.store }),
      title: row.store || "—",
      meta: [row.platform, row.channels.length ? row.channels.join(" + ") : ""].filter(Boolean).join(" · "),
      value: row.spend,
    }));
  const unpaidRows: RankItem[] = (report?.unpaidOrders ?? []).slice(0, DASHBOARD_UNPAID_LIMIT).map((row) => ({
    key: `unpaid:${row.noPesanan}`,
    href: orderHref({ q: row.noPesanan, payment: "unpaid", unpaid: true }),
    title: row.noPesanan || "—",
    meta: [row.storeName, row.channel, row.day].filter(Boolean).join(" · "),
    value: row.net,
    profit: row.profit,
    warn: row.miss ? "HPP belum lengkap" : undefined,
  }));
  const allHref = orderHref({});
  const lossReady = report?.lossOrders != null;
  const lossHref = orderHref({ special: "loss", sort: "profit" });
  const lossRows: RankItem[] = (report?.lossOrders?.rows ?? []).map((row) => ({
    key: `loss:${row.noPesanan}`,
    href: orderHref({ q: row.noPesanan, special: "loss", sort: "profit" }),
    title: row.noPesanan || "—",
    meta: [row.storeName, row.channel, row.day].filter(Boolean).join(" · "),
    value: row.profit,
    profit: row.profit,
    valueIsProfit: true,
    warn: row.miss ? "HPP belum lengkap" : undefined,
  }));

  return (
    <div>
      {error ? <div className="warnbox">{error}</div> : null}
      <div className="pagehead">
        <div className="desc">
          <b>Profit</b> = Revenue − HPP − Biaya platform − Marketing. Marketing dari Master Marketing Spending, filter toko, channel, dan periode yang sama. <b>Kontribusi sebelum HPP</b> = Revenue − Biaya platform. Batal tidak dihitung. Retur tampil terpisah dan {includeReturns ? "sedang ikut di angka (status RETURNED dipilih)" : "tidak masuk angka utama; pilih status RETURNED untuk melihatnya"}.{excludePpn ? " Mode Exclude PPN aktif: Revenue ÷ 1,11 dan HPP tanpa ×1,11. Biaya platform dan marketing tidak diubah." : ""}
          {mode === "produk" ? " Angka produk dihitung dari baris penjualan per SKU, sesudah paket dipecah." : ""}
        </div>
        <div className="actions">
          <ActionButton className="btn" onClick={() => downloadExport(mode === "toko" ? "dashboard-toko.xlsx" : "dashboard-produk.xlsx", { target: "dashboard", format: "xlsx", query, mode }).then(() => reportedOk("Ekspor selesai.")).catch((err: Error) => setError(reported(err, "Ekspor gagal.")))}>Export</ActionButton>
        </div>
      </div>
      <div className="filterbar">
        {mode === "produk" ? (
          <div className="f"><label>Produk</label>
            <ProductPicker choices={productChoices} selected={skus} loading={!catalogReady} onChange={(next) => setSkus(normalizeProductSkus(next))} />
          </div>
        ) : null}
        <div className="f"><label>Toko</label>
          <select value={store} onChange={(event) => setStore(event.target.value)}><option value="">Semua toko</option>{(options?.stores ?? []).map((item) => <option key={item}>{item}</option>)}</select>
        </div>
        <div className="f"><label>Periode</label>
          <select value={preset} onChange={(event) => applyPreset(event.target.value as Preset)}>
            <option value="month">Bulan berjalan</option>
            <option value="prev">Bulan lalu</option>
            <option value="oct2026">Oktober 2026</option>
            <option value="d7">7 hari terakhir</option>
            <option value="d30">30 hari terakhir</option>
            <option value="custom">Pilih tanggal…</option>
          </select>
        </div>
        {preset === "custom" ? (
          <div className="f"><label>Tanggal</label>
            <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
              <input type="date" value={from} onChange={(event) => setFrom(event.target.value)} />
              <span className="mut">s/d</span>
              <input type="date" value={to} onChange={(event) => setTo(event.target.value)} />
            </div>
          </div>
        ) : null}
        <div className="f"><label>Metrik</label>
          <div className="seg">{DASHBOARD_METRICS.map((item) => <button key={item} className={metric === item ? "on" : ""} onClick={() => setMetric(item)}>{METRIC_LABEL[item]}</button>)}</div>
        </div>
        <div className="f"><label>Status pesanan</label>
          <select value={status} onChange={(event) => setStatus(event.target.value)}>
            <option value="">Tanpa batal &amp; retur</option>
            {(options?.statuses ?? ["PROCESSING", "SHIPPED", "COMPLETED"]).filter((item) => !/return|cancel/i.test(item)).map((item) => <option key={item}>{item}</option>)}
            <option value="RETURNED">Retur (RETURNED)</option>
          </select>
        </div>
        <div className="f"><label>&nbsp;</label>
          <button type="button" className={`tog ${excludePpn ? "on" : ""}`} aria-pressed={excludePpn} onClick={() => setExcludePpn((value) => !value)}><i /><b>Exclude PPN</b></button>
        </div>
        <div className="f"><label>Channel</label>
          <select value={channel} onChange={(event) => setChannel(event.target.value)}><option value="">Semua channel</option>{(options?.channels ?? []).map((item) => <option key={item}>{item}</option>)}</select>
        </div>
        <div className="f"><label>&nbsp;</label>
          <button className={`tog ${compare ? "on" : ""}`} onClick={() => setCompare((value) => !value)}><i /><b>Bandingkan periode</b></button>
        </div>
        <div className="f"><label>&nbsp;</label><button className="btn ghost" onClick={reset}>Reset filter</button></div>
      </div>
      {A ? (
        <>
          <div className="grid g5">
            <Kpi label="Penjualan Kotor" value={rpCompact(A.gross)} hint="sebelum diskon" current={A.gross} prior={C?.gross} compare={compare} />
            <Kpi label="Diskon" value={rpCompact(A.disc)} hint={A.gross ? `${((A.disc / A.gross) * 100).toFixed(1).replace(".", ",")}% dari kotor` : ""} current={A.disc} prior={C?.disc} compare={compare} invert />
            <Kpi label="Revenue Bersih" value={rpCompact(A.net)} hint={excludePpn ? "kotor − diskon · tanpa PPN (÷ 1,11)" : "kotor − diskon"} current={A.net} prior={C?.net} compare={compare} />
            <Kpi label="Total HPP" value={rpCompact(A.hpp)} hint={A.missingSkus ? `${A.missingSkus} SKU belum ada HPP (dihitung 0)` : excludePpn ? "DPP tanpa PPN (tanpa × 1,11)" : "DPP × 1,11 (inkl. PPN)"} current={A.hpp} prior={C?.hpp} compare={compare} invert />
            <Kpi label="Total Biaya Platform" value={rpCompact(A.fee)} hint="dari impor pembayaran · pajak tidak dipotong" current={A.fee} prior={C?.fee} compare={compare} invert />
            <Kpi label="Total Marketing Spending" value={rpCompact(A.marketing)} hint={marketingInProfit ? "dari Master Marketing Spending · filter toko, channel, dan periode yang sama" : "dari Master Marketing Spending · tidak dipecah per SKU, tidak dipotong saat produk disaring"} current={A.marketing} prior={C?.marketing} compare={compare} invert />
            <Kpi label="Kontribusi sebelum HPP" value={rpCompact(contribution)} hint="revenue − biaya platform" current={contribution} prior={priorContribution} compare={compare} />
            <Kpi label="Profit" value={rpCompact(headline)} hint={A.net ? `margin ${((headline / A.net) * 100).toFixed(1).replace(".", ",")}% · ${marketingInProfit ? "setelah marketing" : "marketing tidak dipecah per SKU"}` : "revenue − HPP − biaya platform − marketing"} current={headline} prior={priorHeadline} compare={compare} tone={headline > 0 ? "ok" : headline < 0 ? "bad" : undefined} />
            <Kpi label="Retur (info)" value={A.returnsOrders == null ? "—" : numId(A.returnsOrders)} hint={A.returnsNet == null ? "menunggu migrasi 0018" : rp(A.returnsNet)} current={A.returnsOrders ?? 0} prior={C?.returnsOrders} compare={compare && A.returnsOrders != null} money={false} />
            <Kpi label="Jumlah Pesanan" value={numId(A.orders)} hint="tanpa batal, tanpa retur kecuali status RETURNED dipilih" current={A.orders} prior={C?.orders} compare={compare} money={false} />
            <Kpi label="Qty Terjual" value={`${numId(A.qty)} pcs`} hint="" current={A.qty} prior={C?.qty} compare={compare} money={false} />
            <Kpi label="AOV" value={rpCompact(A.aov)} hint="Revenue Bersih ÷ Jumlah Pesanan" current={A.aov} prior={C?.aov} compare={compare} />
          </div>
          {A.missingSkus ? (
            <div className="warnbox mt"><b>{A.missingSkus} SKU belum punya HPP</b> di periode ini — dihitung <b>Rp0</b>, sehingga Profit terlihat lebih besar dari seharusnya.{A.missingSkuSample?.length ? ` Contoh: ${A.missingSkuSample.join(", ")}.` : ""} <a href="/produk/hpp">Lengkapi di Master Data › HPP</a></div>
          ) : null}
          <CompletenessBanner mpNet={A.mpNet} mpCovered={A.mpCovered} marketingThrough={report?.marketingThrough} periodTo={to} returnsOrders={A.returnsOrders} returnsNet={A.returnsNet} includeReturns={includeReturns} />
          <div className="formula">{marketingInProfit ? <><b>Profit</b> = Revenue <b>{rp(A.net)}</b> − HPP <b>{rp(A.hpp)}</b> − Biaya platform <b>{rp(A.fee)}</b> − Marketing <b>{rp(A.marketing)}</b> = <b className={headline > 0 ? "up" : headline < 0 ? "dn" : undefined}>{rp(headline)}</b>. Margin = Profit / Revenue Bersih.</> : <><b>Profit</b> = Revenue <b>{rp(A.net)}</b> − HPP <b>{rp(A.hpp)}</b> − Biaya platform <b>{rp(A.fee)}</b> = <b className={headline > 0 ? "up" : headline < 0 ? "dn" : undefined}>{rp(headline)}</b>. Marketing <b>{rp(A.marketing)}</b> tidak dipecah per SKU, jadi tidak dipotong saat produk disaring.</>} Kontribusi sebelum HPP = <b>{rp(contribution)}</b>.</div>
          <div className="card mt">
            <h3>{mode === "toko" ? TOKO_SECTIONS[0] : PRODUK_SECTIONS[0]} <small>{METRIC_LABEL[metric]} per hari{mode === "produk" ? ` · ${productScope}` : ""}</small></h3>
            <BarChart
              labels={(report?.trend ?? []).map((row) => dayShort(row.bucket))}
              series={[
                ...(compare && previous ? [{ name: "Pembanding", values: align(previous.trend, report?.trend ?? []).map((row) => trendValue(row, metric, marketingInProfit)), color: "#c9cde0" }] : []),
                { name: METRIC_LABEL[metric], values: (report?.trend ?? []).map((row) => trendValue(row, metric, marketingInProfit)), color: trendColor },
              ]}
            />
          </div>
          {mode === "toko" ? (
            <>
              {TOKO_SECTIONS.slice(1).map((title) => {
                if (title === "Top 10 toko") return <ScrollRank key={title} title={title} hint={metricHint} moreHref={allHref} loading={loading} empty="Tidak ada toko pada periode ini." rows={dimItems(report?.stores ?? [], "store")} chart={contributionChart(report?.stores ?? [], "store", allHref)} />;
                if (title === "Top 10 channel") return <ScrollRank key={title} title={title} hint={metricHint} moreHref={allHref} loading={loading} empty="Tidak ada channel pada periode ini." rows={dimItems(report?.channels ?? [], "channel")} chart={contributionChart(report?.channels ?? [], "channel", allHref)} />;
                if (title === "Top 10 Provinsi/Kota") return (
                  <ScrollRank
                    key={title}
                    title={title}
                    hint={rowHint}
                    moreHref={allHref}
                    loading={loading}
                    empty="Tidak ada wilayah pada periode ini."
                    rows={dimItems(geoRows, geoKind)}
                    chart={contributionChart(geoRows, geoKind, allHref)}
                    toolbar={(
                      <div className="seg sm">
                        <button className={geo === "provinces" ? "on" : ""} onClick={() => setGeo("provinces")}>Provinsi</button>
                        <button className={geo === "cities" ? "on" : ""} onClick={() => setGeo("cities")}>Kota</button>
                      </div>
                    )}
                  />
                );
                if (title === "Top 10 Produk") return <ScrollRank key={title} title={title} hint={rowHint} moreHref={allHref} loading={loading} empty="Tidak ada produk pada periode ini." rows={dimItems(report?.products ?? [], "sku")} />;
                if (title === "Top 10 Brand") return <ScrollRank key={title} title={title} hint={rowHint} moreHref={allHref} loading={loading} empty="Tidak ada brand pada periode ini." rows={dimItems((report?.brands ?? []).filter((row) => row.key), "brand")} chart={contributionChart((report?.brands ?? []).filter((row) => row.key), "brand", allHref)} />;
                if (title === "Top 10 Pesanan Terbaik") return <ScrollRank key={title} title={title} hint={ordersReady ? `${rowHint} · terbaik di atas` : "Menunggu migrasi 0020"} moreHref={orderHref({ sort: metricSortParam(metric, "best") })} loading={loading} empty={ordersReady ? "Tidak ada pesanan pada periode ini." : "Daftar pesanan belum tersedia."} rows={orderItems(report?.topOrders?.[metric], "best")} />;
                if (title === "Top 10 Pesanan Terburuk") return (
                  <ScrollRank
                    key={title}
                    title={title}
                    hint={lossReady ? "pesanan rugi saja (profit < 0) · terendah di atas · profit pesanan tanpa marketing" : "Menunggu migrasi 0030"}
                    moreHref={lossHref}
                    moreLabel="Lihat semua pesanan rugi"
                    loading={loading}
                    empty={lossReady ? "Tidak ada pesanan rugi pada filter ini." : "Daftar pesanan rugi belum tersedia."}
                    rows={lossRows}
                    summary={lossReady ? (
                      <Link href={lossHref} className="loss-summary">
                        <b>{numId(report?.lossOrders?.orders ?? 0)} pesanan rugi</b> · total kerugian <b className="dn">{rp(Math.abs(report?.lossOrders?.loss ?? 0))}</b> · analisis rugi di Master Pesanan →
                      </Link>
                    ) : null}
                  />
                );
                if (title === "Top 10 Marketing Spending") return <ScrollRank key={title} title={title} hint="pengeluaran iklan terbesar pada periode ini" moreHref={marketingHref({ from: linked?.from ?? from, to: linked?.to ?? to, store: (linked?.store ?? store) || undefined })} moreLabel="Buka marketing" loading={loading} empty="Tidak ada marketing pada periode ini." rows={marketingRows} />;
                if (title === "Pesanan Belum Terbayarkan") {
                  const settlementScope: SettlementScope | null = linked ? {
                    from: linked.from,
                    to: linked.to,
                    preset: linked.preset,
                    q: "",
                    channels: linked.channels,
                    stores: linked.stores,
                    provinces: linked.provinces,
                    cities: linked.cities,
                    statuses: linked.statuses,
                    brands: linked.brands,
                    skus: linked.skus,
                    includeReturns: linked.includeReturns,
                    excludePpn: linked.excludePpn,
                  } : null;
                  return (
                    <div key={title}>
                      {settlementScope ? <UnpaidSettlementPanel scope={settlementScope} /> : null}
                      <ScrollRank
                        title={title}
                        hint={report?.unpaidOrders == null ? "Menunggu migrasi 0020" : "Top 20 menurut laporan dashboard. Ringkasan di atas yang sama dengan Master Pesanan."}
                        moreHref={orderHref({ payment: "unpaid", unpaid: true })}
                        loading={loading}
                        empty={report?.unpaidOrders == null ? "Daftar pesanan belum tersedia." : "Tidak ada pesanan belum terbayar pada periode ini."}
                        rows={unpaidRows}
                      />
                    </div>
                  );
                }
                return null;
              })}
            </>
          ) : (
            <>
              <ScrollRank title={PRODUK_SECTIONS[1]} hint={`${rowHint} · ${productScope}`} moreHref={allHref} loading={loading} empty="Tidak ada produk pada periode ini." rows={dimItems(report?.products ?? [], "sku")} chart={contributionChart(report?.products ?? [], "sku", allHref)} />
              <ScrollRank
                title={PRODUK_SECTIONS[2]}
                hint={`${rowHint} · ${productScope}`}
                moreHref={allHref}
                loading={loading}
                empty="Tidak ada wilayah pada periode ini."
                rows={dimItems(geoRows, geoKind)}
                chart={contributionChart(geoRows, geoKind, allHref)}
                toolbar={(
                  <div className="seg sm">
                    <button className={geo === "provinces" ? "on" : ""} onClick={() => setGeo("provinces")}>Provinsi</button>
                    <button className={geo === "cities" ? "on" : ""} onClick={() => setGeo("cities")}>Kota</button>
                  </div>
                )}
              />
              <ScrollRank title={PRODUK_SECTIONS[3]} hint={`${metricHint} · ${productScope}`} moreHref={allHref} loading={loading} empty="Tidak ada toko pada periode ini." rows={dimItems(report?.stores ?? [], "store")} chart={contributionChart(report?.stores ?? [], "store", allHref)} />
              <ScrollRank title={PRODUK_SECTIONS[4]} hint={`${metricHint} · ${productScope}`} moreHref={allHref} loading={loading} empty="Tidak ada channel pada periode ini." rows={dimItems(report?.channels ?? [], "channel")} chart={contributionChart(report?.channels ?? [], "channel", allHref)} />
            </>
          )}
          <div className="note mt">
            <b>Catatan perhitungan</b>
            <ul>
              <li><b>Profit</b> = Revenue bersih − HPP − biaya platform − marketing. Margin = Profit / Revenue bersih. Marketing memakai Master Marketing Spending dengan filter toko, channel, dan periode yang sama dengan kartu Total Marketing Spending. <b>Kontribusi sebelum HPP</b> = Revenue − Biaya platform. HPP yang belum ada dihitung 0 dan ditandai HPP belum lengkap.</li>
              <li><b>Penjualan Kotor</b> = jumlah sub total. <b>Revenue</b> = jumlah line revenue setelah diskon baris. Angka hijau berarti profit positif, angka merah berarti profit negatif.</li>
              <li><b>Produk</b> dihitung dari baris penjualan per SKU. Paket yang sudah dipecah ikut sebagai SKU komponen, sama dengan Profit Produk. Filter produk kosong berarti semua SKU.</li>
              <li><b>Biaya platform</b> dari impor pembayaran. PPh dicatat tetapi tidak mengurangi profit. Biaya iklan GMV Max dan Voucher GMV Max dicatat tetapi tidak dipotong di sini.</li>
              <li><b>Marketing</b> dipotong di kartu Profit, tren, toko, dan channel. Iklan tidak punya SKU, jadi baris produk, wilayah, brand, dan pesanan tetap revenue − HPP − biaya platform. Saat Dashboard Produk menyaring SKU, marketing tidak dipotong dari Profit karena tidak bisa dipecah ke SKU itu. TikTok Ads dibagi ke TikTok dan Tokopedia menurut revenue toko itu. Shopee Ads, CPAS, dan Meta Ads masuk ke Shopee. Filter channel hanya memotong iklan channel itu.</li>
              <li>Pesanan <b>batal</b> tidak dihitung. <b>Retur</b> tetap ada di data dan ditampilkan sebagai angka info. Angka utama mengikutkannya hanya bila status RETURNED dipilih. Pesanan Dihapus tidak dihitung. Pesanan -R (harga 0) ikut sebagai biaya promosi bila revenue-nya nol.</li>
              <li>Profit bertanda <b>Sementara</b> bila biaya platform belum menutup 100% revenue marketplace. Irisan diagram memakai nilai positif; baris negatif tetap di daftar.</li>
            </ul>
          </div>
        </>
      ) : <div className="card" style={{ position: "relative" }}>{loading ? <div className="table-loading" role="status"><Spinner /> Memuat…</div> : "Memuat…"}</div>}
    </div>
  );
}

function ProductPicker({
  choices,
  selected,
  loading,
  onChange,
}: {
  choices: { sku: string; name: string }[];
  selected: string[];
  loading: boolean;
  onChange: (skus: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [remote, setRemote] = useState(choices);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const timer = setTimeout(() => {
      api<{ rows: { sku: string; name: string }[] }>(`/api/products/search?q=${encodeURIComponent(q)}&limit=20`)
        .then((result) => setRemote(result.rows ?? []))
        .catch(() => setRemote(choices));
    }, 250);
    return () => clearTimeout(timer);
  }, [q, choices]);
  useEffect(() => {
    if (!open) return;
    function onDoc(event: MouseEvent) {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  const needle = q.trim().toLowerCase();
  const shown = (remote.length ? remote : choices).filter((item) => !needle || item.sku.toLowerCase().includes(needle) || item.name.toLowerCase().includes(needle)).slice(0, 20);
  const picked = new Set(selected);
  const label = loading ? "Memuat produk…" : selected.length === 0 ? "Semua produk" : selected.length === 1 ? (choices.find((item) => item.sku === selected[0])?.name || selected[0]) : `${numId(selected.length)} produk`;
  function toggle(sku: string) {
    onChange(picked.has(sku) ? selected.filter((item) => item !== sku) : [...selected, sku]);
  }
  return (
    <div className="sku-pick" ref={box}>
      <button type="button" className="btn sku-btn" aria-expanded={open} onClick={() => setOpen((value) => !value)}>{label}</button>
      {selected.length ? (
        <div className="sku-chips">
          {selected.slice(0, 4).map((sku) => (
            <button type="button" key={sku} className="sku-chip" onClick={() => toggle(sku)} aria-label={`Hapus ${sku}`}>{sku} ×</button>
          ))}
          {selected.length > 4 ? <span className="mut small">+{numId(selected.length - 4)}</span> : null}
        </div>
      ) : null}
      {open ? (
        <div className="sku-panel">
          <input type="text" value={q} placeholder="Cari SKU atau nama" aria-label="Cari produk" onChange={(event) => setQ(event.target.value)} autoFocus />
          <div className="sku-list" role="group" aria-label="Pilih produk">
            {shown.map((item) => (
              <label key={item.sku}>
                <input type="checkbox" checked={picked.has(item.sku)} onChange={() => toggle(item.sku)} />
                <span><b>{item.sku}</b>{item.name ? <span className="mut"> · {item.name}</span> : null}</span>
              </label>
            ))}
            {!shown.length ? <div className="mut small">{loading ? "Memuat…" : "Tidak ada produk yang cocok."}</div> : null}
          </div>
          {choices.length > shown.length ? <div className="mut small">Menampilkan {numId(shown.length)} dari {numId(needle ? choices.filter((item) => item.sku.toLowerCase().includes(needle) || item.name.toLowerCase().includes(needle)).length : choices.length)}. Persempit pencarian.</div> : null}
          {selected.length ? <button type="button" className="btn ghost sm" onClick={() => onChange([])}>Semua produk</button> : null}
        </div>
      ) : null}
    </div>
  );
}

function align(source: DashboardReport["trend"], target: DashboardReport["trend"]) {
  return target.map((_, index) => source[index]);
}

function Kpi({ label, value, hint, current, prior, compare, invert, money = true, tone }: { label: string; value: string; hint: string; current: number; prior?: number; compare: boolean; invert?: boolean; money?: boolean; tone?: "ok" | "bad" }) {
  const delta = compare && prior != null ? pct(current, prior) : null;
  const good = delta == null ? true : invert ? delta <= 0 : delta >= 0;
  return (
    <div className="card kpi">
      <div className="l">{label}</div>
      <div className="v" style={tone ? { color: tone === "bad" ? "var(--bad)" : "var(--ok)" } : undefined}>{value}</div>
      <div className="s">{hint}</div>
      {compare ? <div className="s cmpv">{delta == null ? "—" : <span className={good ? "up" : "dn"}>{delta >= 0 ? "▲" : "▼"} {Math.abs(delta).toFixed(1).replace(".", ",")}%</span>} {prior != null ? <span className="mut">vs {money ? rpCompact(prior) : numId(prior)}</span> : null}</div> : null}
    </div>
  );
}
