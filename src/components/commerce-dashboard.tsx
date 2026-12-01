"use client";

import { useEffect, useMemo, useState } from "react";
import { BarChart } from "@/components/charts";
import { CompletenessBanner, ProductLossList, ScrollRank, WaterfallTable, asReady, type ProfitRow, type RankItem } from "@/components/dashboard-profit";
import { downloadExport } from "@/components/download";
import { ActionButton, reported, reportedOk, Spinner, TableShell } from "@/components/ui/feedback";
import { Pager, useClientPage } from "@/components/ui/pager";
import { api } from "@/lib/api-client";
import type { DashboardOrderRow, DashboardQuery, DashboardReport, FilterOptions, GroupRow } from "@/lib/db/types";
import { dayShort } from "@/lib/domain/aggregate";
import {
  DASHBOARD_LIST_PRELOAD,
  DASHBOARD_METRICS,
  DASHBOARD_UNPAID_LIMIT,
  DEFAULT_DASHBOARD_METRIC,
  METRIC_LABEL,
  TOKO_SECTIONS,
  marketingHref,
  metricSortParam,
  metricValue,
  productProfit,
  rankByMetric,
  type DashboardMetric,
} from "@/lib/domain/dashboard-toko";
import { dashboardOrderHref, signedClass } from "@/lib/domain/order-list";
import { currentMonthRange, lastNDays, previousEqualWindow, previousMonthRange } from "@/lib/domain/phase3";
import { feeCoverageRatio } from "@/lib/marketing/allocate";
import { numId, rp, rpCompact } from "@/lib/format";

type Mode = "toko" | "produk";
type Metric = DashboardMetric;
type Preset = "month" | "prev" | "oct2026" | "d7" | "d30" | "custom";

