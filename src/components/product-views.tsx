"use client";

import { useEffect, useState } from "react";
import { HppRefreshButton } from "@/components/hpp-refresh";
import { ActionButton, reported, reportedOk, Spinner, TableShell } from "@/components/ui/feedback";
import { Pager, useClientPage, usePageSize } from "@/components/ui/pager";
import { api } from "@/lib/api-client";
import { numId, rp } from "@/lib/format";

type Product = { sku: string; name: string; categoryId: string | null; categoryName: string | null; brandId: string | null; brandName: string | null; accurateFound: string; hpp: number | null; hppSource: string | null; hppDate: string | null; hppCarried?: boolean; hppUpdatedAt?: string | null; active?: boolean };
type Rank = { sku?: string; name: string; category?: string; brand?: string; qty: number; net: number; hpp?: number | null; profit?: number | null; carried?: boolean; miss?: boolean };
type Report = { coverage: { skus: number; withHpp: number; percent: number }; byNet: Rank[]; byQty: Rank[]; byProfit: Rank[]; brandsByNet: Rank[]; brandsByProfit: Rank[]; categoriesByNet: Rank[]; categoriesByProfit: Rank[] };

const RANKS: { key: keyof Report; title: string }[] = [
  { key: "byNet", title: "Produk menurut revenue bersih" },
  { key: "byQty", title: "Produk menurut qty" },
  { key: "byProfit", title: "Produk menurut laba kotor" },
  { key: "brandsByNet", title: "Brand menurut revenue" },
  { key: "brandsByProfit", title: "Brand menurut laba" },
  { key: "categoriesByNet", title: "Kategori menurut revenue" },
  { key: "categoriesByProfit", title: "Kategori menurut laba" },
];

function gp(row: Rank): string {
  if (row.profit == null) return "—";
  const pct = row.net ? Math.round((1000 * row.profit) / row.net) / 10 : 0;
  return `${rp(row.profit)} (${pct}%)`;
}

function hppText(row: Rank): string {
  const note = row.miss ? " · HPP belum lengkap" : row.carried ? " · HPP bulan sebelumnya" : "";
  return `${rp(row.hpp ?? 0)}${note}`;
}

function RankCard({ title, tableKey, rows }: { title: string; tableKey: string; rows: Rank[] }) {
  const page = useClientPage(rows, tableKey, 10);
  const max = Math.max(1, ...page.shown.map((row) => Number(row.net) || 0));
  return (
    <div className="card">
      <h3>{title}</h3>
      <table className="small cards mt"><thead><tr><th>Nama</th><th>Qty</th><th>Revenue bersih</th><th>HPP</th><th>Laba kotor</th></tr></thead><tbody>
        {page.shown.map((row) => (
          <tr key={`${tableKey}-${row.sku ?? row.name}`}>
            <td data-label="Nama">{row.name}{row.sku ? <div className="mut">{row.sku}</div> : null}<div style={{ height: 6, background: "var(--line)", marginTop: 4 }}><div style={{ width: `${Math.max(4, ((Number(row.net) || 0) / max) * 100)}%`, height: 6, background: "var(--accent, #4f46e5)" }} /></div></td>
            <td data-label="Qty" className="n">{numId(row.qty)}</td>
            <td data-label="Revenue" className="n">{rp(row.net)}</td>
            <td data-label="HPP" className="n">{hppText(row)}</td>
            <td data-label="Laba" className="n">{gp(row)}</td>
          </tr>
        ))}
      </tbody></table>
      <Pager page={page.page} pageSize={page.pageSize} total={page.total} shown={page.shown.length} onPage={page.setPage} onPageSize={page.setPageSize} />
    </div>
  );
}

