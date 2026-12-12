"use client";

import { useEffect, useState } from "react";
import { ActionButton, reported, reportedOk, TableShell } from "@/components/ui/feedback";
import { api } from "@/lib/api-client";
import type { SalesChannel } from "@/lib/price-lists/model";

type Channel = SalesChannel & { usage: number };
type FormState = { id: string | null; name: string; note: string; hasPlatformFee: boolean };

/** Card Daftar Channel (master channel penjualan): Tambah, Edit, Hapus, Up/Down. */
export function ChannelCard() {
  const [channels, setChannels] = useState<Channel[]>([]);
  const [canEdit, setCanEdit] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showDeleted, setShowDeleted] = useState(false);
  const [form, setForm] = useState<FormState | null>(null);
  const [removing, setRemoving] = useState<Channel | null>(null);

  async function load() {
    setLoading(true);
    try {
      const result = await api<{ channels: Channel[]; canEdit: boolean }>("/api/sales-channels");
      setChannels(result.channels);
      setCanEdit(result.canEdit);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Gagal memuat channel.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function post(body: Record<string, unknown>, ok: string, failText: string): Promise<boolean> {
    try {
      await api("/api/sales-channels", { method: "POST", body: JSON.stringify(body) });
      if (ok) reportedOk(ok);
      await load();
      return true;
    } catch (err) {
      reported(err, failText);
      return false;
    }
  }

  const active = channels.filter((channel) => channel.active);
  const shown = showDeleted ? channels : active;

  return (
    <section className="card">
      <div className="th3">
        <b>Daftar Channel</b>
        <span style={{ flex: 1 }} />
        <label className="small" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          <input type="checkbox" checked={showDeleted} onChange={(event) => setShowDeleted(event.target.checked)} /> Tampilkan yang dihapus
        </label>
        {canEdit ? <button type="button" className="btn pri" onClick={() => setForm({ id: null, name: "", note: "", hasPlatformFee: false })}>Tambah</button> : null}
      </div>
      <p className="small mut">Urutan di sini = urutan prioritas channel di Price List dan Calculator. Channel bertanda Ada biaya platform memakai biaya dari kategori (menu Kategori).</p>
      {error ? <div className="warnbox">{error}</div> : null}
      <TableShell loading={loading}>
        <div className="tscroll">
          <table className="cards">
            <thead><tr><th className="n">No</th><th>Nama</th><th>Keterangan</th><th>Biaya platform</th><th>Dipakai</th><th>Aksi</th></tr></thead>
            <tbody>
              {shown.map((channel) => {
                const index = active.findIndex((item) => item.id === channel.id);
                return (
                  <tr key={channel.id} className={channel.active ? "" : "deleted"}>
                    <td className="n" data-label="No">{channel.active ? index + 1 : "—"}</td>
                    <td data-label="Nama"><b>{channel.name}</b>{channel.active ? null : <div><span className="pill p-bad">Dihapus</span></div>}</td>
                    <td data-label="Keterangan">{channel.note || "—"}</td>
                    <td data-label="Biaya platform">{channel.hasPlatformFee ? <span className="pill p-ok">Ada</span> : <span className="pill p-gray">Tidak ada</span>}</td>
                    <td data-label="Dipakai">{channel.usage ? channel.usage + " data" : "—"}</td>
                    <td data-label="Aksi">
                      {canEdit ? (
                        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                          {channel.active ? (
                            <>
                              <ActionButton className="btn sm" title="Naikkan prioritas" disabled={index <= 0} onClick={() => post({ action: "move", id: channel.id, direction: "up" }, "", "Gagal mengubah urutan.")}>↑</ActionButton>
                              <ActionButton className="btn sm" title="Turunkan prioritas" disabled={index < 0 || index >= active.length - 1} onClick={() => post({ action: "move", id: channel.id, direction: "down" }, "", "Gagal mengubah urutan.")}>↓</ActionButton>
                              <button type="button" className="btn sm" onClick={() => setForm({ id: channel.id, name: channel.name, note: channel.note, hasPlatformFee: channel.hasPlatformFee })}>Edit</button>
                              <button type="button" className="btn sm danger" onClick={() => setRemoving(channel)}>Hapus</button>
                            </>
                          ) : (
                            <ActionButton className="btn sm" onClick={() => post({ action: "restore", id: channel.id }, "Channel dipulihkan.", "Gagal memulihkan channel.")}>Pulihkan</ActionButton>
                          )}
                        </div>
                      ) : <span className="mut">—</span>}
                    </td>
                  </tr>
                );
              })}
              {!loading && !shown.length ? <tr><td colSpan={6} className="mut">Belum ada channel.</td></tr> : null}
            </tbody>
          </table>
        </div>
      </TableShell>

      {form ? (
        <div className="modal-bg on"><div className="modal">
          <h2>{form.id ? "Edit" : "Tambah"} channel penjualan</h2>
          <div className="f mt"><label htmlFor="channel-name">Nama</label><input id="channel-name" maxLength={80} value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} /></div>
          <div className="f mt"><label htmlFor="channel-note">Keterangan</label><textarea id="channel-note" rows={3} maxLength={500} value={form.note} onChange={(event) => setForm({ ...form, note: event.target.value })} /></div>
          <label className="small mt" style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <input type="checkbox" checked={form.hasPlatformFee} onChange={(event) => setForm({ ...form, hasPlatformFee: event.target.checked })} /> Ada biaya platform (diisi per kategori di menu Kategori)
          </label>
          {form.hasPlatformFee ? <div className="note mt">Setelah disimpan, setiap kategori perlu mengisi biaya channel ini. Sampai diisi, margin channel ini tampil &ldquo;Biaya platform belum diisi&rdquo; (channel lain tetap dihitung).</div> : null}
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 14 }}>
            <button type="button" className="btn" onClick={() => setForm(null)}>Batal</button>
            <ActionButton className="btn pri" disabled={!form.name.trim()} onClick={async () => { if (await post({ action: "save", ...form }, "Channel disimpan.", "Gagal menyimpan channel.")) setForm(null); }}>Simpan</ActionButton>
          </div>
        </div></div>
      ) : null}

      {removing ? (
        <div className="modal-bg on"><div className="modal">
          <h2>Hapus channel {removing.name}?</h2>
          {removing.usage > 0
            ? <div className="warnbox">Channel ini sudah dipakai (dicentang Dijual) di <b>{removing.usage}</b> data Price List / Calculator. Isian mereka tetap tersimpan, tetapi channel ini tidak lagi tampil dan tidak dihitung.</div>
            : <div className="small mut">Belum ada Price List / Calculator yang memakai channel ini.</div>}
          <div className="small mut mt">Status menjadi Dihapus dan bisa dipulihkan lewat Tampilkan yang dihapus. Hanya memengaruhi Price List dan Calculator: biaya platform di kategori, Dashboard, profit pesanan, dan Settlement tidak berubah.</div>
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 14 }}>
            <button type="button" className="btn" onClick={() => setRemoving(null)}>Batal</button>
            <ActionButton className="btn danger" onClick={async () => { if (await post({ action: "delete", id: removing.id }, "Channel dihapus.", "Gagal menghapus channel.")) setRemoving(null); }}>{removing.usage > 0 ? "Tetap hapus" : "Ya, hapus"}</ActionButton>
          </div>
        </div></div>
      ) : null}
    </section>
  );
}