function trendValue(row: { gross?: number; net?: number; profit?: number; hpp?: number; fee?: number } | undefined, metric: Metric): number {
  return metricValue(row, metric);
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
  const [catalog, setCatalog] = useState<{ brands: { name: string }[]; categories: { name: string }[]; skus: { sku: string; name: string }[] }>({ brands: [], categories: [], skus: [] });
  const [preset, setPreset] = useState<Preset>("month");
  const initial = currentMonthRange();
  const [from, setFrom] = useState(initial.from);
  const [to, setTo] = useState(initial.to);
  const [compare, setCompare] = useState(true);
  const [metric, setMetric] = useState<Metric>(DEFAULT_DASHBOARD_METRIC);
  const [includeReturns, setIncludeReturns] = useState(false);
  const [optionsReady, setOptionsReady] = useState(false);
  const [store, setStore] = useState("");
  const [channel, setChannel] = useState("");
  const [status, setStatus] = useState("");
  const [sku, setSku] = useState("");
  const [brand, setBrand] = useState("");
  const [category, setCategory] = useState("");
  const [geo, setGeo] = useState<"provinces" | "cities">("provinces");
  const [report, setReport] = useState<DashboardReport | null>(null);
  const [previous, setPrevious] = useState<DashboardReport | null>(null);
  const [linked, setLinked] = useState<{
    from: string;
    to: string;
    preset: Preset;
    includeReturns: boolean;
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
      Promise.all([
        api<{ id: string; name: string }[]>("/api/catalog/merek"),
        api<{ id: string; name: string }[]>("/api/catalog/kategori"),
        api<{ rows: { sku: string; name: string }[] }>("/api/products?dataStatus=active"),
      ]).then(([brands, categories, products]) => {
        setCatalog({ brands, categories, skus: products.rows ?? [] });
      }).catch(() => undefined);
    }
  }, [mode]);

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
    skus: sku ? [sku] : [],
    brands: brand ? [brand] : [],
    categories: category ? [category] : [],
    includeReturns,
  }), [from, to, channel, store, status, sku, brand, category, includeReturns]);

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
      body: JSON.stringify({ query, periods }),
    }).then((result) => {
      if (cancel) return;
      setReport(result.reports[0]?.report ?? null);
      setPrevious(compare ? result.reports[1]?.report ?? null : null);
      setLinked({
        from,
        to,
        preset,
        includeReturns,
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
  }, [query, compare, from, to, status, optionsReady, preset, includeReturns, store]);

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
    setIncludeReturns(false);
    setStore("");
    setChannel("");
    setStatus("");
    setSku("");
    setBrand("");
    setCategory("");
  }

  const A = report?.kpis;
  const C = previous?.kpis;
  const headline = A ? productProfit(A.net, A.hpp, A.fee) : 0;
  const priorHeadline = C ? productProfit(C.net, C.hpp, C.fee) : undefined;
  const contribution = A ? A.net - A.fee : 0;
  const priorContribution = C ? C.net - C.fee : undefined;

  function orderHref(extra: { loss?: boolean; unpaid?: boolean; channel?: string; store?: string; province?: string; city?: string; brand?: string; skus?: string; sort?: string; payment?: "paid" | "unpaid" | "paid_selisih"; special?: "profit" | "loss" | "zero" | "hppMissing"; q?: string } = {}) {
    const source = linked ?? { from, to, preset, includeReturns, statuses: query.statuses, channels: query.channels, stores: query.stores, provinces: query.provinces, cities: query.cities, skus: query.skus, brands: query.brands, store };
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
      extra: { ...extra, excludeCancelled: true },
    });
  }

  function toProfit(row: GroupRow, key = row.key): ProfitRow {
    return {
      key,
      orders: row.orders,
      qty: row.qty,
      net: row.net ?? 0,
      gross: row.gross ?? 0,
      hpp: row.hpp,
      fee: row.fee,
      marketing: row.marketing,
      miss: row.miss,
      mpNet: row.mpNet,
      mpCovered: row.mpCovered,
      returnQty: row.returnQty,
      returnNet: row.returnNet,
    };
  }

  const channelProfitRows = (report?.channels ?? []).map((row) => ({
    ...toProfit(row),
    profit: row.profit ?? productProfit(row.net ?? 0, row.hpp ?? 0, row.fee ?? 0),
  }));
  const channelsBySku = new Map<string, ProfitRow[]>();
  for (const row of report?.productChannels ?? []) {
    const list = channelsBySku.get(row.sku) ?? [];
    list.push({ key: row.channel, orders: row.orders, qty: row.qty, net: row.net, hpp: row.hpp, fee: row.fee, miss: row.miss });
    channelsBySku.set(row.sku, list);
  }
  const productRows: ProfitRow[] = (report?.products ?? []).map((row) => {
    const net = row.net ?? 0;
    const hpp = row.hpp ?? 0;
    const qty = row.qty || 0;
    return {
      ...toProfit(row, row.sku),
      key: row.name ? `${row.sku} · ${row.name}` : row.sku,
      sku: row.sku,
      promo: Math.abs(net) < 1 && hpp > 0,
      anomaly: qty > 0 && net > 0 && hpp / qty > net / qty,
      children: channelsBySku.get(row.sku),
    };
  });
  const previousProducts = (previous?.products ?? []).map((row) => toProfit(row, row.name ? `${row.sku} · ${row.name}` : row.sku));
  const losingProducts = productRows.map((row) => asReady({ ...row, key: row.key })).filter((row) => row.profit < 0).sort((a, b) => a.profit - b.profit);
  const netRank = [...productRows].sort((a, b) => b.net - a.net);
  const netSum = netRank.reduce((sum, row) => sum + row.net, 0);
  const topShare = (count: number) => netSum ? netRank.slice(0, count).reduce((sum, row) => sum + row.net, 0) / netSum : 0;
  const thinProducts = productRows.map((row) => asReady(row)).filter((row) => row.profit >= 0 && row.margin != null && row.margin < 0.1 && row.net > 0).sort((a, b) => (a.margin ?? 0) - (b.margin ?? 0));
  const metricHint = `urut ${METRIC_LABEL[metric]} · profit = revenue − HPP − biaya platform, tanpa marketing`;
  const ordersReady = report?.topOrders != null && report?.worstOrders != null;
  const trendColor = metric === "profit" ? "#16a34a" : metric === "gross" ? "#4f46e5" : "#0284c7";

  function dimItems(
    rows: { key: string; orders: number; qty?: number; gross?: number; net?: number; profit?: number; hpp?: number; fee?: number; miss?: boolean; sku?: string; name?: string; mpNet?: number; mpCovered?: number }[],
    kind: "store" | "channel" | "province" | "city" | "sku" | "brand",
  ): RankItem[] {
    return rankByMetric(rows, metric, "best", DASHBOARD_LIST_PRELOAD).map((row) => {
      const key = kind === "sku" ? (row.sku || row.key) : row.key;
      const href = !key ? undefined
        : kind === "store" ? orderHref({ store: key })
          : kind === "channel" ? orderHref({ channel: key })
            : kind === "province" ? orderHref({ province: key })
              : kind === "city" ? orderHref({ city: key })
                : kind === "sku" ? orderHref({ skus: key })
                  : orderHref({ brand: key });
      return {
        key: `${kind}:${key || "kosong"}`,
        href,
        title: kind === "sku" ? (row.name || key || "—") : (key || "—"),
        meta: kind === "sku" && row.name ? `${key} · ${numId(row.orders)} pesanan` : `${numId(row.orders)} pesanan · ${numId(row.qty ?? 0)} pcs`,
        value: metricValue(row, metric),
        profit: row.profit ?? productProfit(row.net ?? 0, row.hpp ?? 0, row.fee ?? 0),
        valueIsProfit: metric === "profit",
        warn: rowNotes(row, kind),
      };
    });
  }

  function orderItems(rows: DashboardOrderRow[] | undefined, direction: "best" | "worst"): RankItem[] {
    const sort = metricSortParam(metric, direction);
    return (rows ?? []).map((row) => ({
      key: `${direction}:${row.noPesanan}`,
      href: orderHref({ q: row.noPesanan, sort }),
      title: row.noPesanan || "—",
      meta: [row.storeName, row.channel, row.day].filter(Boolean).join(" · "),
      value: metricValue(row, metric),
      profit: row.profit,
      valueIsProfit: metric === "profit",
      warn: row.miss ? "HPP belum lengkap" : undefined,
    }));
  }

  const geoRows = (geo === "provinces" ? report?.provinces : report?.cities) ?? [];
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

  return (
    <div>
      {error ? <div className="warnbox">{error}</div> : null}
      <div className="pagehead">
        <div className="desc">
          <b>Profit</b> = Revenue − HPP − Biaya platform. Marketing tidak dipotong. <b>Kontribusi sebelum HPP</b> = Revenue − Biaya platform. Batal tidak dihitung. Retur tampil terpisah dan {includeReturns ? "sedang ikut di angka" : "tidak masuk angka utama"}.
        </div>
        <div className="actions">
          <ActionButton className="btn" onClick={() => downloadExport(mode === "toko" ? "dashboard-toko.xlsx" : "dashboard-produk.xlsx", { target: "dashboard", format: "xlsx", query, mode }).then(() => reportedOk("Ekspor selesai.")).catch((err: Error) => setError(reported(err, "Ekspor gagal.")))}>Export</ActionButton>
        </div>
      </div>
      <div className="filterbar">
        {mode === "toko" ? (
          <div className="f"><label>Toko</label>
            <select value={store} onChange={(event) => setStore(event.target.value)}><option value="">Semua toko</option>{(options?.stores ?? []).map((item) => <option key={item}>{item}</option>)}</select>
          </div>
        ) : (
          <div className="f"><label>Produk</label>
            <select value={sku} onChange={(event) => setSku(event.target.value)}><option value="">Semua produk</option>{catalog.skus.slice(0, 400).map((item) => <option key={item.sku} value={item.sku}>{item.sku} · {item.name}</option>)}</select>
          </div>
        )}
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
            <option value="">Tanpa batal{includeReturns ? "" : " & retur"}</option>
            {includeReturns ? <option value="RETURNED">RETURNED</option> : null}
            {(options?.statuses ?? ["PROCESSING", "SHIPPED", "COMPLETED"]).filter((item) => !/return|cancel/i.test(item)).map((item) => <option key={item}>{item}</option>)}
          </select>
        </div>
        <div className="f"><label>&nbsp;</label>
          <button className={`tog ${includeReturns ? "on" : ""}`} onClick={() => setIncludeReturns((value) => !value)}><i /><b>Sertakan retur</b></button>
        </div>
        {mode === "toko" ? (
          <div className="f"><label>Channel</label>
            <select value={channel} onChange={(event) => setChannel(event.target.value)}><option value="">Semua channel</option>{(options?.channels ?? []).map((item) => <option key={item}>{item}</option>)}</select>
          </div>
        ) : (
          <>
            <div className="f"><label>Brand</label>
              <select value={brand} onChange={(event) => setBrand(event.target.value)}><option value="">Semua brand</option>{catalog.brands.map((item) => <option key={item.name}>{item.name}</option>)}</select>
            </div>
            <div className="f"><label>Kategori</label>
              <select value={category} onChange={(event) => setCategory(event.target.value)}><option value="">Semua kategori</option>{catalog.categories.map((item) => <option key={item.name}>{item.name}</option>)}</select>
            </div>
          </>
        )}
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
            <Kpi label="Revenue Bersih" value={rpCompact(A.net)} hint="kotor − diskon" current={A.net} prior={C?.net} compare={compare} />
            <Kpi label="Total HPP" value={rpCompact(A.hpp)} hint={A.missingSkus ? `${A.missingSkus} SKU belum ada HPP (dihitung 0)` : "DPP × 1,11 (inkl. PPN)"} current={A.hpp} prior={C?.hpp} compare={compare} invert />
            <Kpi label="Total Biaya Platform" value={rpCompact(A.fee)} hint="dari impor pembayaran · pajak tidak dipotong" current={A.fee} prior={C?.fee} compare={compare} invert />
            <Kpi label="Total Marketing Spending" value={rpCompact(mode === "toko" ? A.marketing : 0)} hint={mode === "toko" ? "dari Master Marketing Spending · apa adanya dari report" : "tidak dipotong dari profit produk"} current={mode === "toko" ? A.marketing : 0} prior={mode === "toko" ? C?.marketing : 0} compare={compare && mode === "toko"} invert />
            <Kpi label="Kontribusi sebelum HPP" value={rpCompact(contribution)} hint="revenue − biaya platform" current={contribution} prior={priorContribution} compare={compare} />
            <Kpi label="Profit" value={rpCompact(headline)} hint={A.net ? `margin ${((headline / A.net) * 100).toFixed(1).replace(".", ",")}% · tanpa marketing` : "revenue − HPP − biaya platform"} current={headline} prior={priorHeadline} compare={compare} tone={headline > 0 ? "ok" : headline < 0 ? "bad" : undefined} />
            <Kpi label="Retur (info)" value={A.returnsOrders == null ? "—" : numId(A.returnsOrders)} hint={A.returnsNet == null ? "menunggu migrasi 0018" : rp(A.returnsNet)} current={A.returnsOrders ?? 0} prior={C?.returnsOrders} compare={compare && A.returnsOrders != null} money={false} />
            <Kpi label="Jumlah Pesanan" value={numId(A.orders)} hint="tanpa batal, tanpa retur kecuali dinyalakan" current={A.orders} prior={C?.orders} compare={compare} money={false} />
            <Kpi label="Qty Terjual" value={`${numId(A.qty)} pcs`} hint="" current={A.qty} prior={C?.qty} compare={compare} money={false} />
            <Kpi label="AOV" value={rpCompact(A.aov)} hint="Revenue Bersih ÷ Jumlah Pesanan" current={A.aov} prior={C?.aov} compare={compare} />
          </div>
          {A.missingSkus ? (
            <div className="warnbox mt"><b>{A.missingSkus} SKU belum punya HPP</b> di periode ini — dihitung <b>Rp0</b>, sehingga Profit terlihat lebih besar dari seharusnya.{A.missingSkuSample?.length ? ` Contoh: ${A.missingSkuSample.join(", ")}.` : ""} <a href="/produk/hpp">Lengkapi di Master Data › HPP</a></div>
          ) : null}
          <CompletenessBanner mpNet={A.mpNet} mpCovered={A.mpCovered} marketingThrough={report?.marketingThrough} periodTo={to} returnsOrders={A.returnsOrders} returnsNet={A.returnsNet} includeReturns={includeReturns} />
          <div className="formula"><b>Profit</b> = Revenue <b>{rp(A.net)}</b> − HPP <b>{rp(A.hpp)}</b> − Biaya platform <b>{rp(A.fee)}</b> = <b className={signedClass(headline)}>{rp(headline)}</b>. Kontribusi sebelum HPP = <b>{rp(contribution)}</b>. Marketing <b>{rp(mode === "toko" ? A.marketing : 0)}</b> tidak masuk profit.</div>
          <div className="card mt">
            <h3>{mode === "toko" ? TOKO_SECTIONS[0] : "Tren Penjualan"} <small>{METRIC_LABEL[metric]} per hari</small></h3>
            <BarChart
              labels={(report?.trend ?? []).map((row) => dayShort(row.bucket))}
              series={[
                ...(compare && previous ? [{ name: "Pembanding", values: align(previous.trend, report?.trend ?? []).map((row) => trendValue(row, metric)), color: "#c9cde0" }] : []),
                { name: METRIC_LABEL[metric], values: (report?.trend ?? []).map((row) => trendValue(row, metric)), color: trendColor },
              ]}
            />
          </div>
          {mode === "toko" ? (
            <>
              {TOKO_SECTIONS.slice(1).map((title) => {
                if (title === "Top 10 toko") return <ScrollRank key={title} title={title} hint={metricHint} moreHref={orderHref({})} loading={loading} empty="Tidak ada toko pada periode ini." rows={dimItems(report?.stores ?? [], "store")} />;
                if (title === "Top 10 channel") return <ScrollRank key={title} title={title} hint={metricHint} moreHref={orderHref({})} loading={loading} empty="Tidak ada channel pada periode ini." rows={dimItems(report?.channels ?? [], "channel")} />;
                if (title === "Top 10 Provinsi/Kota") return (
                  <ScrollRank
                    key={title}
                    title={title}
                    hint={metricHint}
                    moreHref={orderHref({})}
                    loading={loading}
                    empty="Tidak ada wilayah pada periode ini."
                    rows={dimItems(geoRows, geo === "provinces" ? "province" : "city")}
                    toolbar={(
                      <div className="seg sm">
                        <button className={geo === "provinces" ? "on" : ""} onClick={() => setGeo("provinces")}>Provinsi</button>
                        <button className={geo === "cities" ? "on" : ""} onClick={() => setGeo("cities")}>Kota</button>
                      </div>
                    )}
                  />
                );
                if (title === "Top 10 Produk") return <ScrollRank key={title} title={title} hint={metricHint} moreHref={orderHref({})} loading={loading} empty="Tidak ada produk pada periode ini." rows={dimItems(report?.products ?? [], "sku")} />;
                if (title === "Top 10 Brand") return <ScrollRank key={title} title={title} hint={metricHint} moreHref={orderHref({})} loading={loading} empty="Tidak ada brand pada periode ini." rows={dimItems((report?.brands ?? []).filter((row) => row.key), "brand")} />;
                if (title === "Top 10 Pesanan Terbaik") return <ScrollRank key={title} title={title} hint={ordersReady ? `${metricHint} · terbaik di atas` : "Menunggu migrasi 0020"} moreHref={orderHref({ sort: metricSortParam(metric, "best") })} loading={loading} empty={ordersReady ? "Tidak ada pesanan pada periode ini." : "Daftar pesanan belum tersedia."} rows={orderItems(report?.topOrders?.[metric], "best")} />;
                if (title === "Top 10 Pesanan Terburuk") return <ScrollRank key={title} title={title} hint={ordersReady ? `paling rendah menurut ${METRIC_LABEL[metric]} · profit tanpa marketing` : "Menunggu migrasi 0020"} moreHref={orderHref({ sort: metricSortParam(metric, "worst") })} loading={loading} empty={ordersReady ? "Tidak ada pesanan pada periode ini." : "Daftar pesanan belum tersedia."} rows={orderItems(report?.worstOrders?.[metric], "worst")} />;
                if (title === "Top 10 Marketing Spending") return <ScrollRank key={title} title={title} hint="pengeluaran iklan terbesar pada periode ini" moreHref={marketingHref({ from: linked?.from ?? from, to: linked?.to ?? to, store: (linked?.store ?? store) || undefined })} moreLabel="Buka marketing" loading={loading} empty="Tidak ada marketing pada periode ini." rows={marketingRows} />;
                if (title === "Pesanan Belum Terbayarkan") return (
                  <ScrollRank
                    key={title}
                    title={title}
                    hint={report?.unpaidOrders == null ? "Menunggu migrasi 0020" : "Top 20 · belum ada settlement atau pembayaran, bukan batal, revenue bukan nol"}
                    moreHref={orderHref({ payment: "unpaid", unpaid: true })}
                    loading={loading}
                    empty={report?.unpaidOrders == null ? "Daftar pesanan belum tersedia." : "Tidak ada pesanan belum terbayar pada periode ini."}
                    rows={unpaidRows}
                  />
                );
                return null;
              })}
            </>
          ) : (
            <>
              <ProductLossList title="Produk rugi" hint="profit = revenue − HPP − biaya platform, paling negatif di atas · klik membuka pesanan SKU itu" rows={losingProducts} loading={loading} href={(row) => orderHref({ skus: row.sku || row.key, sort: "profit" })} empty="Tidak ada produk dengan profit di bawah nol." />
              <ProductLossList title="Margin tipis (<10%)" hint="masih untung, margin di bawah 10%" rows={thinProducts} loading={loading} href={(row) => orderHref({ skus: row.sku || row.key, sort: "profit" })} empty="Tidak ada produk dengan margin di bawah 10%." />
              <TopProfit rows={report?.topProfit ?? []} loading={loading} />
              <div className="note mt">10 SKU teratas {(topShare(10) * 100).toFixed(1).replace(".", ",")}% revenue. 20 SKU teratas {(topShare(20) * 100).toFixed(1).replace(".", ",")}% revenue. {losingProducts.length} SKU rugi, total {rp(losingProducts.reduce((sum, row) => sum + row.profit, 0))}.</div>
              <WaterfallTable title="Penjualan per Produk" rows={productRows} compareRows={compare ? previousProducts : undefined} loading={loading} withMarketing={false} showUnits showReturns />
              <WaterfallTable title="Penjualan per Kategori" rows={(report?.categories ?? []).map((row) => toProfit(row))} compareRows={compare ? (previous?.categories ?? []).map((row) => toProfit(row)) : undefined} loading={loading} withMarketing={false} />
              <WaterfallTable title="Penjualan per Brand" rows={(report?.brands ?? []).map((row) => toProfit(row))} compareRows={compare ? (previous?.brands ?? []).map((row) => toProfit(row)) : undefined} loading={loading} withMarketing={false} />
              <div className="tablecard mt">
                <div className="th3"><b>Penjualan per Provinsi / Kota</b>
                  <div className="seg sm" style={{ marginLeft: "auto" }}>
                    <button className={geo === "provinces" ? "on" : ""} onClick={() => setGeo("provinces")}>Provinsi</button>
                    <button className={geo === "cities" ? "on" : ""} onClick={() => setGeo("cities")}>Kota</button>
                  </div>
                </div>
                <PerBody rows={geoRows} compareRows={geo === "provinces" ? previous?.provinces : previous?.cities} metric={metric} compare={compare} defaultSize={10} tableKey={geo} col={geo === "provinces" ? "Provinsi" : "Kota"} />
              </div>
              <div className="grid g2 mt">
                <Best title="Best Seller Toko" rows={report?.stores ?? []} metric={metric} />
                <Best title="Best Seller Channel" rows={channelProfitRows.map((row) => ({ key: row.key, gross: row.gross ?? 0, net: row.net, qty: row.qty, orders: row.orders, hpp: row.hpp, fee: row.fee, marketing: row.marketing, profit: row.profit ?? 0 }))} metric={metric} />
              </div>
            </>
          )}
          <div className="note mt">
            <b>Catatan perhitungan</b>
            <ul>
              <li><b>Profit</b> = Revenue − HPP − Biaya platform. Marketing tidak dipotong, di toko maupun di produk. <b>Kontribusi sebelum HPP</b> = Revenue − Biaya platform. HPP yang belum ada dihitung 0 dan ditandai HPP belum lengkap.</li>
              <li><b>Penjualan Kotor</b> = jumlah sub total. <b>Revenue</b> = jumlah line revenue setelah diskon baris. Angka hijau berarti profit positif, angka merah berarti profit negatif.</li>
              <li><b>Biaya platform</b> dari impor pembayaran. PPh dicatat tetapi tidak mengurangi profit. Biaya iklan GMV Max dan Voucher GMV Max dicatat tetapi tidak dipotong di sini.</li>
              <li><b>Marketing</b> tampil sendiri. TikTok Ads dibagi ke TikTok dan Tokopedia menurut revenue toko itu. Shopee Ads, CPAS, dan Meta Ads masuk ke Shopee. Filter channel hanya memotong iklan channel itu.</li>
              <li>Pesanan <b>batal</b> tidak dihitung. <b>Retur</b> tetap ada di data dan ditampilkan sebagai angka info. Angka utama mengikutkannya hanya bila Sertakan retur nyala. Pesanan Dihapus tidak dihitung. Pesanan -R (harga 0) ikut sebagai biaya promosi bila revenue-nya nol.</li>
              <li>Profit bertanda <b>Sementara</b> bila biaya platform belum menutup 100% revenue marketplace.</li>
            </ul>
          </div>
        </>
      ) : <div className="card" style={{ position: "relative" }}>{loading ? <div className="table-loading" role="status"><Spinner /> Memuat…</div> : "Memuat…"}</div>}
    </div>
  );
}

