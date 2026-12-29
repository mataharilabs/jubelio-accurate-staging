"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ChannelCard } from "@/components/price-list/channel-card";
import { apiBase, basePath, downloadPost, formatUpdated } from "@/components/price-list/results";
import { ActionButton, reported, reportedOk, TableShell } from "@/components/ui/feedback";
import { Pager, usePageSize } from "@/components/ui/pager";
import { api } from "@/lib/api-client";
import { type PriceListSummary, type PriceListType } from "@/lib/price-lists/model";

type Row = PriceListSummary & { canChange: boolean };
type Category = { id: string; name: string; active: boolean };

/**
 * Halaman utama Price List (AJ-34) dan Calculator: card Pencarian, card Hasil Pencarian
 * (centang untuk Download Excel), dan untuk Price List card Daftar Channel.
 */
export function PriceListHome({ type }: { type: PriceListType }) {
  const isCalculator = type === "calculator";
  const [rows, setRows] = useState<Row[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [canCreate, setCanCreate] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [status, setStatus] = useState<"active" | "deleted" | "all">("active");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [removing, setRemoving] = useState<Row | null>(null);
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize, pageReady] = usePageSize("price-lists-" + type, 25);
  const [total, setTotal] = useState(0);

  async function load(nextPage = page, nextSize = pageSize) {
    setLoading(true);
    try {
      const params = new URLSearchParams({ page: String(nextPage), pageSize: String(nextSize), q, categoryId, status });
      const result = await api<{ rows: Row[]; canCreate: boolean; total: number; page: number }>(apiBase(type) + "?" + params.toString());
      setRows(result.rows);
      setTotal(result.total);
      setPage(result.page);
      setCanCreate(result.canCreate);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Gagal memuat data.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!pageReady) return;
    void load(0, pageSize);
    api<{ categories: Category[] }>(apiBase(type) + "/context").then((ctx) => setCategories(ctx.categories)).catch(() => setCategories([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [type, pageReady, categoryId, status]);

  const shown = rows;
  const pickedShown = shown.filter((row) => picked.has(row.id));
  const allShownPicked = shown.length > 0 && pickedShown.length === shown.length;

  function toggle(id: string) {
    setPicked((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleAll() {
    setPicked(allShownPicked ? new Set() : new Set(shown.map((row) => row.id)));
  }

  async function download(format: "xlsx" | "pdf") {
    const ids = pickedShown.length
      ? pickedShown.map((row) => row.id)
      : (await api<{ ids: string[] }>(apiBase(type) + "?" + new URLSearchParams({ idsOnly: "1", q, categoryId, status }).toString())).ids;
    const name = (isCalculator ? "calculator." : "price-list.") + format;
    try {
      await downloadPost(apiBase(type) + "/" + format, { ids }, name);
      reportedOk((format === "pdf" ? "PDF" : "Excel") + " diunduh (" + ids.length + " data).");
    } catch (err) {
      reported(err, "Gagal mengunduh " + (format === "pdf" ? "PDF" : "Excel") + ".");
    }
  }

  async function act(row: Row, action: "delete" | "restore") {
    try {
      await api(apiBase(type), { method: "POST", body: JSON.stringify({ action, id: row.id }) });
      reportedOk(action === "delete" ? "Data dihapus. Bisa dipulihkan dari filter Status Dihapus." : "Data dipulihkan.");
      setRemoving(null);
      await load();
    } catch (err) {
      reported(err, action === "delete" ? "Gagal menghapus." : "Gagal memulihkan.");
    }
  }

  const base = basePath(type);
  return (
    <div>
      <div className="pagehead">
        <div className="desc">{isCalculator
          ? "Simulasi harga dan profit untuk calon produk baru. Channel diambil dari Daftar Channel di menu Price List."
          : "Harga jual per channel untuk produk yang sudah dijual. Biaya platform diambil dari kategori."}</div>
        <div className="actions">{canCreate ? <Link className="btn pri" href={base + "/new"}>Tambah</Link> : null}</div>
      </div>
      {error ? <div className="warnbox">{error}</div> : null}

      <section className="card">
        <h3>{isCalculator ? "Pencarian" : "Pencarian Produk"}</h3>
        <div className="filters">
          <div className="f grow"><label htmlFor={"pl-q-" + type}>Nama / Keterangan</label><input id={"pl-q-" + type} value={q} placeholder={isCalculator ? "Cari nama atau keterangan" : "Cari nama, keterangan, atau SKU"} onChange={(event) => { setQ(event.target.value); }} onKeyDown={(event) => { if (event.key === "Enter") { setPage(0); void load(0); } }} /></div>
          <div className="f"><label>&nbsp;</label><button type="button" className="btn" onClick={() => { setPage(0); void load(0); }}>Cari</button></div>
          <div className="f"><label htmlFor={"pl-cat-" + type}>Kategori</label>
            <select id={"pl-cat-" + type} value={categoryId} onChange={(event) => { setCategoryId(event.target.value); setPage(0); }}>
              <option value="">Semua kategori</option>
              <option value="none">Tanpa kategori</option>
              {categories.filter((item) => item.active).map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </div>
          <div className="f"><label htmlFor={"pl-status-" + type}>Status</label>
            <select id={"pl-status-" + type} value={status} onChange={(event) => { setStatus(event.target.value as "active" | "deleted" | "all"); setPage(0); }}>
              <option value="active">Aktif</option>
              <option value="deleted">Dihapus</option>
              <option value="all">Semua</option>
            </select>
          </div>
        </div>
      </section>

      <section className="card">
        <div className="th3">
          <b>Hasil Pencarian</b>
          <span style={{ flex: 1 }} />
          <span className="small mut">{pickedShown.length ? pickedShown.length + " dicentang" : "Tidak ada yang dicentang: semua " + total + " hasil diunduh (Excel dan PDF)"}</span>
          <ActionButton className="btn" disabled={!shown.length} onClick={() => download("xlsx")}>Download Excel</ActionButton>
          <ActionButton className="btn" disabled={!shown.length} onClick={() => download("pdf")}>Download PDF</ActionButton>
        </div>
        <TableShell loading={loading}>
          <div className="tscroll">
            <table className="cards">
              <thead>
                <tr>
                  <th style={{ width: 32 }}><input type="checkbox" aria-label="Centang semua hasil" checked={allShownPicked} onChange={toggleAll} /></th>
                  <th>Nama / Keterangan</th>
                  <th>Kategori</th>
                  <th>Tanggal Update</th>
                  <th>Status</th>
                  <th>Aksi</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((row) => (
                  <tr key={row.id} className={row.active ? "" : "deleted"}>
                    <td data-label="Pilih"><input type="checkbox" aria-label={"Pilih " + row.name} checked={picked.has(row.id)} onChange={() => toggle(row.id)} /></td>
                    <td data-label="Nama / Keterangan">
                      <b>{row.name}</b>
                      {!isCalculator && row.sku ? <div className="small mut">{row.sku}{row.componentType === "bundle" ? " · Bundle" : ""}</div> : null}
                      {row.note ? <div className="small mut">{row.note}</div> : null}
                    </td>
                    <td data-label="Kategori">{row.categoryName ?? <span className="pill p-warn">Tanpa kategori</span>}</td>
                    <td data-label="Tanggal Update">{formatUpdated(row.updatedAt)}{row.updatedBy ? <div className="small mut">{row.updatedBy}</div> : null}</td>
                    <td data-label="Status">{row.active ? <span className="pill p-ok">Aktif</span> : <span className="pill p-bad">Dihapus</span>}</td>
                    <td data-label="Aksi">
                      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                        <Link className="btn sm" href={base + "/" + row.id}>Lihat</Link>
                        {row.canChange && row.active ? <Link className="btn sm" href={base + "/" + row.id + "/edit"}>Edit</Link> : null}
                        {row.canChange && row.active ? <button type="button" className="btn sm danger" onClick={() => setRemoving(row)}>Hapus</button> : null}
                        {row.canChange && !row.active ? <ActionButton className="btn sm" onClick={() => act(row, "restore")}>Pulihkan</ActionButton> : null}
                      </div>
                    </td>
                  </tr>
                ))}
                {!loading && !shown.length ? <tr><td colSpan={6} className="mut">{total ? "Tidak ada data yang cocok dengan filter." : "Belum ada data. Klik Tambah untuk membuat."}</td></tr> : null}
              </tbody>
            </table>
          </div>
          <Pager page={page} pageSize={pageSize} total={total} shown={shown.length} onPage={(next) => { setPage(next); void load(next); }} onPageSize={(next) => { setPageSize(next); setPage(0); void load(0, next); }} />
        </TableShell>
      </section>

      {!isCalculator ? <ChannelCard /> : null}

      {removing ? (
        <div className="modal-bg on"><div className="modal">
          <h2>Hapus {removing.name}?</h2>
          <div className="small mut">Status menjadi Dihapus. Data tetap tersimpan dan bisa dipulihkan dari filter Status Dihapus.</div>
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 14 }}>
            <button type="button" className="btn" onClick={() => setRemoving(null)}>Batal</button>
            <ActionButton className="btn danger" onClick={() => act(removing, "delete")}>Ya, hapus</ActionButton>
          </div>
        </div></div>
      ) : null}
    </div>
  );
}
