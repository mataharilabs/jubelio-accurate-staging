"use client";

import { useEffect, useState } from "react";
import { ActionButton, reported, reportedOk, TableShell } from "@/components/ui/feedback";
import { Pager, usePageSize } from "@/components/ui/pager";
import { api } from "@/lib/api-client";
import { mapSummary, type SkuSyncMap } from "@/lib/products/sku-sync-map";

type Draft = {
  sku: string;
  accurateSku: string;
  accurateItemType: "single" | "group";
  accurateUnitName: string;
  accurateQty: string;
  costSourceSku: string;
  hppUnitMultiplier: string;
  notes: string;
  creating: boolean;
};

function blankDraft(): Draft {
  return {
    sku: "",
    accurateSku: "",
    accurateItemType: "single",
    accurateUnitName: "",
    accurateQty: "1",
    costSourceSku: "",
    hppUnitMultiplier: "1",
    notes: "",
    creating: true,
  };
}

function fromRow(row: SkuSyncMap): Draft {
  return {
    sku: row.sku,
    accurateSku: row.accurateSku,
    accurateItemType: row.accurateItemType,
    accurateUnitName: row.accurateUnitName ?? "",
    accurateQty: String(row.accurateQty),
    costSourceSku: row.costSourceSku ?? "",
    hppUnitMultiplier: String(row.hppUnitMultiplier),
    notes: row.notes,
    creating: false,
  };
}

