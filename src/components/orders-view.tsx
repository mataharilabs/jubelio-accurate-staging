"use client";

import { useEffect, useRef, useState } from "react";
import { downloadExport } from "@/components/download";
import { LossAnalysisPanel } from "@/components/loss-analysis-panel";
import { ActionButton, reported, reportedOk, Spinner, TableShell } from "@/components/ui/feedback";
import { Pager, usePageSize } from "@/components/ui/pager";
import { api, track } from "@/lib/api-client";
import { canMaintainMaster } from "@/lib/auth/permissions";
import type { FilterOptions, OrderDetail, OrderPage, OrderPageRow } from "@/lib/db/types";
import {
  applyDefaultOrderDates,
  emptyPesananFilters,
  formatPct,
  defaultOrderColumns,
  ORDER_COLUMNS,
  ORDER_COLUMNS_KEY,
  parsePesananSearch,
  parseSort,
  paymentStatusLabel,
  pesananSearchParams,
  readOrderColumns,
  signedClass,
  syncLabel,
  toggleSort,
  type OrderColumnId,
  type PesananFilters,
} from "@/lib/domain/order-list";
import { currentMonthRange, lastNDays, previousMonthRange, yesterdayWib } from "@/lib/domain/phase3";
import { classifyLossCause, lossPercents, type LossCause } from "@/lib/domain/loss-cause";
import { usesBuyerCode } from "@/lib/cleanup/customer-code";
import { numId, rp } from "@/lib/format";
import { OFFICIAL_CITIES, OFFICIAL_PROVINCES } from "@/lib/region/names";

const ORDER_STATUSES = ["PROCESSING", "SHIPPED", "COMPLETED", "RETURNED", "CANCELED"];

type ManualLine = { sku: string; qty: string; unitPrice: string; unitDiskon: string };
type ManualDraft = {
  noPesanan: string;
  tanggal: string;
  channel: string;
  storeName: string;
  customerName: string;
  status: string;
  province: string;
  city: string;
  kurir: string;
  lines: ManualLine[];
};

function blankOrder(): ManualDraft {
  return {
    noPesanan: "",
    tanggal: "",
    channel: "",
    storeName: "",
    customerName: "",
    status: "COMPLETED",
    province: "",
    city: "",
    kurir: "",
    lines: [{ sku: "", qty: "1", unitPrice: "0", unitDiskon: "0" }],
  };
}

function withCurrent(value: string, options: string[]): string[] {
  if (!value || options.includes(value)) return options;
  return [value, ...options];
}

const CAUSE_CLASS: Record<LossCause, string> = {
  "Diskon besar": "p-bad",
  "Biaya platform tinggi": "p-bad",
  "HPP belum lengkap": "p-warn",
  "Harga jual di bawah HPP": "p-bad",
};

function lossCauseView(row: OrderPageRow): { cause: LossCause | null; discountPct: number | null; feePct: number | null } {
  if (row.classGross == null || row.classNet == null || row.classHpp == null || row.classFee == null) {
    return { cause: null, discountPct: null, feePct: null };
  }
  const input = {
    gross: row.classGross,
    revenue: row.classNet,
    hpp: row.classHpp,
    fee: row.classFee,
    hppMissing: row.classHppMissing === true,
  };
  return { cause: classifyLossCause(input), ...lossPercents(input) };
}

function LossCauseCells({ row }: { row: OrderPageRow }) {
  const view = lossCauseView(row);
  if (!view.cause) return <><td data-label="Penyebab">Menunggu migrasi 0030</td><td data-label="Diskon %" className="n">—</td><td data-label="% Biaya" className="n">—</td></>;
  return (
    <>
      <td data-label="Penyebab"><span className={`pill ${CAUSE_CLASS[view.cause]}`}>{view.cause}</span></td>
      <td data-label="Diskon %" className="n">{formatPct(view.discountPct)}</td>
      <td data-label="% Biaya" className="n">{formatPct(view.feePct)}</td>
    </>
  );
}

function cell(row: OrderPageRow, id: OrderColumnId) {
  switch (id) {
    case "noPesanan":
      return <>{row.noPesanan}{row.source === "manual" ? <div className="pill p-gray">Manual</div> : null}{row.lossSibling ? <div className="pill p-pur">-R</div> : null}<div className="mut">{row.customerName}</div></>;
    case "day":
      return row.day || "—";
    case "channel":
      return row.channel || "—";
    case "store":
      return row.storeName || "—";
    case "sku":
      return <>{row.sku}<div className="mut">{row.productName}</div>{row.hppMissing ? <div className="pill p-warn">HPP belum lengkap</div> : null}</>;
    case "qty":
      return numId(row.qty);
    case "paymentStatus":
      return paymentStatusLabel(row.paymentStatus);
    case "paidAt":
      return <>{row.paidAt || "—"}{row.paidAtSource === "settlement" ? <div className="mut">impor settlement</div> : null}</>;
    case "sync":
      return syncLabel(row);
    case "syncedAt":
      return row.syncedAt ? row.syncedAt.slice(0, 16).replace("T", " ") : "—";
    case "dataStatus":
      return row.dataStatus === "deleted" ? <span className="pill p-bad">Dihapus</span> : <span className="pill p-ok">Aktif</span>;
    case "status":
      return <>{row.status || "—"}{row.returnCase ? <div className="small mut">Case {row.returnCase}</div> : null}</>;
    case "revenue":
      return rp(row.revenue);
    case "hpp":
      return rp(row.hppAmount);
    case "feeProduk":
      return rp(row.feeProduk);
    case "orderFee":
      return rp(row.orderFee);
    case "profitProduk":
      return <span className={signedClass(row.profitProduk)}>{rp(row.profitProduk)}</span>;
    case "profit":
      return <span className={signedClass(row.profit)}>{rp(row.profit)}</span>;
    case "pctHpp":
      return formatPct(row.pctHpp);
    case "pctFeeProduk":
      return formatPct(row.pctFeeProduk);
    case "pctFee":
      return formatPct(row.pctFee);
    case "pctProfit":
      return <span className={signedClass(row.pctProfit)}>{formatPct(row.pctProfit)}</span>;
    case "province":
      return row.province || "—";
    case "city":
      return row.city || "—";
    default:
      return "—";
  }
}

