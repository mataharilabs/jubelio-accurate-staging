"use client";

import { useEffect, useRef, useState } from "react";
import { HppRefreshButton } from "@/components/hpp-refresh";
import { ActionButton, reported, reportedOk, Spinner, TableShell } from "@/components/ui/feedback";
import { Pager, usePageSize } from "@/components/ui/pager";
import { api, track } from "@/lib/api-client";
import { canMaintainMaster } from "@/lib/auth/permissions";
import { formatPct, signedClass } from "@/lib/domain/order-list";
import { currentMonthRange, previousMonthRange } from "@/lib/domain/phase3";
import { formatRp, numId, rp } from "@/lib/format";
import type { ProductDetail } from "@/lib/products/detail";
import type { AveragePlatformFee, ProductMargin } from "@/lib/products/fee-rates";
import {
  PRODUCT_COLUMNS,
  PRODUCT_COLUMNS_KEY,
  defaultProductColumns,
  emptyProductFilters,
  normalizeProductPeriod,
  parseProductSearch,
  parseProductSort,
  productExportParams,
  productPesananHref,
  productSearchParams,
  readProductColumns,
  toggleProductSort,
  type ProductColumnId,
  type ProductDataStatus,
  type ProductFilters,
  type ProductGap,
  type ProductListRow,
  type ProductOrdered,
  type ProductPage,
  type ProductPeriodPreset,
} from "@/lib/products/master-list";
import type { CatalogItem, HppRun } from "@/lib/products/service";

type Draft = Partial<ProductListRow> & { unitCost?: string; creating?: boolean };
type Period = { preset: ProductPeriodPreset; from: string; to: string };

/** Toast after an Excel import: counts, plus category and brand names that are not in the master. */
function importSummary(body: { count?: number; skipped?: number; unknownCategories?: string[]; unknownBrands?: string[] }): string {
  const parts = ["Impor produk selesai: " + (body.count ?? 0) + " SKU" + (body.skipped ? ", " + body.skipped + " dilewati" : "") + "."];
  if (body.unknownCategories?.length) parts.push("Kategori tidak dikenal (kategori produk tidak diubah): " + body.unknownCategories.slice(0, 8).join(", ") + (body.unknownCategories.length > 8 ? ", …" : "") + ". Tambahkan dulu di menu Kategori.");
  if (body.unknownBrands?.length) parts.push("Merek tidak dikenal (tidak diubah): " + body.unknownBrands.slice(0, 8).join(", ") + (body.unknownBrands.length > 8 ? ", …" : "") + ".");
  return parts.join(" ");
}

function periodFor(preset: ProductPeriodPreset, from = "", to = ""): Period {
  if (preset === "month") {
    const range = currentMonthRange();
    return { preset, from: range.from, to: range.to };
  }
  if (preset === "custom") return { preset, from, to };
  const range = previousMonthRange();
  return { preset: "prev", from: range.from, to: range.to };
}

function monthLabel(day: string): string {
  if (!/^\d{4}-\d{2}/.test(day)) return "—";
  const [year, month] = day.split("-").map(Number);
  return new Intl.DateTimeFormat("id-ID", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(year, month - 1, 1)));
}

function dayLabel(day: string): string {
  if (!/^\d{4}-\d{2}-\d{2}/.test(day)) return "—";
  const [year, month, date] = day.split("-").map(Number);
  return new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(year, month - 1, date)));
}

function whenLabel(value: string | null): string {
  if (!value) return "—";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return "—";
  return parsed.toLocaleString("id-ID", { timeZone: "Asia/Jakarta" });
}

function productHpp(row: ProductListRow): string {
  if (row.hpp == null) return "HPP belum ada";
  const source = row.hppSource === "manual" ? "manual" : "Accurate";
  return `${rp(row.hpp)} · ${source}${row.hppCarried ? " · HPP bulan sebelumnya" : ""}`;
}

function accurateLabel(value: ProductListRow["accurateFound"]): string {
  if (value === "false") return "Tidak ada di Accurate";
  if (value === "true") return "Ada";
  return "Belum dicek";
}