function TopProfit({ rows, loading }: { rows: NonNullable<DashboardReport["topProfit"]>; loading: boolean }) {
  const top = rows.slice(0, 10);
  return (
    <div className="tablecard mt">
      <div className="th3"><b>Top 10 produk menurut profit</b> <small className="mut">revenue bersih − HPP − biaya SKU</small></div>
      <TableShell loading={loading}>
        <div className="tscroll">
          <table className="small cards">
            <thead><tr><th>SKU</th><th className="n">Qty</th><th className="n">Revenue bersih</th><th className="n">Profit</th></tr></thead>
            <tbody>
              {top.map((row) => (
                <tr key={row.sku}>
                  <td data-label="SKU">{row.sku}<div className="mut">{row.name}</div>{row.miss ? <div className="pill p-warn">HPP belum lengkap</div> : null}</td>
                  <td data-label="Qty" className="n">{numId(row.qty)}</td>
                  <td data-label="Revenue" className="n">{rp(row.net)}</td>
                  <td data-label="Profit" className={`n ${signedClass(row.profit ?? 0)}`}>{rp(row.profit ?? 0)}</td>
                </tr>
              ))}
              {!top.length ? <tr><td colSpan={4} className="mut">Tidak ada data</td></tr> : null}
            </tbody>
          </table>
        </div>
      </TableShell>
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

function PerBody({ rows, compareRows, metric, compare, col, tableKey, defaultSize = 25, showMarketing = false }: { rows: { key: string; gross?: number; net?: number; qty: number; orders: number; profit?: number; marketing?: number; miss?: boolean }[]; compareRows?: { key: string; gross?: number; net?: number; qty: number; orders: number; profit?: number; marketing?: number; miss?: boolean }[]; metric: Metric; compare: boolean; col: string; tableKey: string; defaultSize?: number; showMarketing?: boolean }) {
  const sorted = [...rows].sort((a, b) => metricValue(b, metric) - metricValue(a, metric));
  const page = useClientPage(sorted, `dash-${tableKey}-${metric}`, defaultSize);
  const shown = page.shown;
  const total = sorted.reduce((sum, row) => sum + Math.max(0, metricValue(row, metric)), 0) || 1;
  const prior = new Map((compareRows ?? []).map((row) => [row.key, row]));
  return (
    <>
    <div className="tscroll"><table>
      <thead><tr><th>{col}</th><th className="n">Pesanan</th><th className="n">Qty</th><th className={metric === "gross" ? "n hl" : "n"}>Penjualan Kotor</th><th className={metric === "net" ? "n hl" : "n"}>Revenue Bersih</th>{showMarketing ? <th className="n">Marketing</th> : null}<th className={metric === "profit" ? "n hl" : "n"}>Profit</th><th className="n">Porsi</th>{compare ? <th className="n">vs periode</th> : null}</tr></thead>
      <tbody>
        {shown.map((row) => {
          const share = Math.max(0, metricValue(row, metric)) / total * 100;
          const before = prior.get(row.key);
          const delta = pct(metricValue(row, metric), metricValue(before, metric));
          return (
            <tr key={row.key || "kosong"}>
              <td>{row.key || "—"}{row.miss ? <div className="pill p-warn">HPP belum lengkap</div> : null}</td>
              <td className="n">{numId(row.orders)}</td>
              <td className="n">{numId(row.qty)}</td>
              <td className="n">{rp(row.gross)}</td>
              <td className="n">{rp(row.net)}</td>
              {showMarketing ? <td className="n">{rp(row.marketing ?? 0)}</td> : null}
              <td className={`n ${signedClass(row.profit ?? 0)}`}>{rp(row.profit ?? 0)}</td>
              <td className="n">{share.toFixed(1).replace(".", ",")}%</td>
              {compare ? <td className="n">{delta == null ? "—" : `${delta >= 0 ? "▲" : "▼"} ${Math.abs(delta).toFixed(1).replace(".", ",")}%`}</td> : null}
            </tr>
          );
        })}
        {!shown.length ? <tr><td colSpan={8 + (showMarketing ? 1 : 0)} className="mut">Tidak ada data</td></tr> : null}
      </tbody>
    </table></div>
    <Pager page={page.page} pageSize={page.pageSize} total={page.total} shown={shown.length} onPage={page.setPage} onPageSize={page.setPageSize} />
    </>
  );
}

function Best({ title, rows, metric }: { title: string; rows: GroupRow[]; metric: Metric }) {
  const sorted = [...rows].sort((a, b) => metricValue(b, metric) - metricValue(a, metric));
  const page = useClientPage(sorted, `best-${title}`, 10);
  const max = Math.max(1, ...page.shown.map((row) => Math.abs(metricValue(row, metric))));
  return (
    <div className="card">
      <h3>{title} <small>urut {METRIC_LABEL[metric]}</small></h3>
      <table className="rank">{page.shown.map((row, index) => {
        const value = metricValue(row, metric);
        return (
          <tr key={row.key}><td className="no">{page.page * page.pageSize + index + 1}</td><td><div className="small">{row.key}</div><div className="bar-in"><i className={metric === "profit" ? (value < 0 ? "bad" : "ok") : undefined} style={{ width: `${Math.max(1, Math.abs(value) / max * 100)}%` }} /></div></td><td className="n small"><b className={metric === "profit" ? signedClass(value) : undefined}>{rpCompact(value)}</b>{metric === "profit" ? null : <div className={signedClass(row.profit)}>{rpCompact(row.profit ?? 0)}</div>}<div className="mut">{numId(row.qty)} pcs</div></td></tr>
        );
      })}</table>
      {!page.total ? <div className="mut small">Tidak ada data</div> : null}
      <Pager page={page.page} pageSize={page.pageSize} total={page.total} shown={page.shown.length} onPage={page.setPage} onPageSize={page.setPageSize} />
    </div>
  );
}
