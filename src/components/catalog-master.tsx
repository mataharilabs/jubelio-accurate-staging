"use client";

import { useEffect, useState } from "react";
import { ActionButton, reported, reportedOk, Spinner, TableShell } from "@/components/ui/feedback";
import { Pager, usePageSize } from "@/components/ui/pager";
import { api } from "@/lib/api-client";
import { canMaintainMaster } from "@/lib/auth/permissions";
import { missingFeeLabel } from "@/lib/calculator/category-fees";
import { formatNumber, numId, rp } from "@/lib/format";

/**
 * Menu Kategori and menu Brand (AJ-33): Tambah button, a filter card, a results card,
 * Lihat / Ubah / Hapus per row. Lihat is a detail pop-up, Tambah and Ubah are a form pop-up,
 * Hapus asks for the target first when products still use the item.
 */

type Kind = "kategori" | "merek";
type FeeRow = { channel: string; adminPct: number; paymentPct: number; servicePct: number; fixedPerOrder: number };
type Item = {
  id: string;
  name: string;
  active: boolean;
  code?: string;
  note?: string;
  updatedAt?: string | null;
  updatedBy?: string | null;
  productCount: number;
  activeProductCount: number;
  fees?: FeeRow[];
  feesMissingChannels?: string[];
  archivedFees?: FeeRow[];
};
type Overview = { rows: Item[]; feesTableMissing: boolean; feeChannels: string[] };
type FeeField = { channel: string; admin: string; payment: string; service: string; fixed: string };
type FormState = { id: string | null; name: string; code: string; note: string; fees: FeeField[]; copyFrom: string };

const WIB = "Asia/Jakarta";