function cell(row: ProductListRow, id: ProductColumnId) {
  switch (id) {
    case "sku":
      return row.sku;
    case "name":
      return row.name || "Belum lengkap";
    case "category":
      return row.categoryName || "(Tanpa kategori)";
    case "brand":
      return row.brandName || "(Tanpa brand)";
    case "hpp":
      return productHpp(row);
    case "hppDate":
      return row.hppDate ? monthLabel(row.hppDate) : "—";
    case "accurate":
      return accurateLabel(row.accurateFound);
    case "active":
      return row.active ? <span className="pill p-ok">Aktif</span> : <span className="pill p-bad">Dihapus</span>;
    case "ordered":
      return row.ordered ? "Pernah" : "Belum";
    case "firstSold":
      return row.firstSoldAt ? dayLabel(row.firstSoldAt) : "—";
    case "updatedAt":
      return whenLabel(row.updatedAt);
    default:
      return "—";
  }
}

function FeeTable({ title, rows, total, withStore }: { title: string; rows: AveragePlatformFee[]; total: AveragePlatformFee | null; withStore: boolean }) {
  const shown = total ? [...rows, total] : rows;
  return (
    <>
      <h3 className="mt">{title}</h3>
      {shown.length ? (
        <div className="tscroll"><table className="small">
          <thead><tr>
            <th>Channel</th>
            {withStore ? <th>Toko</th> : null}
            <th className="n">Revenue</th>
            <th className="n">Qty</th>
            <th className="n">Biaya</th>
            <th className="n">% revenue</th>
            <th className="n">Per unit</th>
            <th className="n">Pesanan</th>
          </tr></thead>
          <tbody>
            {shown.map((row) => {
              const isTotal = row.grain === "total";
              return (
                <tr key={`${row.grain}-${row.channel}-${row.storeName}`}>
                  <td>{isTotal ? "Semua" : (row.channel || "—")}</td>
                  {withStore ? <td>{isTotal ? "Semua" : (row.storeName || "—")}</td> : null}
                  <td className="n">{rp(row.revenue)}</td>
                  <td className="n">{numId(row.qty)}</td>
                  <td className="n">{rp(row.fee)}</td>
                  <td className="n">{formatPct(row.feePct)}</td>
                  <td className="n">{row.feePerUnit == null ? "—" : formatRp(row.feePerUnit)}</td>
                  <td className="n">{row.orders}</td>
                </tr>
              );
            })}
          </tbody>
        </table></div>
      ) : <div className="small mut">Tidak ada pesanan dengan impor biaya pada periode ini.</div>}
    </>
  );
}

function MarginTable({ title, rows, total, withStore }: { title: string; rows: ProductMargin[]; total: ProductMargin | null; withStore: boolean }) {
  const shown = total ? [...rows, total] : rows;
  return (
    <>
      <h3 className="mt">{title}</h3>
      {shown.length ? (
        <div className="tscroll"><table className="small">
          <thead><tr>
            <th>Channel</th>
            {withStore ? <th>Toko</th> : null}
            <th className="n">Revenue</th>
            <th className="n">HPP</th>
            <th className="n">Biaya platform</th>
            <th className="n">Profit</th>
            <th className="n">% Margin</th>
          </tr></thead>
          <tbody>
            {shown.map((row) => {
              const isTotal = row.grain === "total";
              return (
                <tr key={`${row.grain}-${row.channel}-${row.storeName}`}>
                  <td>{isTotal ? "Semua" : (row.channel || "—")}{row.hppMissing ? <div className="pill p-warn">HPP belum lengkap</div> : null}</td>
                  {withStore ? <td>{isTotal ? "Semua" : (row.storeName || "—")}</td> : null}
                  <td className="n">{rp(row.revenue)}</td>
                  <td className="n">{rp(row.hpp)}</td>
                  <td className="n">{rp(row.fee)}</td>
                  <td className="n"><span className={signedClass(row.profit)}>{rp(row.profit)}</span></td>
                  <td className="n"><span className={signedClass(row.marginPct)}>{formatPct(row.marginPct)}</span></td>
                </tr>
              );
            })}
          </tbody>
        </table></div>
      ) : <div className="small mut">Tidak ada penjualan non-batal pada periode ini.</div>}
    </>
  );
}