export function SkuSyncMapView() {
  const [rows, setRows] = useState<SkuSyncMap[]>([]);
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize, pageReady] = usePageSize("sku-sync-map", 25);
  const [total, setTotal] = useState(0);

  async function load(nextPage = page, nextSize = pageSize, nextQ = query) {
    setLoading(true);
    try {
      const result = await api<{ rows: SkuSyncMap[]; total: number; page: number }>(`/api/sku-sync-maps?page=${nextPage}&pageSize=${nextSize}&q=${encodeURIComponent(nextQ)}`);
      setRows(result.rows);
      setTotal(result.total);
      setPage(result.page);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { if (pageReady) load(0, pageSize).catch((error: Error) => setMessage(error.message)); }, [pageReady]); // eslint-disable-line react-hooks/exhaustive-deps

  async function save() {
    if (!draft) return;
    const submitted = draft;
    try {
      await api("/api/sku-sync-maps", {
        method: "POST",
        body: JSON.stringify({
          sku: submitted.sku,
          accurateSku: submitted.accurateSku,
          accurateItemType: submitted.accurateItemType,
          accurateUnitName: submitted.accurateUnitName,
          accurateQty: submitted.accurateQty,
          costSourceSku: submitted.costSourceSku,
          hppUnitMultiplier: submitted.hppUnitMultiplier,
          notes: submitted.notes,
        }),
      });
      setMessage(reportedOk("Mapping SKU disimpan."));
      setDraft((current) => current === submitted ? null : current);
      await load();
    } catch (error) {
      setMessage(reported(error, "Gagal menyimpan mapping SKU."));
    }
  }

  async function remove(sku: string) {
    try {
      await api(`/api/sku-sync-maps?sku=${encodeURIComponent(sku)}`, { method: "DELETE" });
      setMessage(reportedOk("Mapping SKU dihapus. SKU itu kembali ke bawaan 1:1."));
      setDraft((current) => current?.sku === sku ? null : current);
      await load();
    } catch (error) {
      setMessage(reported(error, "Gagal menghapus mapping SKU."));
    }
  }

  return (
    <div>
      <div className="pagehead">
        <div className="desc">Jubelio/Web adalah acuan unit dan isi per SKU. Mapping ini dipakai saat kirim faktur ke Accurate dan saat tarik HPP. 1 pcs SKU Web = SKU Accurate, Tipe (Single/Group), Unit, Qty, Sumber HPP, Rasio HPP.</div>
      </div>
      <div className="note" style={{ marginBottom: 12 }}>
        Contoh: 1 pcs MRI001002L = MRI001002L, Single, Box, qty 1, sumber HPP MRI001002L, rasio HPP 3.
        Group Bagus tetap dikirim sebagai SKU Group; HPP diambil dari SKU induk Persediaan.
      </div>
      {message ? <div className="note" style={{ marginBottom: 12 }}>{message}</div> : null}
      <div className="filterbar">
        <div className="f">
          <label>Cari SKU</label>
          <input value={query} placeholder="SKU Web, SKU Accurate, atau sumber HPP" onChange={(event) => { setQuery(event.target.value); }} onKeyDown={(event) => { if (event.key === "Enter") { setPage(0); load(0, pageSize, query).catch((error: Error) => setMessage(error.message)); } }} />
        </div>
        <button className="btn pri sm" onClick={() => setDraft(blankDraft())}>+ Mapping SKU</button>
      </div>
      {draft ? (
        <div className="card" style={{ marginBottom: 12 }}>
          <h3>{draft.creating ? "Mapping SKU baru" : `Ubah mapping ${draft.sku}`}</h3>
          <div className="filterbar">
            <div className="f"><label>SKU Web</label><input value={draft.sku} disabled={!draft.creating} onChange={(event) => setDraft({ ...draft, sku: event.target.value })} /></div>
            <div className="f"><label>SKU Accurate</label><input value={draft.accurateSku} placeholder="Sama dengan SKU Web jika kosong" onChange={(event) => setDraft({ ...draft, accurateSku: event.target.value })} /></div>
            <div className="f"><label>Tipe</label>
              <select value={draft.accurateItemType} onChange={(event) => setDraft({ ...draft, accurateItemType: event.target.value as "single" | "group" })}>
                <option value="single">Single</option>
                <option value="group">Group</option>
              </select>
            </div>
            <div className="f"><label>Unit</label><input value={draft.accurateUnitName} placeholder="Kosong = unit dasar Accurate" onChange={(event) => setDraft({ ...draft, accurateUnitName: event.target.value })} /></div>
            <div className="f"><label>Qty</label><input value={draft.accurateQty} onChange={(event) => setDraft({ ...draft, accurateQty: event.target.value })} /></div>
            <div className="f"><label>Sumber HPP</label><input value={draft.costSourceSku} placeholder="Kosong = SKU Accurate" onChange={(event) => setDraft({ ...draft, costSourceSku: event.target.value })} /></div>
            <div className="f"><label>Rasio HPP</label><input value={draft.hppUnitMultiplier} onChange={(event) => setDraft({ ...draft, hppUnitMultiplier: event.target.value })} /></div>
            <div className="f"><label>Catatan</label><input value={draft.notes} onChange={(event) => setDraft({ ...draft, notes: event.target.value })} /></div>
          </div>
          <div className="filters">
            <ActionButton className="btn pri sm" onClick={() => save()}>Simpan</ActionButton>
            <button className="btn sm" onClick={() => setDraft(null)}>Batal</button>
          </div>
        </div>
      ) : null}
      <TableShell loading={loading} className="card">
        <table className="cards">
          <thead>
            <tr>
              <th>SKU Web</th>
              <th>SKU Accurate</th>
              <th>Tipe</th>
              <th>Unit</th>
              <th>Qty</th>
              <th>Sumber HPP</th>
              <th>Rasio HPP</th>
              <th>Arti mapping</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.sku}>
                <td data-label="SKU Web">{row.sku}</td>
                <td data-label="SKU Accurate">{row.accurateSku}</td>
                <td data-label="Tipe">{row.accurateItemType === "group" ? "Group" : "Single"}</td>
                <td data-label="Unit">{row.accurateUnitName || "Unit dasar"}</td>
                <td data-label="Qty">{row.accurateQty}</td>
                <td data-label="Sumber HPP">{row.costSourceSku || row.accurateSku}</td>
                <td data-label="Rasio HPP">{row.hppUnitMultiplier}</td>
                <td data-label="Arti mapping" className="small">{mapSummary(row)}</td>
                <td>
                  <button className="btn sm" onClick={() => setDraft(fromRow(row))}>Ubah</button>
                  {" "}
                  <ActionButton className="btn sm" onClick={() => remove(row.sku)}>Hapus</ActionButton>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <Pager page={page} pageSize={pageSize} total={total} shown={rows.length} onPage={(next) => { setPage(next); load(next).catch((error: Error) => setMessage(error.message)); }} onPageSize={(next) => { setPageSize(next); setPage(0); load(0, next).catch((error: Error) => setMessage(error.message)); }} />
      </TableShell>
    </div>
  );
}