export function ProductDashboard() {
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [status, setStatus] = useState("");
  const [open, setOpen] = useState(false);
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  async function load(nextFrom = from, nextTo = to, nextStatus = status) {
    setLoading(true);
    try {
      const result = await api<Report>("/api/products/report", { method: "POST", body: JSON.stringify({ from: nextFrom || null, to: nextTo || null, statuses: nextStatus ? [nextStatus] : [] }) });
      setReport(result);
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => { load().catch((err: Error) => setError(err.message)); 
    // Mount-only load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div>
      {error ? <div className="warnbox">{error}</div> : null}
      <div className="card">
        <div className="filters">
          <div className="f"><label>Dari</label><input type="date" value={from} onChange={(event) => { setFrom(event.target.value); load(event.target.value, to, status).catch((err: Error) => setError(err.message)); }} /></div>
          <div className="f"><label>Sampai</label><input type="date" value={to} onChange={(event) => { setTo(event.target.value); load(from, event.target.value, status).catch((err: Error) => setError(err.message)); }} /></div>
          <div className="f"><label>Status</label>
            <div className={`ms ${open ? "open" : ""}`}>
              <button type="button" className="btn" onClick={() => setOpen((value) => !value)}>{status || "Semua kecuali batal"} ▾</button>
              {open ? <button type="button" className="ms-backdrop" aria-label="Tutup filter" onClick={() => setOpen(false)} /> : null}
              <div className="pop">
                {["", "SHIPPED", "COMPLETED", "RETURNED", "PROCESSING"].map((value) => (
                  <button key={value || "all"} type="button" className="btn" style={{ display: "block", width: "100%", marginBottom: 4 }} onClick={() => { setStatus(value); setOpen(false); load(from, to, value).catch((err: Error) => setError(err.message)); }}>{value || "Semua kecuali batal"}</button>
                ))}
              </div>
            </div>
          </div>
          <div className="f"><label>&nbsp;</label><ActionButton className="btn sm" onClick={() => { if (!report) return; return import("xlsx").then((XLSX) => { const rows = RANKS.flatMap((rank) => ((report[rank.key] as Rank[]) ?? []).map((row) => ({ Peringkat: rank.title, Nama: row.name, SKU: row.sku ?? "", Qty: row.qty, "Revenue bersih": row.net, HPP: row.hpp ?? "", "Laba kotor": row.profit ?? "" }))); const book = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(rows), "Produk"); XLSX.writeFile(book, "produk.xlsx"); reportedOk("Excel diunduh."); }).catch((err: Error) => setError(reported(err, "Ekspor gagal."))); }}>Excel</ActionButton></div>
        </div>
        <div className="note mt">Cakupan HPP {report ? `${report.coverage.percent}% (${report.coverage.withHpp}/${report.coverage.skus} SKU)` : "…"}. RETURNED ikut terhitung. Batal tidak ikut, kecuali dipilih di filter. Laba = revenue bersih − HPP DPP × 1,11 − biaya SKU. SKU tanpa HPP dihitung 0 dan ditandai HPP belum lengkap.</div>
      </div>
      <div className="grid g2 mt" style={{ position: "relative" }}>
        {loading ? <div className="table-loading" role="status"><Spinner /> Memuat…</div> : null}
        {RANKS.map((rank) => <RankCard key={rank.key} title={rank.title} tableKey={`produk-${rank.key}`} rows={(report?.[rank.key] as Rank[] | undefined) ?? []} />)}
      </div>
    </div>
  );
}

export { ProductList } from "@/components/product-master";

export function HppMaster() {
  const [rows, setRows] = useState<Product[]>([]);
  const [canEdit, setCanEdit] = useState(false);
  const [canSync, setCanSync] = useState(false);
  const [q, setQ] = useState("");
  const [confirmed, setConfirmed] = useState<"no" | "yes" | "">("no");
  const [month, setMonth] = useState("");
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState<string | null>(null);
  const [edit, setEdit] = useState<Product | null>(null);
  const [unitCost, setUnitCost] = useState("");
  const [addOpen, setAddOpen] = useState(false);
  const [addSku, setAddSku] = useState("");
  const [addCost, setAddCost] = useState("");
  const [skuChoices, setSkuChoices] = useState<Product[]>([]);
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize, pageReady] = usePageSize("hpp", 25);
  const [total, setTotal] = useState(0);
  const [pending, setPending] = useState(0);

  async function load(nextConfirmed = confirmed, nextMonth = month, nextQ = q, nextPage = page, nextSize = pageSize) {
    setLoading(true);
    try {
      const params = new URLSearchParams({ q: nextQ, page: String(nextPage), pageSize: String(nextSize) });
      if (nextMonth) params.set("month", nextMonth);
      if (nextConfirmed) params.set("confirmed", nextConfirmed);
      const result = await api<{ rows: Product[]; month: string; total: number; pending: number; page: number }>(`/api/products/hpp?${params}`);
      setRows(result.rows);
      setTotal(result.total);
      setPending(result.pending);
      setPage(result.page);
      if (!nextMonth && result.month) setMonth(result.month.slice(0, 7));
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    api<{ permissions?: string[] }>("/api/auth/me").then((me) => {
      const permissions = me.permissions ?? [];
      setCanEdit(permissions.includes("products.manage"));
      setCanSync(permissions.includes("hpp.sync"));
    }).catch(() => undefined);
    if (!pageReady) return;
    api<{ pending: number }>("/api/products/hpp?confirmed=no&page=0&pageSize=25").then((result) => {
      const initial = result.pending ? "no" : "";
      setConfirmed(initial);
      return load(initial, month, q, 0, pageSize);
    }).catch((error: Error) => setMessage(error.message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageReady]);

  const shown = rows;

  return (
    <div>
      <div className="pagehead">
        <div className="desc">Nilai di tabel adalah DPP dari Accurate. Dashboard memakai HPP inkl. PPN = DPP × 1,11. SKU tanpa HPP bernilai 0 dan tanggal updated kosong.</div>
        <div className="actions">
          {canEdit ? <button className="btn pri" onClick={() => { setAddOpen(true); setAddSku(""); setAddCost(""); api<{ rows: Product[] }>("/api/products/search?limit=20").then((result) => setSkuChoices(result.rows)).catch((error: Error) => setMessage(error.message)); }}>Tambah</button> : null}
          {canSync ? <HppRefreshButton onDone={() => load()} /> : <span className="small mut">Sync HPP hanya untuk Super Admin dan Admin.</span>}
        </div>
      </div>
      {pending && confirmed !== "yes" ? <div className="pendbar"><b>{pending}</b> SKU belum dikonfirmasi pada saringan ini.</div> : null}
      {message ? <div className="note" style={{ marginBottom: 12 }}>{message}</div> : null}
      <div className="filterbar">
        <div className="f grow"><label>Cari</label><input value={q} placeholder="SKU atau nama" onChange={(event) => setQ(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { setPage(0); load(confirmed, month, q, 0).catch((error: Error) => setMessage(error.message)); } }} /></div>
        <div className="f"><label>Konfirmasi</label>
          <select value={confirmed} onChange={(event) => { const value = event.target.value as "no" | "yes" | ""; setConfirmed(value); setPage(0); load(value, month, q, 0).catch((error: Error) => setMessage(error.message)); }}>
            <option value="no">Belum dikonfirmasi</option>
            <option value="yes">Sudah dikonfirmasi</option>
            <option value="">Semua</option>
          </select>
        </div>
        <div className="f"><label>Bulan</label><input type="month" value={month} onChange={(event) => { setMonth(event.target.value); setPage(0); load(confirmed, event.target.value, q, 0).catch((error: Error) => setMessage(error.message)); }} /></div>
      </div>
      <TableShell loading={loading}><div className="tscroll"><table>
        <thead><tr><th>SKU</th><th>Nama</th><th className="n">DPP</th><th className="n">HPP inkl. PPN</th><th>Sumber</th><th>Tgl Updated</th><th>Status</th><th></th></tr></thead>
        <tbody>{shown.map((row) => (
          <tr key={row.sku}>
            <td>{row.sku}</td>
            <td>{row.name}</td>
            <td className="n">{row.hpp == null ? "HPP belum ada" : rp(row.hpp)}</td>
            <td className="n">{row.hpp == null ? "HPP belum ada" : rp(Math.round(row.hpp * 1.11))}</td>
            <td>{row.hpp == null ? "Belum ada" : row.hppSource === "manual" ? "Manual" : "Accurate"}{row.hppCarried ? " · bulan sebelumnya" : ""}</td>
            <td>{row.hpp == null || !row.hppUpdatedAt ? <span className="pill p-warn">Kosong</span> : new Date(row.hppUpdatedAt).toLocaleString("id-ID", { timeZone: "Asia/Jakarta" })}</td>
            <td>{row.hpp == null ? <span className="pill p-warn">Belum</span> : <span className="pill p-ok">Sudah</span>}</td>
            <td>{canEdit ? <button className="btn sm" onClick={() => { setEdit(row); setUnitCost(row.hpp == null ? "" : String(row.hpp)); }}>Isi manual</button> : <span className="small mut">Hanya Admin</span>}</td>
          </tr>
        ))}</tbody>
      </table></div>
      <Pager page={page} pageSize={pageSize} total={total} shown={shown.length} onPage={(next) => { setPage(next); load(confirmed, month, q, next, pageSize).catch((error: Error) => setMessage(error.message)); }} onPageSize={(next) => { setPageSize(next); setPage(0); load(confirmed, month, q, 0, next).catch((error: Error) => setMessage(error.message)); }} />
      </TableShell>
      {addOpen ? <div className="modal-bg on"><div className="modal">
        <h2>Tambah HPP</h2>
        <div className="note">SKU harus sudah ada di Master Produk. Nilai yang diisi adalah DPP. Dashboard memakai DPP × 1,11. Menyimpan mengisi Tgl Updated (sumber Manual). Sync Accurate berikutnya menimpa nilai ini bila SKU ditemukan.</div>
        <div className="f mt"><label>SKU</label>
          <input list="sku-hpp" value={addSku} onChange={(event) => { const sku = event.target.value; setAddSku(sku); if (sku.trim().length >= 2) api<{ rows: Product[] }>(`/api/products/search?q=${encodeURIComponent(sku)}&limit=20`).then((result) => setSkuChoices(result.rows)).catch(() => undefined); }} placeholder="Pilih SKU" />
          <datalist id="sku-hpp">{skuChoices.map((row) => <option key={row.sku} value={row.sku}>{row.name}</option>)}</datalist>
        </div>
        <div className="f mt"><label>Bulan</label><input type="month" value={month} onChange={(event) => setMonth(event.target.value)} /></div>
        <div className="f mt"><label>Nilai DPP (Rp)</label><input type="number" value={addCost} onChange={(event) => setAddCost(event.target.value)} /></div>
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 12 }}>
          <button className="btn" onClick={() => setAddOpen(false)}>Batal</button>
          <ActionButton className="btn pri" onClick={() => api("/api/products", { method: "POST", body: JSON.stringify({ hppOnly: true, sku: addSku, unitCost: Number(addCost), periodMonth: month ? `${month}-01` : undefined, note: "HPP manual" }) }).then(() => { setAddOpen(false); setMessage(reportedOk("HPP manual disimpan. Tgl Updated terisi.")); return load(); }).catch((error: Error) => setMessage(reported(error, "Gagal menyimpan HPP.")))}>Simpan</ActionButton>
        </div>
      </div></div> : null}
      {edit ? <div className="modal-bg on"><div className="modal">
        <h2>HPP manual · {edit.sku}</h2>
        <div className="note">Menyimpan mengisi Tgl Updated. Sync Accurate berikutnya menimpa nilai manual bila SKU ditemukan.</div>
        <div className="f mt"><label>Nilai DPP</label><input type="number" value={unitCost} onChange={(event) => setUnitCost(event.target.value)} /></div>
        <div className="foot" style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 12 }}>
          <button className="btn" onClick={() => setEdit(null)}>Batal</button>
          <ActionButton className="btn pri" onClick={() => api("/api/products", { method: "POST", body: JSON.stringify({ sku: edit.sku, name: edit.name, categoryId: edit.categoryId, brandId: edit.brandId, unitCost: Number(unitCost), periodMonth: month ? `${month}-01` : undefined }) }).then(() => { setEdit(null); setMessage(reportedOk("HPP disimpan.")); return load(); }).catch((error: Error) => setMessage(reported(error, "Gagal menyimpan HPP.")))}>Simpan</ActionButton>
        </div>
      </div></div> : null}
    </div>
  );
}

export { CatalogEditor } from "@/components/catalog-master";