export function ProductList() {
  const [filters, setFilters] = useState<ProductFilters>(emptyProductFilters());
  const filtersRef = useRef(filters);
  filtersRef.current = filters;
  const [pageSize, setPageSize, pageReady] = usePageSize("products", 25);
  const [columns, setColumns] = useState<ProductColumnId[]>(defaultProductColumns());
  const columnsRef = useRef(columns);
  columnsRef.current = columns;
  const columnsInUrl = useRef(false);
  const [categories, setCategories] = useState<CatalogItem[]>([]);
  const [brands, setBrands] = useState<CatalogItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<ProductPage | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [bulkCategory, setBulkCategory] = useState("");
  const [bulkBrand, setBulkBrand] = useState("");
  const [edit, setEdit] = useState<Draft | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [run, setRun] = useState<HppRun | null>(null);
  const [runs, setRuns] = useState<HppRun[]>([]);
  const [runPage, setRunPage] = useState(0);
  const [runPageSize, setRunPageSize] = usePageSize("hpp-runs", 25);
  const [runTotal, setRunTotal] = useState(0);
  const [configured, setConfigured] = useState(true);
  const [canAdd, setCanAdd] = useState(false);
  const [canSync, setCanSync] = useState(false);
  const [viewSku, setViewSku] = useState<string | null>(null);
  const [detail, setDetail] = useState<ProductDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [period, setPeriod] = useState<Period>(periodFor("prev"));
  const started = useRef(false);
  const loadSeq = useRef(0);
  const detailSeq = useRef(0);

  function listParams(next: ProductFilters) {
    const params = productSearchParams(next);
    if (columnsInUrl.current) params.set("columns", columnsRef.current.join(","));
    return params;
  }

  async function load(next: ProductFilters) {
    const requestId = ++loadSeq.current;
    setLoading(true);
    window.history.replaceState(null, "", `/produk/daftar?${listParams(next).toString()}`);
    try {
      const result = await api<ProductPage>(`/api/products/page?${listParams(next).toString()}`);
      if (requestId !== loadSeq.current) return;
      setData(result);
      if (!next.month && result.month) {
        const shown = { ...next, month: result.month.slice(0, 7) };
        filtersRef.current = shown;
        setFilters(shown);
        window.history.replaceState(null, "", `/produk/daftar?${listParams(shown).toString()}`);
      }
    } finally {
      if (requestId === loadSeq.current) setLoading(false);
    }
  }

  function apply(patch: Partial<ProductFilters>, keepPage = false) {
    const next = { ...filtersRef.current, ...patch };
    if (!keepPage) next.page = patch.page ?? 0;
    filtersRef.current = next;
    setFilters(next);
    return load(next);
  }

  function loadMeta() {
    return Promise.all([
      api<CatalogItem[]>("/api/catalog/kategori"),
      api<CatalogItem[]>("/api/catalog/merek"),
      api<{ run: HppRun | null; runs?: HppRun[]; total?: number; configured: boolean }>(`/api/products/sync?page=${runPage}&pageSize=${runPageSize}`),
    ]).then(([categoryRows, brandRows, sync]) => {
      setCategories(categoryRows);
      setBrands(brandRows);
      setRun(sync.run);
      setRuns(sync.runs ?? (sync.run ? [sync.run] : []));
      setRunTotal(sync.total ?? (sync.runs ?? []).length);
      setConfigured(sync.configured);
    });
  }

  useEffect(() => {
    api<{ role?: string; permissions?: string[] }>("/api/auth/me").then((me) => {
      setCanAdd(canMaintainMaster(me.role ?? "", me.permissions ?? [], "products.manage"));
      setCanSync((me.permissions ?? []).includes("hpp.sync"));
    }).catch(() => { setCanAdd(false); setCanSync(false); });
    loadMeta().catch((err: Error) => setError(reported(err, "Gagal memuat master.")));
  }, [runPage, runPageSize]);

  useEffect(() => {
    if (!pageReady || started.current) return;
    started.current = true;
    const params = new URLSearchParams(window.location.search);
    const parsed = parseProductSearch(params, pageSize);
    if (!params.has("limit") && !params.has("pageSize")) parsed.limit = pageSize;
    else setPageSize(parsed.limit);
    filtersRef.current = parsed;
    setFilters(parsed);
    columnsInUrl.current = params.has("columns");
    const chosen = readProductColumns(params.get("columns"), window.localStorage.getItem(PRODUCT_COLUMNS_KEY));
    columnsRef.current = chosen;
    setColumns(chosen);
    load(parsed).catch((err: Error) => setError(reported(err, "Gagal memuat produk.")));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageReady]);

  function rememberQuery(value: string) {
    const next = { ...filtersRef.current, q: value };
    filtersRef.current = next;
    setFilters(next);
  }

  function toggleColumn(id: ProductColumnId) {
    setColumns((current) => {
      const pickedIds = current.includes(id) ? current.filter((item) => item !== id) : [...current, id];
      const ordered = PRODUCT_COLUMNS.map((column) => column.id).filter((item) => pickedIds.includes(item));
      if (!ordered.length) return current;
      columnsRef.current = ordered;
      window.localStorage.setItem(PRODUCT_COLUMNS_KEY, JSON.stringify(ordered));
      if (columnsInUrl.current) window.history.replaceState(null, "", `/produk/daftar?${listParams(filtersRef.current).toString()}`);
      return ordered;
    });
  }

  function closeView() {
    detailSeq.current += 1;
    setViewSku(null);
    setDetail(null);
    setDetailLoading(false);
  }

  function loadDetail(sku: string, next: Period) {
    const requestId = ++detailSeq.current;
    setViewSku(sku);
    setPeriod(next);
    setDetail(null);
    setDetailLoading(true);
    const params = new URLSearchParams({ sku, from: next.from, to: next.to });
    api<ProductDetail>(`/api/products/detail?${params.toString()}`)
      .then((result) => { if (requestId === detailSeq.current) setDetail(result); })
      .catch((err: Error) => { if (requestId === detailSeq.current) setError(reported(err, "Gagal membuka produk.")); })
      .finally(() => { if (requestId === detailSeq.current) setDetailLoading(false); });
  }

  function openView(sku: string) {
    setDetail(null);
    loadDetail(sku, periodFor("prev"));
  }

  function changePeriod(preset: ProductPeriodPreset, from = period.from, to = period.to) {
    if (!viewSku) return;
    const next = periodFor(preset, from, to);
    if (preset === "custom" && (!next.from || !next.to)) {
      setPeriod(next);
      return;
    }
    const range = normalizeProductPeriod(next.from, next.to);
    loadDetail(viewSku, { preset: next.preset, from: range.from, to: range.to });
  }

  const visible = new Set(columns);
  const shown = PRODUCT_COLUMNS.filter((column) => visible.has(column.id));
  const parsedSort = parseProductSort(filters.sort);
  const pageRows = data?.rows ?? [];

  return (
    <div>
      <div className="pagehead">
        <div className="desc">Nama produk dari master item Jubelio. Brand dan kategori dikelola di web. Pilih kolom, urutkan header, dan buka Lihat untuk HPP terakhir, biaya platform rata-rata, serta estimasi margin.</div>
        <div className="actions">
          {canAdd ? <button className="btn pri" onClick={() => setEdit({ sku: "", name: "", unitCost: "", creating: true })}>Tambah</button> : null}
          <ActionButton className="btn" onClick={() => api<{ run?: HppRun }>("/api/products/sync", { method: "POST", body: JSON.stringify({}) }).then((result) => { setRun(result.run ?? null); if (result.run?.error && result.run.error !== "Snapshot bulan ini sudah lengkap.") setError(reported(new Error(result.run.error))); else setMessage(reportedOk("Sync HPP selesai.")); return Promise.all([load(filtersRef.current), loadMeta()]); }).catch((err: Error) => setError(reported(err, "Sync HPP gagal.")))}>Sync HPP Accurate</ActionButton>
          <ActionButton className="btn" onClick={() => api<{ changed?: number; fallback?: number; pending?: number; error?: string | null }>("/api/products/names", { method: "POST" }).then((result) => { const text = result.error && result.error !== "Tidak ada nama yang perlu diperbarui." ? result.error : `Nama Jubelio: ${result.changed ?? 0} berubah, ${result.fallback ?? 0} tetap, ${result.pending ?? 0} antre.`; if (result.error && result.error !== "Tidak ada nama yang perlu diperbarui.") setError(reported(new Error(text))); else setMessage(reportedOk(text)); return load(filtersRef.current); }).catch((err: Error) => setError(reported(err, "Gagal memperbarui nama.")))}>Perbarui nama Jubelio</ActionButton>
          <label className="btn">Impor Excel<input hidden type="file" accept=".xlsx" onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (!file) return; const form = new FormData(); form.set("file", file); track(fetch("/api/products/import", { method: "POST", body: form })).then(async (response) => { if (!response.ok) { const body = await response.json().catch(() => ({})) as { error?: string }; throw new Error(body.error || "Impor gagal."); } const body = await response.json().catch(() => ({})) as { count?: number; skipped?: number; unknownCategories?: string[]; unknownBrands?: string[] }; setMessage(reportedOk(importSummary(body))); return load(filtersRef.current); }).catch((err: Error) => setError(reported(err, "Impor gagal."))); }} /></label>
          <button className="btn" onClick={() => { const params = productExportParams(filtersRef.current, picked); window.location.href = `/api/products/template?${params.toString()}`; }}>Ekspor {picked.length ? `(${picked.length})` : ""}</button>
          {canSync ? <HppRefreshButton onDone={() => Promise.all([load(filtersRef.current), loadMeta()])} /> : null}
        </div>
      </div>
      {error ? <div className="warnbox">{error}</div> : null}
      {message ? <div className="note" style={{ marginBottom: 12 }}>{message}</div> : null}
      {!configured || run?.error === "Accurate belum terhubung." ? <div className="warnbox">Accurate belum terhubung. HPP tetap bisa diisi manual.</div> : null}
      <div className="filterbar">
        <div className="f grow"><label>Cari</label><input value={filters.q} placeholder="SKU atau nama" onChange={(event) => rememberQuery(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") apply({ q: filtersRef.current.q }).catch((err: Error) => setError(reported(err, "Gagal memuat produk."))); }} /></div>
        <div className="f"><label>&nbsp;</label><ActionButton className="btn" onClick={() => apply({ q: filtersRef.current.q }).catch((err: Error) => setError(reported(err, "Gagal memuat produk.")))}>Cari</ActionButton></div>
        <div className="f"><label>Brand</label>
          <select aria-label="Brand" value={filters.brand} onChange={(event) => apply({ brand: event.target.value }).catch((err: Error) => setError(reported(err)))}>
            <option value="">Semua</option>
            <option value="none">Belum ada brand</option>
            {brands.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
          </select>
        </div>
        <div className="f"><label>Kategori</label>
          <select aria-label="Kategori" value={filters.category} onChange={(event) => apply({ category: event.target.value }).catch((err: Error) => setError(reported(err)))}>
            <option value="">Semua</option>
            <option value="none">Belum ada kategori</option>
            {categories.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
          </select>
        </div>
        <div className="f"><label>Kelengkapan</label>
          <select aria-label="Kelengkapan" value={filters.gap} onChange={(event) => apply({ gap: event.target.value as ProductGap }).catch((err: Error) => setError(reported(err)))}>
            <option value="">Semua</option>
            <option value="noHpp">Belum ada HPP</option>
            <option value="notInAccurate">Tidak ada di Accurate</option>
            <option value="incomplete">Belum lengkap</option>
          </select>
        </div>
        <div className="f"><label>Pernah dipesan</label>
          <select aria-label="Pernah dipesan" value={filters.ordered} onChange={(event) => apply({ ordered: event.target.value as ProductOrdered }).catch((err: Error) => setError(reported(err)))}>
            <option value="">Semua</option>
            <option value="yes">Pernah dipesan</option>
            <option value="no">Belum pernah dipesan</option>
          </select>
        </div>
        <div className="f"><label>Status data</label>
          <select aria-label="Status data" value={filters.dataStatus} onChange={(event) => apply({ dataStatus: event.target.value as ProductDataStatus }).catch((err: Error) => setError(reported(err)))}>
            <option value="active">Aktif</option>
            <option value="deleted">Dihapus</option>
            <option value="all">Semua</option>
          </select>
        </div>
        <div className="f"><label>Bulan HPP</label><input aria-label="Bulan HPP" type="month" value={filters.month} onChange={(event) => apply({ month: event.target.value }).catch((err: Error) => setError(reported(err)))} /></div>
        <div className="f"><label>Kolom</label>
          <details>
            <summary className="btn sm">Pilih kolom</summary>
            <div className="note" style={{ display: "grid", gap: 4, marginTop: 6 }}>
              {PRODUCT_COLUMNS.map((column) => (
                <label key={column.id}><input type="checkbox" checked={visible.has(column.id)} onChange={() => toggleColumn(column.id)} /> {column.label}</label>
              ))}
            </div>
          </details>
        </div>
      </div>
      {data && !filters.gap && data.missingAccurate > 0 ? <div className="note" style={{ marginBottom: 12 }}>Tidak ada di Accurate: {data.missingAccurate} SKU pada saringan ini.</div> : null}
      {runs.length ? <div className="note" style={{ marginBottom: 12 }}>{runs.map((item) => <div key={item.id ?? item.startedAt}>{item.startedAt ? new Date(item.startedAt).toLocaleString("id-ID", { timeZone: "Asia/Jakarta" }) : "—"} · {item.status === "done" ? "selesai" : item.status === "failed" ? "gagal" : "berjalan"} · {item.okCount ?? 0} HPP, {item.notFoundCount ?? 0} tidak ada, {item.errorCount ?? 0} gagal{item.months?.length ? ` · ${item.months.join(", ")}` : ""}</div>)}<Pager page={runPage} pageSize={runPageSize} total={runTotal} shown={runs.length} onPage={(next) => { setRunPage(next); }} onPageSize={(next) => { setRunPageSize(next); setRunPage(0); }} /></div> : null}
      <div className="note" style={{ marginBottom: 12 }}>Kategori menentukan biaya platform dan perkiraan margin di Kategori, Price List, dan Calculator. Atur kategori lewat Ubah per produk, centang beberapa produk (atau centang header untuk satu halaman) lalu Terapkan, atau Impor Excel dengan kolom SKU dan Kategori: nama kategori harus sama dengan menu Kategori, sel kosong tidak mengubah, dan &quot;-&quot; mengosongkan. Unduh Ekspor dengan filter Kategori: Belum ada kategori sebagai template.</div>
      <div className="note" style={{ marginBottom: 12 }}>HPP di tabel adalah DPP efektif pada bulan yang dipilih. Manual mengalahkan Accurate pada bulan yang sama. Jika bulan itu kosong, nilai bulan sebelumnya ditandai.</div>
      {picked.length && canAdd ? (
        <div className="card mt filters">
          <select value={bulkCategory} onChange={(event) => setBulkCategory(event.target.value)}><option value="">Kategori</option>{categories.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}</select>
          <select value={bulkBrand} onChange={(event) => setBulkBrand(event.target.value)}><option value="">Brand</option>{brands.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}</select>
          <ActionButton className="btn pri" onClick={() => api("/api/products", { method: "POST", body: JSON.stringify({ skus: picked, categoryId: bulkCategory || undefined, brandId: bulkBrand || undefined }) }).then(() => { setPicked([]); setMessage(reportedOk("Brand dan kategori diterapkan.")); return load(filtersRef.current); }).catch((err: Error) => setError(reported(err, "Gagal menerapkan.")))}>Terapkan ke {picked.length} SKU</ActionButton>
        </div>
      ) : null}
      <TableShell loading={loading}>
        <div className="tscroll">
          <table className="cards small">
            <thead>
              <tr>
                <th><input type="checkbox" aria-label="Pilih semua di halaman ini" checked={pageRows.length > 0 && pageRows.every((row) => picked.includes(row.sku))} onChange={(event) => { const skus = pageRows.map((row) => row.sku); setPicked((current) => event.target.checked ? [...new Set([...current, ...skus])] : current.filter((sku) => !skus.includes(sku))); }} /></th>
                {shown.map((column) => {
                  const active = parsedSort.field === column.id;
                  return (
                    <th key={column.id} className={column.numeric ? "n" : undefined}>
                      <button type="button" className="btn sm" onClick={() => apply({ sort: toggleProductSort(filtersRef.current.sort, column.id) }).catch((err: Error) => setError(reported(err)))}>
                        {column.label}{active ? (parsedSort.desc ? " ↓" : " ↑") : ""}
                      </button>
                    </th>
                  );
                })}
                <th></th>
              </tr>
            </thead>
            <tbody>
              {pageRows.length ? pageRows.map((row) => (
                <tr key={row.sku} className={row.active ? "" : "deleted"}>
                  <td><input type="checkbox" aria-label={`Pilih ${row.sku}`} checked={picked.includes(row.sku)} onChange={() => setPicked((current) => current.includes(row.sku) ? current.filter((sku) => sku !== row.sku) : [...current, row.sku])} /></td>
                  {shown.map((column) => <td key={column.id} data-label={column.label} className={column.numeric ? "n" : undefined}>{cell(row, column.id)}</td>)}
                  <td className="nowrap">
                    <button className="btn sm" onClick={() => openView(row.sku)}>Lihat</button>
                    <button className="btn sm" onClick={() => setEdit({ ...row, unitCost: row.hpp == null ? "" : String(row.hpp) })}>Edit</button>
                  </td>
                </tr>
              )) : loading ? null : <tr><td colSpan={shown.length + 2} className="mut">Tidak ada produk pada saringan ini.</td></tr>}
            </tbody>
          </table>
        </div>
        <Pager
          page={data?.page ?? 0}
          pageSize={filters.limit || pageSize}
          total={data?.total ?? 0}
          shown={pageRows.length}
          onPage={(next) => { apply({ page: next }, true).catch((err: Error) => setError(reported(err, "Gagal memuat produk."))); }}
          onPageSize={(next) => { setPageSize(next); apply({ limit: next, page: 0 }).catch((err: Error) => setError(reported(err, "Gagal memuat produk."))); }}
        />
        <div className="small mut" style={{ padding: "0 12px 10px" }}>{data ? `${data.total} produk.` : ""} {picked.length ? `${picked.length} dicentang.` : "Tidak ada centang — ekspor memakai hasil filter."}</div>
      </TableShell>
      {viewSku ? (
        <div className="modal-bg on" onClick={(event) => { if (event.target === event.currentTarget) closeView(); }}><div className="modal" style={{ width: 880 }}>
          <h2>Detail produk</h2>
          {detailLoading ? <div className="note"><Spinner /> Memuat detail…</div> : null}
          {detail ? (
            <>
              <div className="small mut">{detail.sku} · {detail.name || "Belum lengkap"}</div>
              <div className="grid g2 mt">
                <div>Brand: {detail.brandName || "(Tanpa brand)"}</div>
                <div>Kategori: {detail.categoryName || "(Tanpa kategori)"}</div>
                <div>Status data: {detail.active ? "Aktif" : "Dihapus"}</div>
                <div>Accurate: {detail.accurateFound === "false" ? "Tidak ada di Accurate" : detail.accurateFound === "true" ? "Ada" : "Belum dicek"}</div>
                <div>Pertama terjual: {detail.firstSoldAt ? dayLabel(detail.firstSoldAt) : "—"}</div>
              </div>
              <h3 className="mt">HPP terakhir</h3>
              {detail.lastHpp ? (
                <div className="grid g2">
                  <div>DPP: {rp(detail.lastHpp.unitCost)}</div>
                  <div>HPP inkl. PPN: {rp(detail.lastHpp.inclusive)}</div>
                  <div>Sumber: {detail.lastHpp.source === "manual" ? "Manual" : "Accurate"}</div>
                  <div>Bulan: {monthLabel(detail.lastHpp.periodMonth)}</div>
                  <div>Tgl updated: {whenLabel(detail.lastHpp.fetchedAt)}</div>
                </div>
              ) : <div className="small mut">HPP belum ada.</div>}
              <div className="filters mt">
                <div className="f"><label>Periode biaya dan margin</label>
                  <select aria-label="Periode biaya dan margin" value={period.preset} onChange={(event) => changePeriod(event.target.value as ProductPeriodPreset)}>
                    <option value="prev">Bulan lalu</option>
                    <option value="month">Bulan berjalan</option>
                    <option value="custom">Pilih tanggal…</option>
                  </select>
                </div>
                <div className="f"><label>Dari</label><input type="date" value={period.from} onChange={(event) => changePeriod("custom", event.target.value, period.to)} /></div>
                <div className="f"><label>Sampai</label><input type="date" value={period.to} onChange={(event) => changePeriod("custom", period.from, event.target.value)} /></div>
              </div>
              <div className="small mut mt">{dayLabel(detail.from)} – {dayLabel(detail.to)}. Retur ikut. Batal tidak ikut. Marketing tidak dipotong.</div>
              {detail.feesAvailable ? (
                <>
                  <div className="note mt">Biaya platform rata-rata hanya dari pesanan yang sudah punya impor biaya. Biaya order dialokasikan ke baris SKU. % = biaya / revenue. Per unit = biaya / qty. PPh dan iklan GMV Max tidak mengurangi profit.</div>
                  {detail.totalMargin ? <div className="small mut">{detail.totalAverage?.orders ?? 0} dari {detail.totalMargin.orders} pesanan pada periode ini sudah punya impor biaya.</div> : null}
                  <FeeTable title="Rata-rata biaya per channel" rows={detail.channels} total={detail.totalAverage} withStore={false} />
                  <FeeTable title="Rata-rata biaya per toko" rows={detail.stores} total={null} withStore />
                  <div className="note mt">Estimasi margin = revenue − HPP (DPP × 1,11, kosong = 0) − biaya platform teralokasi. Pesanan tanpa impor biaya dihitung biaya 0. Angka hijau untung, merah rugi.</div>
                  <MarginTable title="Estimasi margin per channel" rows={detail.channelMargins} total={detail.totalMargin} withStore={false} />
                  <MarginTable title="Estimasi margin per toko" rows={detail.storeMargins} total={null} withStore />
                </>
              ) : <div className="note mt">Angka biaya dan margin membutuhkan migrasi 0024_product_master.sql. HPP terakhir tetap ditampilkan.</div>}
              <div className="mt"><a className="btn" href={productPesananHref(detail.sku, detail.from, detail.to)}>Lihat pesanan SKU ini</a></div>
            </>
          ) : null}
          <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 14 }}><button className="btn" onClick={closeView}>Tutup</button></div>
        </div></div>
      ) : null}
      {edit ? (
        <div className="modal-bg on"><div className="modal">
          <h2>{edit.creating ? "Tambah Produk" : "Ubah produk"}</h2>
          <div className="grid g2">
            <div className="f"><label>SKU</label><input value={edit.sku ?? ""} onChange={(event) => setEdit({ ...edit, sku: event.target.value })} /></div>
            <div className="f"><label>Nama</label><input value={edit.name ?? ""} onChange={(event) => setEdit({ ...edit, name: event.target.value })} /></div>
            <div className="f"><label>Kategori</label><select value={edit.categoryId ?? ""} onChange={(event) => setEdit({ ...edit, categoryId: event.target.value || null })}><option value="">(Tanpa kategori)</option>{categories.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}</select></div>
            <div className="f"><label>Brand</label><select value={edit.brandId ?? ""} onChange={(event) => setEdit({ ...edit, brandId: event.target.value || null })}><option value="">(Tanpa brand)</option>{brands.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}</select></div>
            <div className="f"><label>HPP manual</label><input value={edit.unitCost ?? ""} onChange={(event) => setEdit({ ...edit, unitCost: event.target.value })} placeholder="Kosongkan jika tidak diubah" /></div>
          </div>
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 12 }}>
            <button className="btn" onClick={() => setEdit(null)}>Batal</button>
            <ActionButton className="btn pri" onClick={() => api("/api/products", { method: "POST", body: JSON.stringify({ sku: edit.sku, name: edit.name, categoryId: edit.categoryId, brandId: edit.brandId, periodMonth: filters.month ? `${filters.month}-01` : undefined, unitCost: edit.unitCost === "" || edit.unitCost == null ? undefined : Number(edit.unitCost) }) }).then(() => { setEdit(null); setMessage(reportedOk("Produk disimpan.")); return load(filtersRef.current); }).catch((err: Error) => setError(reported(err, "Gagal menyimpan produk.")))}>Simpan</ActionButton>
          </div>
        </div></div>
      ) : null}
    </div>
  );
}