export function OrdersView() {
  const [filters, setFilters] = useState<PesananFilters>(emptyPesananFilters());
  const filtersRef = useRef(filters);
  filtersRef.current = filters;
  const [pageSize, setPageSize, pageReady] = usePageSize("orders", 25);
  const [columns, setColumns] = useState<OrderColumnId[]>(defaultOrderColumns());
  const columnsRef = useRef(columns);
  columnsRef.current = columns;
  const columnsInUrl = useRef(false);
  const [options, setOptions] = useState<FilterOptions | null>(null);
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<OrderPage | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [exportOpen, setExportOpen] = useState(false);
  const [rules, setRules] = useState(false);
  const [duplicate, setDuplicate] = useState<"overwrite" | "skip">("overwrite");
  const [canEdit, setCanEdit] = useState(false);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState<ManualDraft>(blankOrder());
  const [skus, setSkus] = useState<{ sku: string; name: string }[]>([]);
  const [viewNo, setViewNo] = useState<string | null>(null);
  const [detail, setDetail] = useState<(OrderDetail & { versionTotal?: number; versionPage?: number; versionPageSize?: number }) | null>(null);
  const [versionPage, setVersionPage] = useState(0);
  const [versionPageSize, setVersionPageSize] = usePageSize("order-versions", 25);
  const [detailLoading, setDetailLoading] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);
  const loadSeq = useRef(0);
  const detailSeq = useRef(0);

  function listParams(next: PesananFilters) {
    const params = pesananSearchParams(next);
    if (columnsInUrl.current) params.set("columns", columnsRef.current.join(","));
    return params;
  }

  async function load(next: PesananFilters) {
    const requestId = ++loadSeq.current;
    setLoading(true);
    const params = listParams(next);
    window.history.replaceState(null, "", `/pesanan?${params.toString()}`);
    try {
      const result = await api<OrderPage>(`/api/orders?${params.toString()}`);
      if (requestId === loadSeq.current) setData(result);
    } finally {
      if (requestId === loadSeq.current) setLoading(false);
    }
  }

  function apply(patch: Partial<PesananFilters>, keepPage = false) {
    const next = { ...filtersRef.current, ...patch };
    if (!keepPage) next.page = patch.page ?? 0;
    filtersRef.current = next;
    setFilters(next);
    return load(next);
  }

  useEffect(() => {
    api<{ options?: FilterOptions }>("/api/orders/options")
      .then((result) => setOptions(result.options ?? null)).catch(() => undefined);
    api<{ role?: string; permissions?: string[] }>("/api/auth/me").then((me) => {
      setCanEdit(canMaintainMaster(me.role ?? "", me.permissions ?? [], "orders.edit"));
    }).catch(() => setCanEdit(false));
  }, []);

  useEffect(() => {
    if (!pageReady || started.current) return;
    started.current = true;
    const params = new URLSearchParams(window.location.search);
    const parsed = applyDefaultOrderDates(parsePesananSearch(params, pageSize));
    if (!params.has("limit") && !params.has("pageSize")) parsed.limit = pageSize;
    else setPageSize(parsed.limit);
    filtersRef.current = parsed;
    setFilters(parsed);
    columnsInUrl.current = params.has("columns");
    const chosen = readOrderColumns(params.get("columns"), window.localStorage.getItem(ORDER_COLUMNS_KEY));
    columnsRef.current = chosen;
    setColumns(chosen);
    load(parsed).catch((err: Error) => setError(reported(err, "Gagal memuat pesanan.")));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageReady]);

  function rememberQuery(value: string) {
    const next = { ...filtersRef.current, q: value };
    filtersRef.current = next;
    setFilters(next);
  }

  function applyPreset(preset: PesananFilters["preset"]) {
    if (!preset || preset === "all") {
      apply({ preset: "all", from: "", to: "" }).catch((err: Error) => setError(reported(err)));
      return;
    }
    if (preset === "custom") {
      apply({ preset }).catch((err: Error) => setError(reported(err)));
      return;
    }
    const today = currentMonthRange().to;
    const range = preset === "month" ? currentMonthRange(today)
      : preset === "prev" ? previousMonthRange(today)
        : preset === "oct2026" ? { from: "2026-10-01", to: "2026-10-31" }
          : preset === "d7" ? lastNDays(7, today)
            : lastNDays(30, today);
    apply({ preset, from: range.from, to: range.to }).catch((err: Error) => setError(reported(err)));
  }

  function closeView() {
    detailSeq.current += 1;
    setViewNo(null);
    setDetail(null);
    setDetailLoading(false);
  }

  function openView(noPesanan: string, nextVersionPage = versionPage) {
    const requestId = ++detailSeq.current;
    setViewNo(noPesanan);
    setVersionPage(nextVersionPage);
    setDetail(null);
    setDetailLoading(true);
    api<OrderDetail & { versionTotal?: number }>(`/api/orders/detail?no=${encodeURIComponent(noPesanan)}&versionPage=${nextVersionPage}&versionPageSize=${versionPageSize}`)
      .then((result) => { if (requestId === detailSeq.current) setDetail(result); })
      .catch((err: Error) => { if (requestId === detailSeq.current) setError(reported(err, "Gagal membuka pesanan.")); })
      .finally(() => { if (requestId === detailSeq.current) setDetailLoading(false); });
  }

  async function setOrderStatus(row: OrderPageRow, next: "active" | "deleted") {
    await api("/api/orders/status", { method: "POST", body: JSON.stringify({ noPesanan: row.noPesanan, dataStatus: next }) });
    await load(filtersRef.current);
  }

  async function bulkDelete() {
    const nos = [...picked];
    const blocked: string[] = [];
    let removed = 0;
    for (const noPesanan of nos) {
      const sample = data?.rows.find((row) => row.noPesanan === noPesanan);
      if (sample?.synced) {
        blocked.push(noPesanan);
        continue;
      }
      try {
        await api("/api/orders/status", { method: "POST", body: JSON.stringify({ noPesanan, dataStatus: "deleted" }) });
        removed += 1;
      } catch (err) {
        blocked.push(noPesanan);
        setError(err instanceof Error ? err.message : "Gagal menghapus.");
      }
    }
    setPicked(new Set());
    if (blocked.length) setError(reported(new Error(`${blocked.length} pesanan tidak dihapus karena sudah sync ke Accurate.`)));
    if (removed) setMessage(reportedOk(`${removed} pesanan ditandai Dihapus.`));
    await load(filtersRef.current);
  }

  function exportOrders(format: "xlsx" | "pdf") {
    setExportOpen(false);
    const current = filtersRef.current;
    return downloadExport(`pesanan.${format}`, {
      target: "orders",
      format,
      from: current.from || null,
      to: current.to || null,
      statuses: current.statuses ? current.statuses.split(",").map((item) => item.trim()).filter(Boolean) : [],
      q: current.q,
      dataStatus: current.dataStatus,
      channels: current.channels ? current.channels.split(",").map((item) => item.trim()).filter(Boolean) : [],
      stores: current.stores ? current.stores.split(",").map((item) => item.trim()).filter(Boolean) : [],
      provinces: current.provinces ? current.provinces.split(",").map((item) => item.trim()).filter(Boolean) : [],
      cities: current.cities ? current.cities.split(",").map((item) => item.trim()).filter(Boolean) : [],
      brands: current.brands ? current.brands.split(",").map((item) => item.trim()).filter(Boolean) : [],
      sync: current.sync,
      payment: current.payment,
      special: current.special,
      sort: current.sort,
      excludeReturns: current.excludeReturns,
      excludeCancelled: current.excludeCancelled,
      excludePpn: current.excludePpn,
      skus: current.skus ? current.skus.split(",").map((item) => item.trim()).filter(Boolean) : [],
      nos: picked.size ? [...picked] : undefined,
    }).then(() => { reportedOk("Ekspor selesai."); }).catch((err: Error) => setError(reported(err, "Ekspor gagal.")));
  }

  function openAdd() {
    setDraft(blankOrder());
    setAdding(true);
    setError(null);
    api<{ rows: { sku: string; name: string }[] }>("/api/products/search?limit=20")
      .then((result) => setSkus(result.rows ?? []))
      .catch(() => undefined);
  }

  async function saveAdd() {
    await api("/api/orders/manual", {
      method: "POST",
      body: JSON.stringify({
        ...draft,
        lines: draft.lines.map((line) => ({
          sku: line.sku,
          qty: Number(line.qty),
          unitPrice: Number(line.unitPrice),
          unitDiskon: Number(line.unitDiskon || 0),
        })),
      }),
    });
    setAdding(false);
    setMessage(reportedOk(`Pesanan ${draft.noPesanan.trim()} disimpan sebagai manual dan masuk antrean Sinkron.`));
    await load(filtersRef.current);
  }

  async function pullYesterday() {
    const day = yesterdayWib();
    setMessage(`Menarik pesanan ${day} (H-1)…`);
    const result = await api<{ job: { status: string; stats?: { orders?: number; newVersions?: number } } }>("/api/jubelio/pull", { method: "POST", body: JSON.stringify({ from: day, to: day }) });
    setMessage(reportedOk(`Sync H-1 ${result.job.status}. ${result.job.stats?.orders ?? 0} pesanan dicek, ${result.job.stats?.newVersions ?? 0} versi baru.`));
    await load(filtersRef.current);
  }

  async function upload(file: File) {
    const formData = new FormData();
    formData.set("file", file);
    formData.set("mode", "raw");
    formData.set("duplicate", duplicate);
    if (filtersRef.current.from) formData.set("from", filtersRef.current.from);
    if (filtersRef.current.to) formData.set("to", filtersRef.current.to);
    const response = await track(fetch("/api/import", { method: "POST", body: formData }));
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || "Impor gagal.");
    setMessage(reportedOk(`Impor selesai. ${duplicate === "skip" ? "Duplikat dilewati." : "Duplikat ditimpa bila berubah."} Versi baru: ${body.newVersions}.`));
    await load(filtersRef.current);
  }

  function toggleColumn(id: OrderColumnId) {
    setColumns((current) => {
      const pickedIds = current.includes(id) ? current.filter((item) => item !== id) : [...current, id];
      const ordered = ORDER_COLUMNS.map((column) => column.id).filter((item) => pickedIds.includes(item));
      if (!ordered.length) return current;
      columnsRef.current = ordered;
      window.localStorage.setItem(ORDER_COLUMNS_KEY, JSON.stringify(ordered));
      if (columnsInUrl.current) {
        const params = listParams(filtersRef.current);
        window.history.replaceState(null, "", `/pesanan?${params.toString()}`);
      }
      return ordered;
    });
  }

  const province = filters.provinces.includes(",") ? "" : filters.provinces;
  const placeCities = (options?.places ?? []).filter((place) => !province || place.province === province).map((place) => place.city).filter(Boolean);
  const cityChoices = placeCities.length ? [...new Set(placeCities)].sort((a, b) => a.localeCompare(b, "id")) : (options?.cities ?? []);
  const visible = new Set(columns);
  const shown = ORDER_COLUMNS.filter((column) => visible.has(column.id));
  const presetValue = filters.preset || (filters.from || filters.to ? "custom" : "");
  const parsedSort = parseSort(filters.sort);

  return (
    <div>
      <div className="pagehead">
        <div className="desc">Satu baris per SKU. Lihat menampilkan detail pesanan dan biaya. Ubah status data hanya menandai Aktif atau Dihapus. Pesanan yang sudah sync ke Accurate tidak bisa dihapus, dan perubahan tidak dikirim otomatis.</div>
        <div className="actions">
          {canEdit ? <button className="btn pri" onClick={openAdd}>Tambah</button> : null}
          <ActionButton className="btn" onClick={() => pullYesterday().catch((err: Error) => setError(reported(err)))}>Sync H-1</ActionButton>
          <label className="btn">Impor<input hidden type="file" accept=".xlsx,.xls,.csv" onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file) upload(file).catch((err: Error) => setError(reported(err))); }} /></label>
          <select value={duplicate} onChange={(event) => setDuplicate(event.target.value as "overwrite" | "skip")} aria-label="Jika nomor pesanan sudah ada">
            <option value="overwrite">Timpa duplikat</option>
            <option value="skip">Lewati duplikat</option>
          </select>
          {canEdit ? <ActionButton className="btn danger" disabled={!picked.size} onClick={() => bulkDelete().catch((err: Error) => setError(reported(err)))}>Hapus massal {picked.size ? `(${picked.size})` : ""}</ActionButton> : null}
          <button className="btn" onClick={() => setExportOpen(true)}>Export {picked.size ? `(${picked.size})` : ""}</button>
          <button className="btn" onClick={() => setRules(true)}>Aturan Jubelio</button>
        </div>
      </div>
      {error ? <div className="warnbox">{error}</div> : null}
      {message ? <div className="note" style={{ marginBottom: 12 }}>{message}</div> : null}
      <div className="filterbar">
        <div className="f grow"><label>Cari</label><input value={filters.q} placeholder="No pesanan, SKU, pelanggan, toko…" onChange={(event) => rememberQuery(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") apply({ q: filtersRef.current.q }).catch((err: Error) => setError(reported(err))); }} /></div>
        <div className="f"><label>&nbsp;</label><ActionButton className="btn" onClick={() => apply({ q: filtersRef.current.q }).catch((err: Error) => setError(reported(err, "Gagal memuat pesanan.")))}>Cari</ActionButton></div>
        <div className="f"><label>Periode</label>
          <select aria-label="Periode" value={presetValue} onChange={(event) => applyPreset(event.target.value as PesananFilters["preset"])}>
            <option value="all">Semua periode</option>
            <option value="month">Bulan berjalan</option>
            <option value="prev">Bulan lalu</option>
            <option value="oct2026">Oktober 2026</option>
            <option value="d7">7 hari</option>
            <option value="d30">30 hari</option>
            <option value="custom">Pilih tanggal…</option>
          </select>
        </div>
        <div className="f"><label>Dari</label><input type="date" value={filters.from} onChange={(event) => apply({ from: event.target.value, preset: "custom" }).catch((err: Error) => setError(reported(err)))} /></div>
        <div className="f"><label>Sampai</label><input type="date" value={filters.to} onChange={(event) => apply({ to: event.target.value, preset: "custom" }).catch((err: Error) => setError(reported(err)))} /></div>
        <div className="f"><label>Status pesanan</label>
          <select aria-label="Status pesanan" value={filters.statuses} onChange={(event) => apply({ statuses: event.target.value }).catch((err: Error) => setError(reported(err)))}>
            <option value="">Semua</option>
            {withCurrent(filters.statuses, options?.statuses ?? []).map((item) => <option key={item} value={item}>{item}</option>)}
          </select>
        </div>
        <div className="f"><label>Status pembayaran</label>
          <select aria-label="Status pembayaran" value={filters.payment} onChange={(event) => apply({ payment: event.target.value as PesananFilters["payment"] }).catch((err: Error) => setError(reported(err)))}>
            <option value="">Semua</option>
            <option value="unpaid">Belum bayar</option>
            <option value="paid">Lunas</option>
            <option value="paid_selisih">Lunas (ada selisih)</option>
          </select>
        </div>
        <div className="f"><label>Status sync</label>
          <select aria-label="Status sync" value={filters.sync} onChange={(event) => apply({ sync: event.target.value as PesananFilters["sync"] }).catch((err: Error) => setError(reported(err)))}>
            <option value="">Semua</option>
            <option value="need">Perlu sync</option>
            <option value="done">Sudah sync</option>
          </select>
        </div>
        <div className="f"><label>Status data</label>
          <select aria-label="Status data" value={filters.dataStatus} onChange={(event) => apply({ dataStatus: event.target.value as PesananFilters["dataStatus"] }).catch((err: Error) => setError(reported(err)))}>
            <option value="active">Aktif</option>
            <option value="deleted">Dihapus</option>
            <option value="all">Semua</option>
          </select>
        </div>
        <div className="f"><label>Channel</label>
          <select aria-label="Channel" value={filters.channels} onChange={(event) => apply({ channels: event.target.value }).catch((err: Error) => setError(reported(err)))}>
            <option value="">Semua</option>
            {withCurrent(filters.channels, options?.channels ?? []).map((item) => <option key={item} value={item}>{item}</option>)}
          </select>
        </div>
        <div className="f"><label>Toko</label>
          <select aria-label="Toko" value={filters.stores} onChange={(event) => apply({ stores: event.target.value }).catch((err: Error) => setError(reported(err)))}>
            <option value="">Semua</option>
            {withCurrent(filters.stores, options?.stores ?? []).map((item) => <option key={item} value={item}>{item}</option>)}
          </select>
        </div>
        <div className="f"><label>Provinsi</label>
          <select aria-label="Provinsi" value={filters.provinces} onChange={(event) => {
            const nextProvince = event.target.value;
            const allowed = (options?.places ?? []).filter((place) => !nextProvince || place.province === nextProvince).map((place) => place.city);
            const city = !nextProvince || !allowed.length || allowed.includes(filters.cities) ? filters.cities : "";
            apply({ provinces: nextProvince, cities: city }).catch((err: Error) => setError(reported(err)));
          }}>
            <option value="">Semua</option>
            {withCurrent(filters.provinces, options?.provinces ?? []).map((item) => <option key={item} value={item}>{item}</option>)}
          </select>
        </div>
        <div className="f"><label>Kota</label>
          <select aria-label="Kota" value={filters.cities} onChange={(event) => apply({ cities: event.target.value }).catch((err: Error) => setError(reported(err)))}>
            <option value="">Semua</option>
            {withCurrent(filters.cities, cityChoices).map((item) => <option key={item} value={item}>{item}</option>)}
          </select>
        </div>
        <div className="f"><label>Merek</label>
          <select aria-label="Merek" value={filters.brands} onChange={(event) => apply({ brands: event.target.value }).catch((err: Error) => setError(reported(err)))}>
            <option value="">Semua</option>
            {withCurrent(filters.brands, options?.brands ?? []).map((item) => <option key={item} value={item}>{item}</option>)}
          </select>
        </div>
        <div className="f"><label>Profit pesanan</label>
          <select aria-label="Filter khusus" value={filters.special} onChange={(event) => apply({ special: event.target.value as PesananFilters["special"] }).catch((err: Error) => setError(reported(err)))}>
            <option value="">Semua</option>
            <option value="profit">Untung (profit positif)</option>
            <option value="loss">Rugi (profit negatif)</option>
            <option value="zero">Impas (profit nol)</option>
            <option value="hppMissing">HPP belum lengkap</option>
          </select>
        </div>
        <div className="f"><label>&nbsp;</label>
          <button type="button" className={`tog ${filters.excludePpn ? "on" : ""}`} aria-pressed={filters.excludePpn} onClick={() => apply({ excludePpn: !filtersRef.current.excludePpn }).catch((err: Error) => setError(reported(err)))}><i /><b>Exclude PPN</b></button>
        </div>
        <div className="f"><label>Kolom</label>
          <details>
            <summary className="btn sm">Pilih kolom</summary>
            <div className="note" style={{ display: "grid", gap: 4, marginTop: 6 }}>
              {ORDER_COLUMNS.map((column) => (
                <label key={column.id}><input type="checkbox" checked={visible.has(column.id)} onChange={() => toggleColumn(column.id)} /> {column.label}</label>
              ))}
            </div>
          </details>
        </div>
      </div>
      {filters.excludeReturns || filters.excludeCancelled || filters.excludePpn || filters.skus || filters.brands ? (
        <div className="note" style={{ marginBottom: 12, display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          {filters.excludeReturns ? <button type="button" className="pill p-warn" onClick={() => apply({ excludeReturns: false }).catch((err: Error) => setError(reported(err)))}>Tanpa retur ×</button> : null}
          {filters.excludeCancelled ? <button type="button" className="pill p-warn" onClick={() => apply({ excludeCancelled: false }).catch((err: Error) => setError(reported(err)))}>Tanpa batal ×</button> : null}
          {filters.excludePpn ? <button type="button" className="pill p-warn" onClick={() => apply({ excludePpn: false }).catch((err: Error) => setError(reported(err)))}>Exclude PPN: revenue ÷ 1,11, HPP tanpa ×1,11 ×</button> : null}
          {filters.skus ? <button type="button" className="pill p-gray" onClick={() => apply({ skus: "" }).catch((err: Error) => setError(reported(err)))}>SKU: {filters.skus} ×</button> : null}
          {filters.brands ? <button type="button" className="pill p-gray" onClick={() => apply({ brands: "" }).catch((err: Error) => setError(reported(err)))}>Merek: {filters.brands} ×</button> : null}
          <span className="mut">Klik untuk melepas filter dari dashboard.</span>
        </div>
      ) : null}
      {filters.special === "loss" && data?.lossAnalysis ? (
        <LossAnalysisPanel
          analysis={data.lossAnalysis}
          filters={filters}
          excludePpn={filters.excludePpn}
          onOpen={(event, href) => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
            event.preventDefault();
            const params = new URLSearchParams(href.split("?")[1] ?? "");
            apply(parsePesananSearch(params, filtersRef.current.limit)).catch((err: Error) => setError(reported(err)));
          }}
        />
      ) : null}
      {filters.special === "loss" && data && data.lossAnalysis == null ? (
        <div className="warnbox" style={{ marginBottom: 12 }}>
          {data.lossOrders != null ? <div><b>{numId(data.lossOrders)} pesanan rugi</b> · total kerugian <b>{rp(Math.abs(data.lossTotal ?? 0))}</b>.</div> : null}
          Menunggu migrasi 0030. Penyebab rugi, rincian toko dan SKU, serta harga jual aman muncul setelah migrasi dijalankan.
        </div>
      ) : null}
      <div className="note" style={{ marginBottom: 12 }}>Profit Produk = revenue baris − HPP − Biaya Platform Produk. Profit Pesanan memakai Total Biaya Platform seluruh pesanan dan diulang di setiap baris. % Biaya Platform Produk = bagian SKU / revenue baris. % Biaya Platform = total biaya pesanan / revenue pesanan. % Profit = Profit Produk / revenue baris. Marketing tidak dipotong. PPh dan iklan GMV Max tidak mengurangi profit. Revenue nol ditampilkan “—”.</div>
      <TableShell loading={loading}>
        <div className="tscroll">
          <table className="small cards">
            <thead>
              <tr>
                <th></th>
                {shown.map((column) => {
                  const active = parsedSort.field === column.id;
                  return (
                    <th key={column.id} className={column.numeric ? "n" : undefined}>
                      <button type="button" className="btn sm" onClick={() => apply({ sort: toggleSort(filtersRef.current.sort, column.id) }).catch((err: Error) => setError(reported(err)))}>
                        {column.label}{active ? (parsedSort.desc ? " ↓" : " ↑") : ""}
                      </button>
                    </th>
                  );
                })}
                {filters.special === "loss" ? (
                  <>
                    <th title="Satu label. HPP belum lengkap menang bila ada unit cost 0 atau kosong. Diskon besar bila diskon > 20% atau diskon adalah kontributor rupiah terbesar. Biaya platform tinggi bila biaya/revenue > 20% atau biaya adalah kontributor terbesar. Selain itu harga jual di bawah HPP.">Penyebab</th>
                    <th className="n" title="(Penjualan kotor − revenue) / penjualan kotor, pada basis profit yang sama dengan filter Rugi.">Diskon %</th>
                    <th className="n" title="Biaya platform / revenue, pada basis profit yang sama dengan filter Rugi.">% Biaya</th>
                  </>
                ) : null}
                <th></th>
              </tr>
            </thead>
            <tbody>
              {data?.rows.length ? data.rows.map((row) => {
                const deleted = row.dataStatus === "deleted";
                const blocked = !deleted && Boolean(row.synced);
                return (
                  <tr key={row.lineId} className={deleted ? "deleted" : ""}>
                    <td><input type="checkbox" aria-label={`Pilih ${row.noPesanan}`} checked={picked.has(row.noPesanan)} onChange={(event) => setPicked((current) => { const next = new Set(current); if (event.target.checked) next.add(row.noPesanan); else next.delete(row.noPesanan); return next; })} /></td>
                    {shown.map((column) => <td key={column.id} data-label={column.label} className={column.numeric ? "n" : undefined}>{cell(row, column.id)}</td>)}
                    {filters.special === "loss" ? <LossCauseCells row={row} /> : null}
                    <td className="nowrap">
                      <button className="btn sm" onClick={() => openView(row.noPesanan)}>Lihat</button>
                      {canEdit ? <ActionButton
                        className="btn sm"
                        disabled={blocked}
                        title={blocked ? "Sudah sync ke Accurate — tidak bisa ditandai Dihapus." : deleted ? "Kembalikan ke Aktif" : "Tandai Dihapus"}
                        onClick={() => setOrderStatus(row, deleted ? "active" : "deleted").then(() => setMessage(reportedOk(deleted ? "Pesanan dipulihkan." : "Pesanan ditandai Dihapus."))).catch((err: Error) => setError(reported(err)))}
                      >Ubah status data</ActionButton> : null}
                    </td>
                  </tr>
                );
              }) : loading ? null : <tr><td colSpan={shown.length + (filters.special === "loss" ? 5 : 2)} className="mut">Tidak ada pesanan pada saringan ini.</td></tr>}
            </tbody>
          </table>
        </div>
        <Pager
          page={data?.page ?? 0}
          pageSize={filters.limit || pageSize}
          total={data?.total ?? 0}
          shown={data?.rows.length ?? 0}
          onPage={(next) => { apply({ page: next }, true).catch((err: Error) => setError(reported(err, "Gagal memuat pesanan."))); }}
          onPageSize={(next) => { setPageSize(next); apply({ limit: next, page: 0 }).catch((err: Error) => setError(reported(err, "Gagal memuat pesanan."))); }}
        />
        {data ? <div className="small mut" style={{ padding: "0 12px 10px" }}>{data.total} baris · {data.orders} pesanan</div> : null}
      </TableShell>
      {viewNo ? (
        <div className="modal-bg on" onClick={(event) => { if (event.target === event.currentTarget) closeView(); }}><div className="modal" style={{ width: 880 }}>
          <h2>Detail pesanan</h2>
          {detailLoading ? <div className="note"><Spinner /> Memuat detail…</div> : null}
          {detail ? (
            <>
              <div className="small mut">{detail.noPesanan} · {detail.channel} / {detail.storeName}</div>
              <div className="grid g2 mt">
                <div>Tanggal: {detail.day || "—"}</div>
                <div>Status pesanan: {detail.status || "—"}</div>
                <div>Pelanggan: {detail.customerName || "—"}</div>
                <div>Kode Customer: {usesBuyerCode(detail.day) ? (detail.customerCode || "—") : "—"}</div>
                <div>Provinsi / kota: {detail.province || "—"} / {detail.city || "—"}</div>
                <div>Pembayaran: {paymentStatusLabel(detail.paymentStatus)}{detail.paidAt ? ` · ${detail.paidAt}` : ""}{detail.paidAtSource === "settlement" ? " (tanggal impor settlement)" : ""}</div>
                <div>Sync: {syncLabel(detail)}{detail.syncedAt ? ` · ${detail.syncedAt.slice(0, 16).replace("T", " ")}` : ""}</div>
                <div>Status data: {detail.dataStatus === "deleted" ? "Dihapus" : "Aktif"}</div>
                <div>ID Accurate: {detail.accurateId || "—"}{detail.accurateNumber ? ` · ${detail.accurateNumber}` : ""}</div>
              </div>
              <div className="note mt">Profit Pesanan {rp(detail.profit)} = revenue {rp(detail.revenue)} − HPP {rp(detail.hpp)} − biaya platform {rp(detail.fee)}. Marketing tidak dipotong.</div>
              <h3 className="mt">Baris SKU</h3>
              <div className="tscroll"><table className="small"><thead><tr><th>SKU</th><th className="n">Qty</th><th className="n">Harga</th><th className="n">Revenue</th><th className="n">HPP</th><th className="n">Biaya Platform Produk</th><th className="n">Profit Produk</th></tr></thead><tbody>
                {detail.lines.map((line) => (
                  <tr key={line.lineId}>
                    <td>{line.sku}<div className="mut">{line.productName}</div>{line.hppMissing ? <div className="pill p-warn">HPP belum lengkap</div> : null}</td>
                    <td className="n">{numId(line.qty)}</td>
                    <td className="n">{rp(line.unitPrice)}</td>
                    <td className="n">{rp(line.revenue)}</td>
                    <td className="n">{rp(line.hpp)}</td>
                    <td className="n">{rp(line.feeShare)}</td>
                    <td className="n"><span className={signedClass(line.profitProduk)}>{rp(line.profitProduk)}</span></td>
                  </tr>
                ))}
              </tbody></table></div>
              <h3 className="mt">Biaya platform</h3>
              {detail.fees.length ? <table className="small"><thead><tr><th>Nama</th><th>Grup</th><th>SKU</th><th className="n">Jumlah</th><th></th></tr></thead><tbody>
                {detail.fees.map((fee) => (
                  <tr key={fee.id}>
                    <td>{fee.feeName || "—"}</td>
                    <td>{fee.feeGroup}</td>
                    <td>{fee.sku || "—"}</td>
                    <td className="n">{rp(fee.amount)}</td>
                    <td>{fee.countsInProfit ? "" : <span className="pill p-gray">tidak mengurangi profit</span>}</td>
                  </tr>
                ))}
              </tbody></table> : <div className="small mut">Tidak ada biaya platform.</div>}
              <h3 className="mt">Pembayaran manual</h3>
              {detail.payments.length ? <table className="small"><thead><tr><th>Tanggal</th><th className="n">Jumlah</th><th>Metode</th><th>Catatan</th></tr></thead><tbody>
                {detail.payments.map((payment) => (
                  <tr key={payment.id}><td>{payment.paidAt}</td><td className="n">{rp(payment.amount)}</td><td>{payment.method || "—"}</td><td>{payment.note || "—"}</td></tr>
                ))}
              </tbody></table> : <div className="small mut">Tidak ada pembayaran manual.</div>}
              {detail.versions.length ? (
                <>
                  <h3 className="mt">Riwayat versi</h3>
                  <table className="small"><thead><tr><th>Versi</th><th>Sumber</th><th>Status</th><th>Waktu</th></tr></thead><tbody>
                    {detail.versions.map((version) => <tr key={version.id}><td>{version.versionNo}</td><td>{version.source}</td><td>{version.status || "—"}</td><td>{version.createdAt.slice(0, 16).replace("T", " ")}</td></tr>)}
                  </tbody></table>
                  <Pager page={detail.versionPage ?? versionPage} pageSize={detail.versionPageSize ?? versionPageSize} total={detail.versionTotal ?? detail.versions.length} shown={detail.versions.length} onPage={(next) => { if (viewNo) openView(viewNo, next); }} onPageSize={(next) => { setVersionPageSize(next); setVersionPage(0); }} />
                </>
              ) : null}
            </>
          ) : null}
          <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 14 }}><button className="btn" onClick={closeView}>Tutup</button></div>
        </div></div>
      ) : null}
      {adding ? (
        <div className="modal-bg on"><div className="modal" style={{ width: 760 }}>
          <h2>Tambah Pesanan</h2>
          <div className="small mut">Isi satu data baru. Sumber dicatat sebagai manual. Revenue dihitung dari harga dikurangi diskon per unit. HPP mengikuti Master HPP pada tanggal pesanan, sama seperti pesanan Jubelio. Pesanan masuk antrean Sinkron.</div>
          <div className="grid g2 mt">
            <div className="f"><label>No Pesanan</label><input value={draft.noPesanan} onChange={(event) => setDraft({ ...draft, noPesanan: event.target.value })} /></div>
            <div className="f"><label>Tanggal pesanan</label><input type="datetime-local" value={draft.tanggal} onChange={(event) => setDraft({ ...draft, tanggal: event.target.value })} /></div>
            <div className="f"><label>Channel</label><input list="channel-opsi" value={draft.channel} onChange={(event) => setDraft({ ...draft, channel: event.target.value })} placeholder="Pilih" /></div>
            <div className="f"><label>Toko</label><input list="toko-opsi" value={draft.storeName} onChange={(event) => setDraft({ ...draft, storeName: event.target.value })} placeholder="Pilih" /></div>
            <div className="f"><label>Nama pelanggan</label><input value={draft.customerName} onChange={(event) => setDraft({ ...draft, customerName: event.target.value })} /></div>
            <div className="f"><label>Status pesanan</label>
              <select value={draft.status} onChange={(event) => setDraft({ ...draft, status: event.target.value })}>
                {ORDER_STATUSES.map((item) => <option key={item}>{item}</option>)}
              </select>
            </div>
            <div className="f"><label>Provinsi</label><input list="provinsi-resmi" value={draft.province} onChange={(event) => setDraft({ ...draft, province: event.target.value })} /></div>
            <div className="f"><label>Kota</label><input list="kota-resmi-pesanan" value={draft.city} onChange={(event) => setDraft({ ...draft, city: event.target.value })} /></div>
            <div className="f"><label>Kurir</label><input value={draft.kurir} onChange={(event) => setDraft({ ...draft, kurir: event.target.value })} /></div>
          </div>
          <div className="f mt"><label>Item pesanan</label></div>
          <table className="small"><thead><tr><th>SKU</th><th>Qty</th><th>Harga satuan</th><th>Diskon / unit</th><th></th></tr></thead><tbody>
            {draft.lines.map((line, index) => (
              <tr key={index}>
                <td><input list="sku-master" value={line.sku} onChange={(event) => { const sku = event.target.value; setDraft({ ...draft, lines: draft.lines.map((item, i) => i === index ? { ...item, sku } : item) }); if (sku.trim().length >= 2) api<{ rows: { sku: string; name: string }[] }>(`/api/products/search?q=${encodeURIComponent(sku)}&limit=20`).then((result) => setSkus(result.rows ?? [])).catch(() => undefined); }} /></td>
                <td><input type="number" value={line.qty} onChange={(event) => setDraft({ ...draft, lines: draft.lines.map((item, i) => i === index ? { ...item, qty: event.target.value } : item) })} /></td>
                <td><input type="number" value={line.unitPrice} onChange={(event) => setDraft({ ...draft, lines: draft.lines.map((item, i) => i === index ? { ...item, unitPrice: event.target.value } : item) })} /></td>
                <td><input type="number" value={line.unitDiskon} onChange={(event) => setDraft({ ...draft, lines: draft.lines.map((item, i) => i === index ? { ...item, unitDiskon: event.target.value } : item) })} /></td>
                <td>{draft.lines.length > 1 ? <button className="btn sm" type="button" onClick={() => setDraft({ ...draft, lines: draft.lines.filter((_, i) => i !== index) })}>×</button> : null}</td>
              </tr>
            ))}
          </tbody></table>
          <button className="btn sm mt" type="button" onClick={() => setDraft({ ...draft, lines: [...draft.lines, { sku: "", qty: "1", unitPrice: "0", unitDiskon: "0" }] })}>+ Tambah baris</button>
          <div className="note mt">Menyimpan pesanan manual memperbarui Tgl Updated, sehingga pesanan muncul di Sinkron ke Accurate. Sync Jubelio tidak menimpa pesanan manual ini; impor Excel memakai Timpa atau Lewati. Tidak ada pengiriman otomatis ke Accurate.</div>
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 14 }}>
            <button className="btn" onClick={() => setAdding(false)}>Batal</button>
            <ActionButton className="btn pri" onClick={() => saveAdd().catch((err: Error) => setError(reported(err)))}>Simpan</ActionButton>
          </div>
          <datalist id="channel-opsi">{(options?.channels ?? []).map((item) => <option key={item} value={item} />)}</datalist>
          <datalist id="toko-opsi">{(options?.stores ?? []).map((item) => <option key={item} value={item} />)}</datalist>
          <datalist id="provinsi-resmi">{OFFICIAL_PROVINCES.map((name) => <option key={name} value={name} />)}</datalist>
          <datalist id="kota-resmi-pesanan">{OFFICIAL_CITIES.filter((city) => !draft.province || city.province === draft.province).map((city) => <option key={`${city.province}-${city.name}`} value={city.name} />)}</datalist>
          <datalist id="sku-master">{skus.map((row) => <option key={row.sku} value={row.sku}>{row.name}</option>)}</datalist>
        </div></div>
      ) : null}
      {exportOpen ? (
        <div className="modal-bg on" onClick={(event) => { if (event.target === event.currentTarget) setExportOpen(false); }}><div className="modal">
          <h2>Export pesanan</h2>
          <div className="small mut">Jika tidak ada yang dicentang, semua hasil saringan yang diunduh. PDF dibatasi 200 baris; selebihnya pakai Excel.</div>
          <div className="small mt">{picked.size ? `${picked.size} pesanan dicentang.` : "Tidak ada centang — semua hasil filter."}</div>
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 14 }}>
            <button className="btn" onClick={() => setExportOpen(false)}>Batal</button>
            <ActionButton className="btn" onClick={() => exportOrders("xlsx")}>Excel</ActionButton>
            <ActionButton className="btn pri" onClick={() => exportOrders("pdf")}>PDF</ActionButton>
          </div>
        </div></div>
      ) : null}
      {rules ? (
        <div className="modal-bg on" onClick={(event) => { if (event.target === event.currentTarget) setRules(false); }}><div className="modal">
          <h2>Aturan sync pesanan dari Jubelio</h2>
          <table><thead><tr><th>#</th><th>Kondisi</th><th>Tgl Updated</th></tr></thead><tbody>
            <tr><td>1</td><td>Belum ada di web → tambah</td><td>diisi</td></tr>
            <tr><td>2</td><td>Hanya status berubah, bukan Retur/Cancel</td><td>tetap</td></tr>
            <tr><td>3</td><td>Status menjadi Returned atau Canceled</td><td>diperbarui</td></tr>
            <tr><td>4</td><td>Data lain berubah</td><td>diperbarui</td></tr>
            <tr><td>5</td><td>Tidak berubah</td><td>tetap</td></tr>
          </tbody></table>
          <div className="note mt">Tombol di halaman ini hanya menarik kemarin (H-1). Cron harian tetap H-1 s/d H-3, mingguan H-4 s/d H-28. Pesanan sumber manual dengan nomor yang sama tidak ditimpa oleh sync Jubelio. Impor Excel tetap memakai Timpa atau Lewati.</div>
          <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 12 }}><button className="btn pri" onClick={() => setRules(false)}>Mengerti</button></div>
        </div></div>
      ) : null}
    </div>
  );
}