function formatUpdated(iso?: string | null): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("id-ID", { timeZone: WIB, day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(date) + " WIB";
}

function blankFees(channels: readonly string[]): FeeField[] {
  return channels.map((channel) => ({ channel, admin: "", payment: "", service: "", fixed: "" }));
}

function feeFields(channels: readonly string[], fees: readonly FeeRow[] | undefined, missing: readonly string[] = []): FeeField[] {
  const byName = new Map((fees ?? []).map((fee) => [fee.channel, fee]));
  return channels.map((channel) => {
    const fee = byName.get(channel);
    if (!fee || missing.includes(channel)) return { channel: channel as string, admin: "", payment: "", service: "", fixed: "" };
    return { channel: channel as string, admin: String(fee.adminPct), payment: String(fee.paymentPct), service: String(fee.servicePct), fixed: String(fee.fixedPerOrder) };
  });
}

function Detail({ label, children }: { label: string; children: React.ReactNode }) {
  return <div><span className="mut">{label}: </span>{children}</div>;
}

export function CatalogEditor({ kind, title }: { kind: Kind; title: string }) {
  const isCategory = kind === "kategori";
  const noun = title.toLowerCase();
  const [data, setData] = useState<Overview>({ rows: [], feesTableMissing: false, feeChannels: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [canEdit, setCanEdit] = useState(false);
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<"active" | "deleted" | "all">("active");
  const [viewing, setViewing] = useState<Item | null>(null);
  const [form, setForm] = useState<FormState | null>(null);
  const [removing, setRemoving] = useState<Item | null>(null);
  const [replaceId, setReplaceId] = useState("");
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize, pageReady] = usePageSize("catalog-" + kind, 25);
  const [total, setTotal] = useState(0);
  const [copyChoices, setCopyChoices] = useState<Item[]>([]);

  async function load(nextPage = page, nextSize = pageSize, nextQ = q, nextStatus = status) {
    setLoading(true);
    try {
      const params = new URLSearchParams({ overview: "1", page: String(nextPage), pageSize: String(nextSize), q: nextQ, status: nextStatus });
      const result = await api<Overview & { total: number; page: number }>("/api/catalog/" + kind + "?" + params.toString());
      setData(result);
      setTotal(result.total ?? result.rows.length);
      setPage(result.page ?? nextPage);
      setError(null);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    api<{ role?: string; permissions?: string[] }>("/api/auth/me")
      .then((me) => setCanEdit(canMaintainMaster(me.role ?? "", me.permissions ?? [], "products.manage")))
      .catch(() => setCanEdit(false));
    if (!pageReady) return;
    load(0, pageSize).catch((err: Error) => setError(err.message));
    api<{ id: string; name: string; active: boolean }[]>("/api/catalog/" + kind).then((result) => setCopyChoices(result.filter((row) => row.active).map((row) => ({ ...row, productCount: 0, activeProductCount: 0 })))).catch(() => setCopyChoices([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, pageReady]);

  function openCreate() {
    setForm({ id: null, name: "", code: "", note: "", fees: blankFees(data.feeChannels), copyFrom: "" });
  }

  function openEdit(row: Item) {
    setForm({ id: row.id, name: row.name, code: row.code ?? "", note: row.note ?? "", fees: feeFields(data.feeChannels, row.fees, row.feesMissingChannels), copyFrom: "" });
  }

  function setFee(index: number, field: keyof Omit<FeeField, "channel">, value: string) {
    setForm((current) => current ? { ...current, fees: current.fees.map((fee, at) => at === index ? { ...fee, [field]: value } : fee) } : current);
  }

  function copyFees(sourceId: string) {
    const source = copyChoices.find((row) => row.id === sourceId) ?? data.rows.find((row) => row.id === sourceId);
    setForm((current) => current ? { ...current, copyFrom: sourceId, fees: source ? feeFields(data.feeChannels, source.fees, source.feesMissingChannels).map((copied, at) => source.feesMissingChannels?.includes(copied.channel) ? current.fees[at] ?? copied : copied) : current.fees } : current);
  }

  async function save() {
    if (!form) return;
    const body = {
      action: "save",
      id: form.id,
      name: form.name,
      code: form.code,
      note: form.note,
      fees: isCategory ? form.fees.map((fee) => ({ channel: fee.channel, adminPct: fee.admin, paymentPct: fee.payment, servicePct: fee.service, fixedPerOrder: fee.fixed })) : undefined,
    };
    try {
      await api("/api/catalog/" + kind, { method: "POST", body: JSON.stringify(body) });
      reportedOk(title + " disimpan.");
      setForm(null);
      await load();
    } catch (err) {
      reported(err, "Gagal menyimpan " + noun + ".");
    }
  }

  async function remove() {
    if (!removing) return;
    try {
      const result = await api<{ moved: number; replacement: string | null }>("/api/catalog/" + kind, { method: "POST", body: JSON.stringify({ action: "delete", id: removing.id, replacementId: replaceId || null }) });
      reportedOk(title + " dihapus." + (result.moved ? " " + numId(result.moved) + " produk dipindah ke " + (result.replacement ?? "pengganti") + "." : ""));
      setRemoving(null);
      setViewing(null);
      await load();
    } catch (err) {
      reported(err, "Gagal menghapus " + noun + ".");
    }
  }

  async function restore(row: Item) {
    try {
      await api("/api/catalog/" + kind, { method: "POST", body: JSON.stringify({ action: "restore", id: row.id }) });
      reportedOk(title + " dipulihkan.");
      await load();
    } catch (err) {
      reported(err, "Gagal memulihkan " + noun + ".");
    }
  }

  const targets = removing ? copyChoices.filter((row) => row.active && row.id !== removing.id) : [];

  return (
    <div>
      <div className="pagehead">
        <div className="desc">Kelola {noun} produk. Menghapus {noun} yang masih dipakai produk wajib memilih {noun} pengganti.</div>
        <div className="actions">{canEdit ? <button type="button" className="btn pri" onClick={openCreate}>Tambah</button> : null}</div>
      </div>
      {error ? <div className="warnbox">{error}</div> : null}
      {isCategory && data.feesTableMissing ? <div className="warnbox">Tabel biaya platform kategori belum dibuat (supabase/migrations/0036_aj32_category_fees.sql). Biaya belum bisa ditampilkan atau disimpan.</div> : null}

      <section className="card">
        <div className="filters">
          <div className="f grow"><label htmlFor={"catalog-q-" + kind}>Nama {noun}</label><input id={"catalog-q-" + kind} value={q} placeholder={"Cari nama " + noun} onChange={(event) => { setQ(event.target.value); }} onKeyDown={(event) => { if (event.key === "Enter") { setPage(0); load(0, pageSize, q, status).catch((err: Error) => setError(err.message)); } }} /></div>
          <div className="f"><label>&nbsp;</label><button type="button" className="btn" onClick={() => { setPage(0); load(0, pageSize, q, status).catch((err: Error) => setError(err.message)); }}>Cari</button></div>
          <div className="f"><label htmlFor={"catalog-status-" + kind}>Status</label>
            <select id={"catalog-status-" + kind} value={status} onChange={(event) => { const next = event.target.value as "active" | "deleted" | "all"; setStatus(next); setPage(0); load(0, pageSize, q, next).catch((err: Error) => setError(err.message)); }}>
              <option value="active">Aktif</option>
              <option value="deleted">Dihapus</option>
              <option value="all">Semua</option>
            </select>
          </div>
        </div>
      </section>

      <section className="card">
        <TableShell loading={loading}>
          <div className="tscroll">
            <table className="cards">
              <thead><tr><th>Nama</th>{isCategory ? null : <th>Kode</th>}<th>Keterangan</th><th>Tanggal update</th><th>Status</th><th>Aksi</th></tr></thead>
              <tbody>
                {data.rows.map((row) => (
                  <tr key={row.id} className={row.active ? "" : "deleted"}>
                    <td data-label="Nama"><b>{row.name}</b>{isCategory && row.active && row.feesMissingChannels?.length && !data.feesTableMissing ? <div className="small mut" title={"Biaya platform channel ini belum diisi, jadi margin channel ini tidak dihitung. Channel lain tetap dihitung."}>{missingFeeLabel(row.feesMissingChannels, data.feeChannels.length)}</div> : null}</td>
                    {isCategory ? null : <td data-label="Kode">{row.code || "—"}</td>}
                    <td data-label="Keterangan">{row.note || "—"}</td>
                    <td data-label="Tanggal update">{formatUpdated(row.updatedAt)}{row.updatedBy ? <div className="small mut">{row.updatedBy}</div> : null}</td>
                    <td data-label="Status">{row.active ? <span className="pill p-ok">Aktif</span> : <span className="pill p-bad">Dihapus</span>}</td>
                    <td data-label="Aksi">
                      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                        <button type="button" className="btn sm" onClick={() => setViewing(row)}>Lihat</button>
                        {canEdit && row.active ? <button type="button" className="btn sm" onClick={() => openEdit(row)}>Ubah</button> : null}
                        {canEdit && row.active ? <button type="button" className="btn sm danger" onClick={() => { setRemoving(row); setReplaceId(""); }}>Hapus</button> : null}
                        {canEdit && !row.active ? <ActionButton className="btn sm" onClick={() => restore(row)}>Pulihkan</ActionButton> : null}
                      </div>
                    </td>
                  </tr>
                ))}
                {!loading && !data.rows.length ? <tr><td colSpan={isCategory ? 5 : 6} className="mut">Tidak ada {noun} yang cocok.</td></tr> : null}
              </tbody>
            </table>
          </div>
          <Pager page={page} pageSize={pageSize} total={total} shown={data.rows.length} onPage={(next) => { setPage(next); load(next).catch((err: Error) => setError(err.message)); }} onPageSize={(next) => { setPageSize(next); setPage(0); load(0, next).catch((err: Error) => setError(err.message)); }} />
        </TableShell>
      </section>

      {viewing ? (
        <div className="modal-bg on" onClick={(event) => { if (event.target === event.currentTarget) setViewing(null); }}><div className="modal" style={{ width: isCategory ? 760 : 560 }}>
          <h2>Detail {noun}</h2>
          <div className="small mut">{viewing.name}</div>
          <div className="grid g2 mt">
            <Detail label="Nama">{viewing.name}</Detail>
            {isCategory ? null : <Detail label="Kode">{viewing.code || "—"}</Detail>}
            <Detail label="Keterangan">{viewing.note || "—"}</Detail>
            <Detail label="Tanggal update">{formatUpdated(viewing.updatedAt)}</Detail>
            <Detail label="Status">{viewing.active ? "Aktif" : "Dihapus"}</Detail>
            <Detail label="Jumlah produk yang memakai"><b>{numId(viewing.productCount)}</b>{viewing.activeProductCount !== viewing.productCount ? " (" + numId(viewing.activeProductCount) + " aktif)" : ""}</Detail>
          </div>
          {isCategory ? (
            <>
              <h3 className="mt">Biaya platform</h3>
              {viewing.feesMissingChannels?.length ? <div className="note">{missingFeeLabel(viewing.feesMissingChannels, data.feeChannels.length)}. Margin channel yang belum diisi tidak dihitung; channel lain tetap dihitung. Isi lewat Ubah.</div> : null}
              <div className="tscroll"><table className="small"><thead><tr><th>Channel</th><th className="n">Admin (%)</th><th className="n">Pembayaran (%)</th><th className="n">Layanan (%)</th><th className="n">Tetap (Rp/pesanan)</th></tr></thead><tbody>
                {data.feeChannels.map((channel) => {
                  const fee = (viewing.fees ?? []).find((row) => row.channel === channel);
                  return (
                    <tr key={channel}>
                      <td>{channel}</td>
                      {fee ? <><td className="n">{formatNumber(fee.adminPct, 2)}</td><td className="n">{formatNumber(fee.paymentPct, 2)}</td><td className="n">{formatNumber(fee.servicePct, 2)}</td><td className="n">{rp(fee.fixedPerOrder)}</td></> : <td colSpan={4} className="mut">Belum diisi</td>}
                    </tr>
                  );
                })}
              </tbody></table></div>
              {viewing.archivedFees?.length ? (
                <>
                  <h3 className="mt">Channel yang sudah dihapus</h3>
                  <p className="mut small">Biayanya tetap tersimpan. Channel ini tidak lagi dipakai di Price List dan Calculator; jika channel dipulihkan, biaya ini kembali dipakai.</p>
                  <div className="tscroll"><table className="small"><thead><tr><th>Channel</th><th className="n">Admin (%)</th><th className="n">Pembayaran (%)</th><th className="n">Layanan (%)</th><th className="n">Tetap (Rp/pesanan)</th></tr></thead><tbody>
                    {viewing.archivedFees.map((fee) => (
                      <tr key={fee.channel}><td>{fee.channel}</td><td className="n">{formatNumber(fee.adminPct, 2)}</td><td className="n">{formatNumber(fee.paymentPct, 2)}</td><td className="n">{formatNumber(fee.servicePct, 2)}</td><td className="n">{rp(fee.fixedPerOrder)}</td></tr>
                    ))}
                  </tbody></table></div>
                </>
              ) : null}
            </>
          ) : null}
          <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 14 }}><button type="button" className="btn" onClick={() => setViewing(null)}>Tutup</button></div>
        </div></div>
      ) : null}

      {form ? (
        <div className="modal-bg on"><div className="modal" style={{ width: isCategory ? 820 : 520 }}>
          <h2>{form.id ? "Ubah" : "Tambah"} {noun}</h2>
          <div className="f mt"><label htmlFor="catalog-name">Nama {noun}</label><input id="catalog-name" value={form.name} maxLength={120} onChange={(event) => setForm({ ...form, name: event.target.value })} /></div>
          {isCategory ? null : <div className="f mt"><label htmlFor="catalog-code">Kode</label><input id="catalog-code" value={form.code} maxLength={60} onChange={(event) => setForm({ ...form, code: event.target.value })} /></div>}
          <div className="f mt"><label htmlFor="catalog-note">Keterangan</label><textarea id="catalog-note" rows={3} maxLength={500} value={form.note} onChange={(event) => setForm({ ...form, note: event.target.value })} /></div>
          {isCategory ? (
            <>
              <div className="th3 mt">
                <b>Biaya platform per channel</b>
                <span style={{ flex: 1 }} />
                <select aria-label="Salin dari kategori" value={form.copyFrom} onChange={(event) => copyFees(event.target.value)}>
                  <option value="">Salin dari kategori…</option>
                  {copyChoices.filter((row) => row.active && row.id !== form.id).map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
                </select>
              </div>
              <p className="small mut">Persen dihitung dari Gross Revenue Seller (nilai pembelian − porsi voucher ditanggung penjual). Tetap adalah rupiah sekali per pesanan. Kosongkan keempat kolom jika biaya channel itu belum ada datanya: channel tersebut ditandai Belum diisi dan margin-nya tidak dihitung (tidak disimpan sebagai 0). Ketik 0 jika memang tanpa biaya. Channel yang sudah terisi tidak bisa dikosongkan lagi.</p>
              <div className="tscroll"><table className="small"><thead><tr><th>Channel</th><th>Admin (%)</th><th>Pembayaran (%)</th><th>Layanan (%)</th><th>Tetap (Rp)</th></tr></thead><tbody>
                {form.fees.map((fee, index) => (
                  <tr key={fee.channel}>
                    <td>{fee.channel}{!fee.admin.trim() && !fee.payment.trim() && !fee.service.trim() && !fee.fixed.trim() ? <div className="small mut">Belum diisi</div> : null}</td>
                    <td><input aria-label={fee.channel + " admin"} type="number" min="0" max="100" step="0.01" value={fee.admin} onChange={(event) => setFee(index, "admin", event.target.value)} /></td>
                    <td><input aria-label={fee.channel + " pembayaran"} type="number" min="0" max="100" step="0.01" value={fee.payment} onChange={(event) => setFee(index, "payment", event.target.value)} /></td>
                    <td><input aria-label={fee.channel + " layanan"} type="number" min="0" max="100" step="0.01" value={fee.service} onChange={(event) => setFee(index, "service", event.target.value)} /></td>
                    <td><input aria-label={fee.channel + " tetap"} type="number" min="0" step="1" value={fee.fixed} onChange={(event) => setFee(index, "fixed", event.target.value)} /></td>
                  </tr>
                ))}
              </tbody></table></div>
            </>
          ) : null}
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 14 }}>
            <button type="button" className="btn" onClick={() => setForm(null)}>Batal</button>
            <ActionButton className="btn pri" disabled={!form.name.trim()} onClick={save}>Simpan</ActionButton>
          </div>
        </div></div>
      ) : null}

      {removing ? (
        <div className="modal-bg on"><div className="modal">
          <h2>Hapus {noun} {removing.name}?</h2>
          {removing.productCount > 0 ? (
            <>
              <div className="warnbox"><b>{numId(removing.productCount)} produk</b> masih memakai {noun} ini. Pilih {noun} pengganti: semua produk tersebut dipindahkan ke sana, lalu {noun} ini dihapus.</div>
              <div className="f mt"><label htmlFor="catalog-replace">{title} pengganti</label>
                <select id="catalog-replace" value={replaceId} onChange={(event) => setReplaceId(event.target.value)}>
                  <option value="">Pilih {noun} pengganti…</option>
                  {targets.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
                </select>
              </div>
              {!targets.length ? <div className="small mut mt">Belum ada {noun} lain. Tambah dulu {noun} pengganti.</div> : null}
            </>
          ) : (
            <div className="small mut">Tidak ada produk yang memakai {noun} ini. Data dihapus dari daftar aktif dan bisa dipulihkan dari filter Status Dihapus.</div>
          )}
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 14 }}>
            <button type="button" className="btn" onClick={() => setRemoving(null)}>Batal</button>
            <ActionButton className="btn danger" disabled={removing.productCount > 0 && !replaceId} onClick={remove}>{removing.productCount > 0 ? "Pindahkan produk dan hapus" : "Ya, hapus"}</ActionButton>
          </div>
        </div></div>
      ) : null}
      {loading && !data.rows.length ? <div className="small mut"><Spinner /> Memuat…</div> : null}
    </div>
  );
}
