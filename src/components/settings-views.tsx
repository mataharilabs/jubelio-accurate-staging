"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ActionButton, reported, reportedOk, TableShell } from "@/components/ui/feedback";
import { Pager, usePageSize } from "@/components/ui/pager";
import { defaultLast30Days } from "@/lib/list-page";
import { validDatabaseId } from "@/lib/accurate/database-id";
import { api, track } from "@/lib/api-client";
import { hasPermission } from "@/lib/auth/permissions";
import { splitWeights, weightTotalError } from "@/lib/domain/bundle-weight";
import { chunkDateRange, formatDayRange } from "@/lib/domain/pull-range";
import { isBundlePending, isMappingPending } from "@/lib/domain/phase3";
import type { AppSettings, BundleAffectedOrders, BundleDefinition, BundlePlaceholder, ChannelMapRow, CityMapRow, ProvinceMapRow, ReviewItem } from "@/lib/db/types";
import { geoSaveItems, recommendationOf, type GeoPair } from "@/lib/region/pairs";
import { geoOrdersHref } from "@/lib/region/order-link";
import { citiesInProvince, OFFICIAL_CITIES, OFFICIAL_PROVINCES, suggestCity, suggestProvince, type NameSuggestion } from "@/lib/region/names";

type AccurateInfo = {
  settings: AppSettings;
  accurate: {
    configured: boolean;
    connected: boolean;
    missing: string[];
    redirectUri: string;
    userEmail: string | null;
    salesPush?: boolean;
    scope?: string | null;
    missingCustomerScopes?: string[];
  };
};

function DatabaseField({ connected, value, onChange, highlighted = false }: { connected: boolean; value: string; onChange: (next: string) => void; highlighted?: boolean }) {
  const highlightStyle = highlighted ? { boxShadow: "0 0 0 2px #818cf8", background: "#eef0ff" } : undefined;
  const [databases, setDatabases] = useState<{ id: string; alias: string }[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [manual, setManual] = useState(false);
  useEffect(() => {
    if (!connected) return;
    api<{ databases: { id: string; alias: string }[] }>("/api/accurate/databases")
      .then((result) => setDatabases(result.databases))
      .catch(() => setFailed(true));
  }, [connected]);
  const options = databases ?? [];
  const known = options.some((row) => row.id === value);
  const useList = connected && !failed && !manual && options.length > 0;
  return (
    <div className="f mt">
      <label>Database Accurate</label>
      {useList ? (
        <select value={value} onChange={(event) => onChange(event.target.value)} style={highlightStyle}>
          <option value="">Pilih database</option>
          {!known && value ? <option value={value}>{value}</option> : null}
          {options.map((row) => <option key={row.id} value={row.id}>{row.alias ? `${row.alias} · ${row.id}` : row.id}</option>)}
        </select>
      ) : (
        <input value={value} placeholder="ID database" onChange={(event) => onChange(event.target.value)} style={highlightStyle} />
      )}
      {failed ? <div className="small mut">Daftar database tidak bisa dimuat. Isi ID secara manual.</div> : null}
      {connected && options.length ? <button type="button" className="btn sm" onClick={() => setManual((current) => !current)}>{manual || !useList ? "Pilih dari daftar" : "Isi manual"}</button> : null}
    </div>
  );
}

function regionSuggestion(row: ReviewItem, provinces: ProvinceMapRow[], cities: CityMapRow[]): NameSuggestion | null {
  if (row.kind === "province") return suggestProvince(row.detail.province || row.rawKey, provinces);
  if (row.kind === "city") return suggestCity(row.detail.province ?? "", row.detail.city || row.rawKey, provinces, cities);
  return null;
}

function regionLabel(row: ReviewItem): string {
  if (row.kind === "province") return row.detail.province || row.rawKey;
  if (row.kind === "city") {
    const raw = row.detail.province || "?";
    const official = row.detail.provinceOfficial;
    const province = official && official !== raw ? `${raw} (${official})` : raw;
    return `${province} / ${row.detail.city || row.rawKey}`;
  }
  return row.rawKey;
}

type GeoDraft = { provinceOfficial: string; cityOfficial: string };
type GeoFailure = { key: string; label: string; error: string };
type GeoBulkResult = { saved: number; savedKeys: string[]; failed: GeoFailure[] };

function SelectAllBox({ checked, indeterminate, disabled, onChange, label }: { checked: boolean; indeterminate: boolean; disabled?: boolean; onChange: () => void; label: string }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminate;
  }, [indeterminate]);
  return <input ref={ref} type="checkbox" checked={checked} disabled={disabled} aria-label={label} onChange={onChange} />;
}

type GeoRow = GeoPair & { orders?: number | null };

function GeoMapping() {
  const [rows, setRows] = useState<GeoRow[]>([]);
  const [pending, setPending] = useState(0);
  const [countsReady, setCountsReady] = useState(true);
  const [canViewOrders, setCanViewOrders] = useState(false);
  const [mapFilter, setMapFilter] = useState<"belum" | "sudah" | "semua">("belum");
  const [q, setQ] = useState("");
  const [loading, setLoading] = useState(true);
  const [edits, setEdits] = useState<Record<string, GeoDraft>>({});
  const [checked, setChecked] = useState<Set<string>>(() => new Set());
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState({ provinceRaw: "", cityRaw: "", provinceOfficial: "", cityOfficial: "" });
  const [message, setMessage] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [failures, setFailures] = useState<GeoFailure[]>([]);
  const [saving, setSaving] = useState(false);
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize, pageReady] = usePageSize("geo-map", 25);
  const [total, setTotal] = useState(0);
  const initialRange = defaultLast30Days();
  const [from, setFrom] = useState(initialRange.from);
  const [to, setTo] = useState(initialRange.to);
  const [allPeriod, setAllPeriod] = useState(false);

  async function refresh(nextPage = page, nextSize = pageSize) {
    setLoading(true);
    try {
      const params = new URLSearchParams({ page: String(nextPage), pageSize: String(nextSize), q, filter: mapFilter });
      if (allPeriod) params.set("period", "all");
      else { params.set("from", from); params.set("to", to); }
      const result = await api<{ rows: GeoRow[]; pending: number; total: number; page: number; countsReady?: boolean }>("/api/mappings/geo?" + params.toString());
      setRows(result.rows);
      setPending(result.pending);
      setTotal(result.total ?? result.rows.length);
      setPage(result.page ?? nextPage);
      setCountsReady(result.countsReady !== false);
      setMapFilter((current) => current === "belum" && result.pending === 0 ? "semua" : current);
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => { if (pageReady) refresh(0, pageSize).catch((error: Error) => setMessage(error.message)); }, [pageReady, mapFilter, allPeriod]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    api<{ permissions?: string[] }>("/api/auth/me")
      .then((me) => setCanViewOrders(hasPermission(me.permissions ?? [], "orders.view")))
      .catch(() => setCanViewOrders(false));
  }, []);
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 4200);
    return () => window.clearTimeout(timer);
  }, [toast]);
  useEffect(() => {
    if (!Object.keys(edits).length) return;
    const onLeave = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onLeave);
    return () => window.removeEventListener("beforeunload", onLeave);
  }, [edits]);

  const shown = rows;
  const safePage = page;
  const dateText = (value?: string | null) => value ? new Date(value).toLocaleString("id-ID", { timeZone: "Asia/Jakarta" }) : "—";
  const draftOf = (row: GeoPair): GeoDraft => edits[row.key] ?? {
    provinceOfficial: row.provinceOfficial || row.provinceSuggestion,
    cityOfficial: row.cityRaw ? (row.cityOfficial || row.citySuggestion) : "",
  };
  // A merged row saves the same standard names for every raw spelling it holds.
  const payloadOf = (row: GeoPair) => geoSaveItems(row, draftOf(row));
  const dirtyCount = Object.keys(edits).length;
  const pageKeys = shown.map((row) => row.key);
  const selectedOnPage = pageKeys.filter((key) => checked.has(key)).length;
  const allPageChecked = pageKeys.length > 0 && selectedOnPage === pageKeys.length;
  const somePageChecked = selectedOnPage > 0 && !allPageChecked;

  function toggleAll() {
    setChecked((current) => {
      const next = new Set(current);
      const keys = shown.map((row) => row.key);
      if (keys.length > 0 && keys.every((key) => next.has(key))) {
        for (const key of keys) next.delete(key);
      } else {
        for (const key of keys) next.add(key);
      }
      return next;
    });
  }

  function toggleRow(key: string) {
    setChecked((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function changeOfficial(row: GeoPair, field: keyof GeoDraft, next: string) {
    const value = draftOf(row);
    setEdits((current) => ({ ...current, [row.key]: { ...value, [field]: next } }));
    setChecked((current) => {
      if (current.has(row.key)) return current;
      const copy = new Set(current);
      copy.add(row.key);
      return copy;
    });
  }

  function dropSaved(keys: string[]) {
    const saved = new Set(keys);
    setEdits((current) => {
      const next: Record<string, GeoDraft> = {};
      for (const [key, value] of Object.entries(current)) if (!saved.has(key)) next[key] = value;
      return next;
    });
    setChecked((current) => {
      const next = new Set(current);
      for (const key of keys) next.delete(key);
      return next;
    });
  }

  async function saveChecked() {
    const items = rows.filter((row) => checked.has(row.key)).flatMap(payloadOf);
    if (!items.length || saving) return;
    setSaving(true);
    setMessage(null);
    try {
      const result = await api<GeoBulkResult>("/api/mappings/geo", { method: "POST", body: JSON.stringify({ items }) });
      setFailures(result.failed);
      const text = result.saved
        ? result.failed.length
          ? `${result.saved} mapping disimpan. ${result.failed.length} baris gagal.`
          : `${result.saved} mapping disimpan.`
        : "Tidak ada mapping yang disimpan.";
      setToast(text);
      if (result.failed.length) reported(new Error(text));
      else reportedOk(text);
      const savedKeys = new Set(result.savedKeys);
      const failedKeys = new Set(result.failed.map((row) => row.key));
      setEdits((current) => {
        const next: Record<string, GeoDraft> = {};
        for (const [key, value] of Object.entries(current)) if (!savedKeys.has(key)) next[key] = value;
        return next;
      });
      setChecked((current) => {
        const next = new Set<string>();
        for (const key of current) if (!savedKeys.has(key)) next.add(key);
        for (const key of failedKeys) next.add(key);
        return next;
      });
      await refresh();
    } catch (error) {
      const text = error instanceof Error ? error.message : "Gagal menyimpan.";
      setMessage(text);
      reported(error, "Gagal menyimpan.");
    } finally {
      setSaving(false);
    }
  }

  async function approve(row: GeoPair) {
    if (saving) return;
    setSaving(true);
    setMessage(null);
    try {
      const result = await api<GeoBulkResult>("/api/mappings/geo", { method: "POST", body: JSON.stringify({ items: payloadOf(row) }) });
      if (result.failed.length) {
        setFailures((current) => [...current.filter((item) => item.key !== row.key), ...result.failed]);
        throw new Error(result.failed[0]?.error || "Gagal menyimpan.");
      }
      setToast(reportedOk("1 mapping disetujui."));
      setFailures((current) => current.filter((item) => item.key !== row.key));
      await refresh();
      dropSaved([row.key]);
    } catch (error) {
      const text = error instanceof Error ? error.message : "Gagal menyimpan.";
      setMessage(text);
      reported(error, "Gagal menyimpan.");
    } finally {
      setSaving(false);
    }
  }

  async function saveManual() {
    if (saving) return;
    setSaving(true);
    setMessage(null);
    try {
      await api("/api/mappings/geo", { method: "POST", body: JSON.stringify(draft) });
      setAdding(false);
      setDraft({ provinceRaw: "", cityRaw: "", provinceOfficial: "", cityOfficial: "" });
      setToast(reportedOk("Mapping wilayah disimpan."));
      await refresh();
    } catch (error) {
      const text = error instanceof Error ? error.message : "Gagal menyimpan.";
      setMessage(text);
      reported(error, "Gagal menyimpan.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div>
      <div className="pagehead">
        <div className="desc">Satu baris untuk setiap kombinasi provinsi dan kota dari Jubelio. Centang baris lalu Simpan untuk menyimpan sekaligus. Setujui hanya muncul bila ada rekomendasi yang belum dikonfirmasi. Ejaan yang hanya beda spasi, huruf besar, atau tanda baca digabung jadi satu baris; Setujui/Simpan menyimpan semua ejaan itu sekaligus.</div>
        <div className="actions">
          <button className="btn pri" onClick={() => setAdding(true)}>Tambah</button>
        </div>
      </div>
      {pending ? <div className="pendbar"><b>{pending}</b> wilayah baru perlu di-mapping.</div> : <div className="note" style={{ marginBottom: 12 }}>Semua provinsi dan kota sudah termapping.</div>}
      {countsReady ? null : <div className="warnbox" style={{ marginBottom: 12 }}>Jumlah pesanan belum bisa dihitung. Angka tidak ditampilkan sebagai 0. Mapping tetap bisa disimpan.</div>}
      {dirtyCount ? <div className="note" style={{ marginBottom: 12 }}>Ada {dirtyCount} baris yang diubah dan belum disimpan. Mengganti filter atau halaman tidak menghapus perubahan itu.</div> : null}
      {message ? <div className="note" style={{ marginBottom: 12 }}>{message}</div> : null}
      {failures.length ? <div className="warnbox" style={{ marginBottom: 12 }}><b>{failures.length} baris gagal disimpan dan tetap dicentang.</b><ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>{failures.map((row) => <li key={row.key}>{row.label}: {row.error}</li>)}</ul></div> : null}
      <div className="filterbar">
        <div className="f grow"><label>Cari</label><input value={q} placeholder="Provinsi atau kota…" onChange={(event) => { setQ(event.target.value); }} onKeyDown={(event) => { if (event.key === "Enter") { setPage(0); refresh(0).catch((error: Error) => setMessage(error.message)); } }} /></div>
        <div className="f"><label>&nbsp;</label><button type="button" className="btn" onClick={() => { setPage(0); refresh(0).catch((error: Error) => setMessage(error.message)); }}>Cari</button></div>
        <div className="f"><label>Status mapping</label>
          <select value={mapFilter} onChange={(event) => { setMapFilter(event.target.value as "belum" | "sudah" | "semua"); setPage(0); }}>
            <option value="belum">Belum termapping</option>
            <option value="sudah">Sudah termapping</option>
            <option value="semua">Semua</option>
          </select>
        </div>
        <div className="f"><label>Dari</label><input type="date" value={from} disabled={allPeriod} onChange={(event) => setFrom(event.target.value)} /></div>
        <div className="f"><label>Sampai</label><input type="date" value={to} disabled={allPeriod} onChange={(event) => setTo(event.target.value)} /></div>
        <div className="f"><label>&nbsp;</label><button type="button" className={`tog ${allPeriod ? "on" : ""}`} onClick={() => setAllPeriod((value) => !value)}><i /><b>Semua periode</b></button></div>
      </div>
      <div className="note" style={{ marginBottom: 12 }}>{allPeriod ? "Hitungan pesanan memakai seluruh riwayat." : `Hitungan pesanan ${from} s/d ${to} (WIB).`}</div>
      <TableShell loading={loading}>
        <div className="th3">
          <ActionButton className="btn pri" disabled={checked.size === 0 || saving} onClick={() => saveChecked()}>Simpan ({checked.size})</ActionButton>
          <label className="only-mobile" style={{ alignItems: "center", gap: 6 }}>
            <SelectAllBox checked={allPageChecked} indeterminate={somePageChecked} disabled={!shown.length || saving} onChange={toggleAll} label="Pilih semua baris di halaman ini" />
            Pilih semua
          </label>
          <span className="small mut">{checked.size ? "Simpan menulis semua baris yang dicentang, termasuk yang ada di halaman lain." : "Centang baris yang akan disimpan."}</span>
        </div>
        <div className="tscroll"><table className="cards small">
        <thead><tr>
          <th className="nowrap"><SelectAllBox checked={allPageChecked} indeterminate={somePageChecked} disabled={!shown.length || saving} onChange={toggleAll} label="Pilih semua baris di halaman ini" /></th>
          <th>Provinsi (Jubelio)</th><th>Provinsi standar</th><th>Kota (Jubelio)</th><th>Kota standar</th><th>Pesanan</th><th>Tanggal mapping</th><th>Status</th><th>Aksi</th>
        </tr></thead>
        <tbody>
          {shown.map((row, index) => {
            const value = draftOf(row);
            const cityOptions = value.provinceOfficial ? citiesInProvince(value.provinceOfficial) : OFFICIAL_CITIES.map((city) => city.name);
            const listId = `kota-geo-${index}`;
            const recommendation = recommendationOf(row);
            const ordersHref = geoOrdersHref(row);
            return (
              <tr key={row.key}>
                <td data-label="Pilih"><input type="checkbox" checked={checked.has(row.key)} disabled={saving} aria-label={`Pilih ${row.provinceRaw} ${row.cityRaw}`.trim()} onChange={() => toggleRow(row.key)} /></td>
                <td data-label="Provinsi (Jubelio)"><span className="mono">{row.provinceRaw || "—"}</span></td>
                <td data-label="Provinsi standar">
                  <input list="provinsi-resmi" value={value.provinceOfficial} placeholder={row.provinceSuggestion || "Pilih"} onChange={(event) => changeOfficial(row, "provinceOfficial", event.target.value)} />
                  {row.pending && row.provinceSuggestion && value.provinceOfficial !== row.provinceSuggestion ? <div className="small mut">Saran: {row.provinceSuggestion}</div> : null}
                </td>
                <td data-label="Kota (Jubelio)">
                  <span className="mono">{row.cityRaw || "—"}</span>
                  {(row.variants?.length ?? 0) > 1 ? <div className="small mut">Ejaan lain ({row.variants.length - 1}): {row.variants.slice(1).map((item) => [item.provinceRaw, item.cityRaw].filter(Boolean).join(" / ")).join("; ")}</div> : null}
                </td>
                <td data-label="Kota standar">
                  <input list={listId} value={value.cityOfficial} placeholder={row.citySuggestion || "Pilih"} disabled={!row.cityRaw} onChange={(event) => changeOfficial(row, "cityOfficial", event.target.value)} />
                  <datalist id={listId}>{cityOptions.map((name) => <option key={name} value={name} />)}</datalist>
                  {row.pending && row.citySuggestion && value.cityOfficial !== row.citySuggestion ? <div className="small mut">Saran: {row.citySuggestion}</div> : null}
                </td>
                <td data-label="Pesanan">
                  <div>{row.orders == null ? "—" : row.orders}</div>
                  {ordersHref && canViewOrders ? <a href={ordersHref}>Lihat pesanan</a> : null}
                  {/* splitList tidak bisa membawa nilai berkoma, jadi tautannya disembunyikan. */}
                  {!ordersHref ? <div className="small mut">—</div> : null}
                </td>
                <td data-label="Tanggal mapping">{row.pending ? <span className="pill p-warn">Belum termapping</span> : dateText(row.mappedAt)}</td>
                <td data-label="Status">{row.pending ? <span className="pill p-warn">Belum</span> : <span className="pill p-ok">Sudah</span>}</td>
                <td className="nowrap" data-label="Aksi">
                  {recommendation ? <ActionButton className="btn sm" disabled={saving} onClick={() => approve(row)}>Setujui</ActionButton> : null}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table></div>
      <Pager page={safePage} pageSize={pageSize} total={total} shown={shown.length} onPage={(next) => { setPage(next); refresh(next).catch((error: Error) => setMessage(error.message)); }} onPageSize={(next) => { setPageSize(next); setPage(0); refresh(0, next).catch((error: Error) => setMessage(error.message)); }} />
      </TableShell>
      <datalist id="provinsi-resmi">{OFFICIAL_PROVINCES.map((name) => <option key={name} value={name} />)}</datalist>
      {toast ? <div className="toast" role="status">{toast}</div> : null}
      {adding ? <div className="modal-bg on"><div className="modal">
        <h2>Tambah mapping wilayah</h2>
        <div className="small mut">Satu kombinasi provinsi dan kota dari Jubelio.</div>
        <div className="grid g2 mt">
          <div className="f"><label>Provinsi (Jubelio)</label><input value={draft.provinceRaw} onChange={(event) => setDraft({ ...draft, provinceRaw: event.target.value })} /></div>
          <div className="f"><label>Provinsi standar</label><input list="provinsi-resmi" value={draft.provinceOfficial} onChange={(event) => setDraft({ ...draft, provinceOfficial: event.target.value })} /></div>
          <div className="f"><label>Kota (Jubelio)</label><input value={draft.cityRaw} onChange={(event) => setDraft({ ...draft, cityRaw: event.target.value })} /></div>
          <div className="f"><label>Kota standar</label><input list="kota-resmi-baru" value={draft.cityOfficial} onChange={(event) => setDraft({ ...draft, cityOfficial: event.target.value })} /></div>
        </div>
        <datalist id="kota-resmi-baru">{(draft.provinceOfficial ? citiesInProvince(draft.provinceOfficial) : OFFICIAL_CITIES.map((city) => city.name)).map((name) => <option key={name} value={name} />)}</datalist>
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 12 }}>
          <button className="btn" onClick={() => setAdding(false)}>Batal</button>
          <ActionButton className="btn pri" disabled={saving} onClick={() => saveManual()}>Simpan</ActionButton>
        </div>
      </div></div> : null}
    </div>
  );
}

function ChannelMapping() {
  const [mapFilter, setMapFilter] = useState<"belum" | "sudah" | "semua">("belum");
  const [channels, setChannels] = useState<ChannelMapRow[]>([]);
  const [provinces, setProvinces] = useState<ProvinceMapRow[]>([]);
  const [cities, setCities] = useState<CityMapRow[]>([]);
  const [reviews, setReviews] = useState<ReviewItem[]>([]);
  const [officials, setOfficials] = useState<Record<string, string>>({});
  const [bulk, setBulk] = useState<{ id: string; label: string; official: string }[] | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  async function load() {
    setLoading(true);
    try {
      await loadRows();
    } finally {
      setLoading(false);
    }
  }

  const [channelPageNo, setChannelPageNo] = useState(0);
  const [channelPageSize, setChannelPageSize, channelReady] = usePageSize("channel-map", 25);
  const [channelTotal, setChannelTotal] = useState(0);
  const [reviewPageNo, setReviewPageNo] = useState(0);
  const [reviewPageSize, setReviewPageSize] = usePageSize("channel-reviews", 25);
  const [reviewTotal, setReviewTotal] = useState(0);
  const [pendingChannel, setPendingChannel] = useState(0);

  async function loadRows(nextChannelPage = channelPageNo, nextReviewPage = reviewPageNo) {
    const [channel, province, city, review] = await Promise.all([
      api<{ rows: ChannelMapRow[]; total: number; pending: number }>(`/api/mappings/channel?page=${nextChannelPage}&pageSize=${channelPageSize}&filter=${mapFilter}`),
      api<ProvinceMapRow[]>("/api/mappings/province"),
      api<CityMapRow[]>("/api/mappings/city"),
      api<{ rows: ReviewItem[]; total: number }>(`/api/reviews?page=${nextReviewPage}&pageSize=${reviewPageSize}`),
    ]);
    setChannels(channel.rows);
    setChannelTotal(channel.total);
    setPendingChannel(channel.pending);
    setProvinces(province);
    setCities(city);
    setReviews(review.rows);
    setReviewTotal(review.total);
    setBulk(null);
    setMapFilter((current) => current === "belum" && channel.pending === 0 ? "semua" : current);
  }
  useEffect(() => { if (channelReady) load().catch((error: Error) => setMessage(error.message)); }, [channelReady, mapFilter]); // eslint-disable-line react-hooks/exhaustive-deps

  const suggestions = useMemo(() => {
    const map = new Map<string, NameSuggestion>();
    for (const row of reviews) {
      const suggestion = regionSuggestion(row, provinces, cities);
      if (suggestion) map.set(row.id, suggestion);
    }
    return map;
  }, [reviews, provinces, cities]);

  const suggestedReviews = reviews.filter((row) => suggestions.get(row.id)?.official);
  const cityOptions = OFFICIAL_CITIES.map((city) => city.name);

  async function saveChannel(row: ChannelMapRow) {
    try {
      await api("/api/mappings/channel", { method: "POST", body: JSON.stringify(row) });
      setMessage(reportedOk("Mapping channel disimpan."));
      await load();
    } catch (error) {
      setMessage(reported(error, "Gagal menyimpan mapping."));
    }
  }

  async function saveReview(row: ReviewItem) {
    try {
      const official = (officials[row.id] ?? suggestions.get(row.id)?.official ?? "").trim();
      await api("/api/reviews", { method: "POST", body: JSON.stringify({ id: row.id, official }) });
      setMessage(reportedOk("Mapping disimpan dan review ditutup."));
      await load();
    } catch (error) {
      setMessage(reported(error, "Gagal menyimpan mapping."));
    }
  }

  async function acceptBulk() {
    if (!bulk?.length) return;
    try {
      await api("/api/reviews", { method: "POST", body: JSON.stringify({ items: bulk.map((row) => ({ id: row.id, official: row.official })) }) });
      setMessage(reportedOk(`${bulk.length} saran disimpan.`));
      await load();
    } catch (error) {
      setMessage(reported(error, "Gagal menyimpan saran."));
    }
  }

  const channelPage = { shown: channels, page: channelPageNo, pageSize: channelPageSize, total: channelTotal };
  const reviewPage = { shown: reviews, page: reviewPageNo, pageSize: reviewPageSize, total: reviewTotal };
  const dateText = (value?: string | null) => value ? new Date(value).toLocaleString("id-ID", { timeZone: "Asia/Jakarta" }) : "—";

  return (
    <div>
      <div className="pagehead">
        <div className="desc">Mapping hanya Channel & Toko di Jubelio ke Channel & Toko di Web. Tanggal mapping kosong = belum termapping. Gudang, cabang, dan pelanggan tidak diisi di sini.</div>
      </div>
      {pendingChannel ? <div className="pendbar"><b>{pendingChannel}</b> belum termapping.</div> : <div className="note" style={{ marginBottom: 12 }}>Tidak ada yang menunggu mapping.</div>}
      <div className="filterbar">
        <div className="f"><label>Status mapping</label>
          <select value={mapFilter} onChange={(event) => { setMapFilter(event.target.value as "belum" | "sudah" | "semua"); setChannelPageNo(0); }}>
            <option value="belum">Belum termapping</option>
            <option value="sudah">Sudah termapping</option>
            <option value="semua">Semua</option>
          </select>
        </div>
      </div>
      {message ? <div className="note" style={{ marginBottom: 12 }}>{message}</div> : null}
      {reviews.length ? <div className="warnbox" style={{ marginBottom: 12 }}>{reviews.length} nilai belum dipetakan. Provinsi dan kota dicocokkan tanpa membedakan huruf besar atau spasi. Saran nama resmi baru tersimpan setelah Anda menyetujuinya.</div> : <div className="note" style={{ marginBottom: 12 }}>Semua nilai yang sudah lewat impor punya baris mapping. Nilai baru akan muncul di sini.</div>}
      {(
        <TableShell loading={loading} className="card">
          <button className="btn sm" onClick={() => setChannels((rows) => [...rows, { id: "", channelRaw: "", storeRaw: "", channel: "", store: "", needsReview: true }])}>+ Baris</button>
          <table className="cards"><thead><tr><th>Channel di Jubelio</th><th>Toko di Jubelio</th><th>Channel di Web</th><th>Toko di Web</th><th>Tanggal mapping</th><th></th></tr></thead><tbody>
            {channelPage.shown.map((row) => {
              const index = channels.indexOf(row);
              return (
              <tr key={row.id || index}>
                <td data-label="Channel mentah"><input value={row.channelRaw} onChange={(event) => setChannels((rows) => rows.map((item, i) => i === index ? { ...item, channelRaw: event.target.value } : item))} /></td>
                <td data-label="Toko mentah"><input value={row.storeRaw} onChange={(event) => setChannels((rows) => rows.map((item, i) => i === index ? { ...item, storeRaw: event.target.value } : item))} /></td>
                <td data-label="Channel"><input value={row.channel} onChange={(event) => setChannels((rows) => rows.map((item, i) => i === index ? { ...item, channel: event.target.value } : item))} /></td>
                <td data-label="Toko"><input value={row.store} onChange={(event) => setChannels((rows) => rows.map((item, i) => i === index ? { ...item, store: event.target.value } : item))} /></td>
                <td data-label="Tanggal mapping">{row.needsReview || isMappingPending(row) ? <span className="pill p-warn">Belum termapping</span> : dateText(row.mappedAt)}</td>
                <td><ActionButton className="btn sm" onClick={() => saveChannel({ ...row, needsReview: false })}>Simpan</ActionButton></td>
              </tr>
              );
            })}
          </tbody></table>
          <Pager page={channelPage.page} pageSize={channelPage.pageSize} total={channelPage.total} shown={channelPage.shown.length} onPage={(next) => { setChannelPageNo(next); loadRows(next, reviewPageNo).catch((error: Error) => setMessage(error.message)); }} onPageSize={(next) => { setChannelPageSize(next); setChannelPageNo(0); }} />
        </TableShell>
      )}
      {reviews.length ? (
        <div className="card mt">
          <h3>Perlu review</h3>
          <p className="small">Untuk provinsi dan kota, simpan nama resmi. Itu membuat mapping dan menutup review yang tulisannya sama. Menandai selesai tanpa nama resmi tidak tersedia, karena impor berikutnya akan membuka review lagi.</p>
          {suggestedReviews.length ? <button className="btn sm" onClick={() => setBulk(suggestedReviews.map((row) => ({ id: row.id, label: regionLabel(row), official: suggestions.get(row.id)?.official ?? "" })))}>Terima semua saran ({suggestedReviews.length})</button> : null}
          {bulk ? (
            <div className="warnbox mt">
              <strong>Periksa {bulk.length} saran sebelum disimpan.</strong>
              <div className="tbl mt" style={{ maxHeight: 240, overflow: "auto" }}>
                <table className="cards"><tbody>
                  {bulk.map((row) => <tr key={row.id}><td data-label="Mentah">{row.label}</td><td data-label="Resmi">{row.official}</td></tr>)}
                </tbody></table>
              </div>
              <div className="filters mt">
                <ActionButton className="btn pri sm" onClick={() => acceptBulk()}>Simpan semua saran ini</ActionButton>
                <button className="btn sm" onClick={() => setBulk(null)}>Batal</button>
              </div>
            </div>
          ) : null}
          {reviewPage.shown.map((row) => {
            const suggestion = suggestions.get(row.id);
            if (!suggestion) {
              return <div key={row.id} className="small">{row.kind}: {row.rawKey} <ActionButton className="btn sm" onClick={() => api("/api/reviews", { method: "POST", body: JSON.stringify({ id: row.id }) }).then(() => { setMessage(reportedOk("Review ditutup.")); return load(); }).catch((error: Error) => setMessage(reported(error, "Gagal menutup review.")))}>Tandai selesai</ActionButton></div>;
            }
            const value = officials[row.id] ?? suggestion.official ?? "";
            return (
              <div key={row.id} className="filters" style={{ marginTop: 8 }}>
                <span className="small" style={{ minWidth: 180 }}>{regionLabel(row)}</span>
                <input
                  list={row.kind === "province" ? "provinsi-resmi" : "kota-resmi"}
                  placeholder="Nama resmi"
                  value={value}
                  onChange={(event) => setOfficials((current) => ({ ...current, [row.id]: event.target.value }))}
                />
                <ActionButton className="btn sm" onClick={() => saveReview(row)}>Simpan mapping</ActionButton>
                {suggestion.ambiguous ? <span className="small">Beberapa nama cocok. Pilih yang resmi.</span> : null}
                {suggestion.fromMapping && suggestion.official ? <span className="small">Sudah ada di mapping: {suggestion.official}</span> : null}
              </div>
            );
          })}
          <Pager page={reviewPage.page} pageSize={reviewPage.pageSize} total={reviewPage.total} shown={reviewPage.shown.length} onPage={(next) => { setReviewPageNo(next); loadRows(channelPageNo, next).catch((error: Error) => setMessage(error.message)); }} onPageSize={(next) => { setReviewPageSize(next); setReviewPageNo(0); }} />
        </div>
      ) : null}
      <datalist id="provinsi-resmi">{OFFICIAL_PROVINCES.map((name) => <option key={name} value={name} />)}</datalist>
      <datalist id="kota-resmi">{cityOptions.map((name) => <option key={name} value={name} />)}</datalist>
    </div>
  );
}

export function MappingView({ scope = "channel" }: { scope?: "channel" | "geo" }) {
  if (scope === "geo") return <GeoMapping />;
  return <ChannelMapping />;
}

type DraftRow = { sku: string; qty: string; weight: string };
type BobotFilter = "belum" | "sudah" | "semua" | "cek";
type BundleDraft = {
  bundleSku: string;
  originalSku: string;
  creating: boolean;
  locked: boolean;
  needsReview: boolean;
  basis: BundleDefinition["weightBasis"];
  rows: DraftRow[];
};
type ShownBundle = BundleDefinition & {
  placeholder: boolean;
  orders: number;
  firstDay: string | null;
  lastDay: string | null;
  suggest: string[];
};
type ImportFailure = { bundleSku: string; error: string };

function blankComponent(): DraftRow {
  return { sku: "", qty: "1", weight: "100" };
}

function bundleRows(bundles: BundleDefinition[], placeholders: BundlePlaceholder[]): ShownBundle[] {
  const known = new Set(bundles.map((row) => row.bundleSku));
  const rows: ShownBundle[] = bundles.map((row) => ({
    ...row,
    placeholder: false,
    orders: 0,
    firstDay: null,
    lastDay: null,
    suggest: [],
  }));
  for (const item of placeholders) {
    if (known.has(item.bundleSku)) continue;
    rows.push({
      bundleSku: item.bundleSku,
      confirmedAt: null,
      updatedAt: null,
      needsReview: false,
      weightBasis: null,
      components: [],
      placeholder: true,
      orders: item.orders,
      firstDay: item.firstDay,
      lastDay: item.lastDay,
      suggest: item.componentSkus,
    });
  }
  return rows.sort((a, b) => a.bundleSku.localeCompare(b.bundleSku, "id"));
}

function waitingCount(bundles: BundleDefinition[], placeholders: BundlePlaceholder[]): number {
  return placeholders.length + bundles.filter((row) => isBundlePending(row) && !row.needsReview).length;
}

function TemplateNote({ text }: { text: string }) {
  const marker = "/api/weights/template";
  const index = text.indexOf(marker);
  if (index < 0) return <>{text}</>;
  return <>{text.slice(0, index)}<a href={marker}>{marker}</a>{text.slice(index + marker.length)}</>;
}

export function BobotView() {
  const [message, setMessage] = useState<string | null>(null);
  const [failures, setFailures] = useState<ImportFailure[]>([]);
  const [affected, setAffected] = useState<BundleAffectedOrders | null>(null);
  const [loading, setLoading] = useState(true);
  const [pulling, setPulling] = useState(false);
  const [canPull, setCanPull] = useState<boolean | null>(null);
  const [filter, setFilter] = useState<BobotFilter>("belum");
  const [draft, setDraft] = useState<BundleDraft | null>(null);
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize, pageReady] = usePageSize("bundles", 25);
  const [total, setTotal] = useState(0);
  const [shownRows, setShownRows] = useState<ShownBundle[]>([]);
  const [autoCount, setAutoCount] = useState(0);
  const [pending, setPending] = useState(0);
  const range = defaultLast30Days();
  const [allPeriod, setAllPeriod] = useState(false);

  async function load(nextPage = page, nextSize = pageSize, nextFilter = filter) {
    setLoading(true);
    try {
      const params = new URLSearchParams({ page: String(nextPage), pageSize: String(nextSize), filter: nextFilter });
      if (allPeriod) params.set("period", "all");
      else { params.set("from", range.from); params.set("to", range.to); }
      const result = await api<{ bundles: BundleDefinition[]; placeholders?: BundlePlaceholder[]; rows?: ShownBundle[]; total?: number; page?: number; autoCount?: number; pendingCount?: number }>("/api/weights?" + params.toString());
      const nextPlaceholders = result.placeholders ?? [];
      setShownRows(result.rows ?? bundleRows(result.bundles, nextPlaceholders));
      setTotal(result.total ?? (result.rows ?? []).length);
      setPage(result.page ?? nextPage);
      setAutoCount(result.autoCount ?? result.bundles.filter((row) => row.needsReview).length);
      setPending(result.pendingCount ?? waitingCount(result.bundles, nextPlaceholders));
      const waiting = result.pendingCount ?? waitingCount(result.bundles, nextPlaceholders);
      setFilter((current) => current === "belum" && waiting === 0 ? "semua" : current);
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => { if (pageReady) load(0, pageSize).catch((error: Error) => setMessage(error.message)); }, [pageReady, filter, allPeriod]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    api<{ permissions?: string[] }>("/api/auth/me")
      .then((me) => setCanPull(hasPermission(me.permissions ?? [], "import.pull")))
      .catch(() => setCanPull(false));
  }, []);

  function applySplit(mode: "qty" | "equal") {
    setDraft((current) => {
      if (!current) return current;
      const weights = splitWeights(current.rows.map((row) => ({ qty: Number(row.qty) || 0 })), mode);
      return { ...current, rows: current.rows.map((row, index) => ({ ...row, weight: String(weights[index] ?? "") })) };
    });
  }

  function saveDraft() {
    if (!draft) return;
    const components = draft.rows.map((row) => ({ sku: row.sku.trim(), qty: Number(row.qty), weightPct: Number(row.weight) }));
    if (!draft.bundleSku.trim()) {
      setMessage("SKU paket wajib diisi.");
      return;
    }
    const error = weightTotalError(components);
    if (error) {
      setMessage(error);
      return;
    }
    const bundleSku = draft.bundleSku.trim();
    return api<{ affected?: BundleAffectedOrders; reviewWarning?: string | null }>("/api/weights", { method: "POST", body: JSON.stringify({ bundleSku, components }) })
      .then((result) => {
        if (draft.originalSku && draft.originalSku !== bundleSku) {
          return api("/api/weights", { method: "POST", body: JSON.stringify({ deleteBundle: draft.originalSku }) }).then(() => result);
        }
        return result;
      })
      .then((result) => {
        setDraft(null);
        setFailures([]);
        setAffected(result.affected ?? null);
        const review = result.reviewWarning ? " Review bobot lama belum tertutup. Simpan sekali lagi untuk mencoba menutupnya." : "";
        setMessage(reportedOk(`Paket disimpan. Pesanan lama tidak berubah.${review}`));
        return load();
      })
      .catch((err: Error) => setMessage(reported(err, "Gagal menyimpan paket.")));
  }

  async function importFile(file: File) {
    const form = new FormData();
    form.set("file", file);
    setLoading(true);
    try {
      const result = await api<{ saved?: number; failed?: ImportFailure[]; skipped?: number; affected?: BundleAffectedOrders; reviewWarnings?: ImportFailure[] }>("/api/weights", { method: "POST", body: form });
      const saved = result.saved ?? 0;
      const failed = result.failed ?? [];
      const skipped = result.skipped ?? 0;
      const reviewWarnings = result.reviewWarnings ?? [];
      const summary = `${saved} paket disimpan, ${failed.length} gagal${skipped ? `, ${skipped} dilewati` : ""}${reviewWarnings.length ? `, ${reviewWarnings.length} review belum tertutup` : ""}. Pesanan lama tidak berubah.`;
      setFailures(failed);
      setAffected(saved > 0 ? result.affected ?? null : null);
      setMessage(saved > 0 ? reportedOk(summary) : reported(new Error(summary)));
      await load();
    } catch (error) {
      setMessage(reported(error, "Impor gagal."));
    } finally {
      setLoading(false);
    }
  }

  async function repull(from: string, to: string) {
    const confirmed = window.confirm("Menarik ulang semua pesanan di rentang ini. Pesanan yang sudah sync ke Accurate akan berstatus Perlu sync dan TIDAK dikirim otomatis.");
    if (!confirmed) return;
    const parts = chunkDateRange(from, to);
    if (!parts.length) {
      setMessage("Rentang tanggal pesanan tidak valid.");
      return;
    }
    setPulling(true);
    let busy = 0;
    try {
      for (let index = 0; index < parts.length; index += 1) {
        const part = parts[index];
        let response: Response;
        try {
          response = await track(fetch("/api/jubelio/pull", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ from: part.from, to: part.to }),
          }));
        } catch (error) {
          const rest = parts.slice(index).map((item) => `${item.from}–${item.to}`).join(", ");
          const message = error instanceof Error ? error.message : "Tarikan gagal.";
          throw new Error(`${message} Belum terkirim: ${rest}.`);
        }
        if (response.status === 401) {
          window.location.href = "/masuk";
          return;
        }
        if (response.status === 409) {
          busy += 1;
          continue;
        }
        if (!response.ok) {
          const body = await response.json().catch(() => ({})) as { error?: string };
          const rest = parts.slice(index).map((item) => `${item.from}–${item.to}`).join(", ");
          throw new Error(`${body.error || "Tarikan gagal."} Belum terkirim: ${rest}.`);
        }
      }
      const queued = busy ? ` ${busy} bagian masuk antrean karena tarikan lain sedang berjalan.` : "";
      setMessage(reportedOk(parts.length > 1
        ? `Tarikan ulang dimulai dalam ${parts.length} bagian.${queued} Pesanan tidak dikirim otomatis ke Accurate.`
        : `Tarikan ulang dimulai.${queued} Pesanan tidak dikirim otomatis ke Accurate.`));
    } catch (error) {
      setMessage(reported(error, "Gagal menarik ulang pesanan."));
    } finally {
      setPulling(false);
    }
  }

  const bundlePage = { shown: shownRows, page, pageSize, total };
  const weightTotal = draft ? Math.round(draft.rows.reduce((sum, row) => sum + (Number(row.weight) || 0), 0) * 10000) / 10000 : 0;
  return (
    <div>
      <div className="pagehead">
        <div className="desc">Setiap paket punya daftar SKU komponen, qty, dan bobot persen. Total bobot harus 100%. Revenue dan diskon dibagi menurut persen itu saat pesanan ditarik dari Jubelio, lalu disimpan di baris pesanan. Mengubah atau menambah bobot tidak menghitung ulang pesanan yang sudah masuk. Pesanan lama berubah hanya bila ditarik ulang; yang sudah sync ke Accurate menjadi Perlu sync dan tidak terkirim otomatis. HPP tetap biaya produk × qty dan tidak memakai bobot. Paket baru dari Jubelio dibuat otomatis: bobot mengikuti harga katalog × qty bila setiap komponen punya harga, dan dibagi rata bila ada harga yang kosong. Baris yang sudah ada tidak ditimpa. Paket yang belum punya komponen tampil sebagai baris kosong.</div>
        <div className="actions">
          <ActionButton className="btn" onClick={() => api<{ created: number }>("/api/weights", { method: "POST", body: JSON.stringify({ ensureAuto: true }) }).then((result) => {
            const count = result.created ?? 0;
            setMessage(reportedOk(count
              ? `${count} paket baru dibuat. Bobot masih perlu dicek. Pesanan lama tidak diubah.`
              : "Tidak ada paket baru. Bobot yang sudah ada tidak diubah."));
            return load();
          }).catch((error: Error) => setMessage(reported(error, "Gagal membuat bobot.")))}>Buat bobot untuk bundle baru</ActionButton>
          <button className="btn pri" onClick={() => { setMessage(null); setDraft({ bundleSku: "", originalSku: "", creating: true, locked: false, needsReview: false, basis: null, rows: [blankComponent()] }); }}>Tambah</button>
        </div>
      </div>
      {autoCount ? <div className="pendbar"><b>{autoCount}</b> paket baru dibuat otomatis dan perlu dicek. Pesanan yang sudah tersimpan tidak dihitung ulang. Untuk membagi ulang pesanan kemarin, gunakan tombol <a href="/pesanan">Sync H-1 di Pesanan</a>.</div> : null}
      {pending ? <div className="pendbar"><b>{pending}</b> bobot belum terupdate.</div> : null}
      <div className="filterbar">
        <div className="f"><label>Status</label>
          <select value={filter} onChange={(event) => { setFilter(event.target.value as BobotFilter); setPage(0); }}>
            <option value="belum">Belum terupdate</option>
            <option value="cek">Perlu dicek</option>
            <option value="sudah">Sudah terupdate</option>
            <option value="semua">Semua</option>
          </select>
        </div>
        <label className="btn">Impor Excel<input type="file" accept=".xlsx" hidden onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (!file) return;
          importFile(file).catch((error: Error) => setMessage(reported(error, "Impor gagal.")));
        }} /></label>
        <a className="btn" href="/api/weights/template">Unduh template</a>
        <a className="btn" href="/api/weights/template?data=1">Unduh bobot saat ini</a>
        <button type="button" className={`tog ${allPeriod ? "on" : ""}`} onClick={() => setAllPeriod((value) => !value)}><i /><b>Semua periode</b></button>
      </div>
      <div className="note" style={{ marginBottom: 12 }}>{allPeriod ? "Ringkasan paket kosong memakai seluruh riwayat." : `Ringkasan paket kosong ${range.from} s/d ${range.to} (WIB).`}</div>
      {message ? <div className="note"><TemplateNote text={message} /></div> : null}
      {failures.length ? <div className="warnbox" style={{ marginTop: 12 }}><b>{failures.length} paket gagal disimpan.</b><ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>{failures.map((row) => <li key={`${row.bundleSku}:${row.error}`}>{row.bundleSku}: {row.error}</li>)}</ul></div> : null}
      {affected ? <div className="card mt">
        <p>Pesanan yang sudah masuk tidak berubah otomatis. {affected.orders} pesanan memakai paket ini{affected.orders > 0 && affected.firstDay && affected.lastDay ? ` (tgl ${formatDayRange(affected.firstDay, affected.lastDay)})` : ""}.</p>
        {affected.orders > 0 && affected.firstDay && affected.lastDay ? (
          canPull ? <button className="btn sm" type="button" disabled={pulling} onClick={() => repull(affected.firstDay!, affected.lastDay!)}>{pulling ? "Menarik…" : "Tarik ulang pesanan terdampak"}</button> : canPull === false ? <div className="small mut">Butuh izin tarik pesanan untuk menarik ulang.</div> : null
        ) : null}
      </div> : null}
      <TableShell loading={loading} className="tablecard mt"><div className="tscroll"><table className="cards"><thead><tr><th>Paket</th><th>Komponen</th><th>Total</th><th>Tanggal updated</th><th></th></tr></thead><tbody>
        {bundlePage.shown.map((row) => {
          const sum = Math.round(row.components.reduce((value, item) => value + item.weightPct, 0) * 10000) / 10000;
          const span = formatDayRange(row.firstDay, row.lastDay);
          return (
            <tr key={row.bundleSku}>
              <td data-label="Paket">{row.bundleSku}</td>
              <td data-label="Komponen">{row.placeholder ? "— kosong (belum diisi)" : row.components.map((item) => `${item.sku} × ${item.qty} · ${item.weightPct}%`).join(", ") || "—"}</td>
              <td data-label="Total">{row.placeholder ? "0%" : `${sum}%`}</td>
              <td data-label="Tanggal updated">{row.placeholder ? <><span className="pill p-warn">Belum terupdate</span><div className="small mut">{row.orders} pesanan terdampak{span === "—" ? "" : ` (tgl ${span})`}</div></> : row.needsReview ? <><span className="pill p-warn">Perlu dicek</span><div className="small mut">{row.weightBasis === "price" ? "Otomatis · harga × qty" : "Otomatis · dibagi rata"}</div></> : isBundlePending(row) ? <span className="pill p-warn">Belum terupdate</span> : row.updatedAt ? new Date(row.updatedAt).toLocaleString("id-ID", { timeZone: "Asia/Jakarta" }) : "—"}</td>
              <td>
                <button className="btn sm" onClick={() => setDraft({
                  bundleSku: row.bundleSku,
                  originalSku: row.bundleSku,
                  creating: false,
                  locked: row.placeholder,
                  needsReview: row.needsReview,
                  basis: row.weightBasis,
                  rows: row.placeholder
                    ? (row.suggest.length ? row.suggest.map((sku) => ({ sku, qty: "1", weight: "" })) : [{ sku: "", qty: "1", weight: "" }])
                    : row.components.map((item) => ({ sku: item.sku, qty: String(item.qty), weight: String(item.weightPct) })),
                })}>Edit</button>
                {row.placeholder ? null : <ActionButton className="btn sm" onClick={() => api("/api/weights", { method: "POST", body: JSON.stringify({ deleteBundle: row.bundleSku }) }).then(() => { setMessage(reportedOk("Paket dihapus.")); return load(); }).catch((error: Error) => setMessage(reported(error, "Gagal menghapus paket.")))}>Hapus</ActionButton>}
              </td>
            </tr>
          );
        })}
      </tbody></table></div>
      <Pager page={bundlePage.page} pageSize={bundlePage.pageSize} total={bundlePage.total} shown={bundlePage.shown.length} onPage={(next) => { setPage(next); load(next).catch((error: Error) => setMessage(error.message)); }} onPageSize={(next) => { setPageSize(next); setPage(0); load(0, next).catch((error: Error) => setMessage(error.message)); }} />
      </TableShell>
      {draft ? (
        <div className="modal-bg on"><div className="modal">
          <h2>{draft.creating ? "Tambah paket" : "Ubah paket"}</h2>
          <div className="f"><label>SKU paket</label><input value={draft.bundleSku} disabled={draft.locked} onChange={(event) => setDraft({ ...draft, bundleSku: event.target.value })} /></div>
          <div className="note mt">Bobot dibagi rata atau mengikuti qty. Komponen terakhir menampung selisih pembulatan supaya total 100%.</div>
          {draft.needsReview ? <div className="note mt">Nilai ini dibuat otomatis{draft.basis === "price" ? " dari harga katalog × qty" : " dengan pembagian rata"}. Simpan setelah dicek. Pesanan lama tidak berubah sampai ditarik ulang.</div> : null}
          {draft.rows.map((row, index) => (
            <div className="filters mt" key={index}>
              <input placeholder="SKU komponen" value={row.sku} onChange={(event) => setDraft({ ...draft, rows: draft.rows.map((item, itemIndex) => itemIndex === index ? { ...item, sku: event.target.value } : item) })} />
              <input placeholder="Qty" type="number" value={row.qty} onChange={(event) => setDraft({ ...draft, rows: draft.rows.map((item, itemIndex) => itemIndex === index ? { ...item, qty: event.target.value } : item) })} />
              <input placeholder="Bobot %" type="number" value={row.weight} onChange={(event) => setDraft({ ...draft, rows: draft.rows.map((item, itemIndex) => itemIndex === index ? { ...item, weight: event.target.value } : item) })} />
              <button className="btn sm" onClick={() => setDraft({ ...draft, rows: draft.rows.filter((_, itemIndex) => itemIndex !== index) })}>Hapus</button>
            </div>
          ))}
          <div className="filters mt">
            <button className="btn" onClick={() => setDraft((current) => {
              if (!current) return current;
              const rows = [...current.rows, { sku: "", qty: "1", weight: "" }];
              const weights = splitWeights(rows.map((row) => ({ qty: Number(row.qty) || 0 })), "qty");
              return { ...current, rows: rows.map((row, rowIndex) => ({ ...row, weight: String(weights[rowIndex] ?? "") })) };
            })}>Tambah komponen</button>
            <button className="btn" onClick={() => applySplit("equal")}>Bagi rata</button>
            <button className="btn" onClick={() => applySplit("qty")}>Sesuai qty</button>
            <span className={weightTotal === 100 ? "pill p-ok" : "pill p-warn"}>Total {weightTotal}%</span>
          </div>
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 12 }}>
            <button className="btn" onClick={() => setDraft(null)}>Batal</button>
            <ActionButton className="btn pri" onClick={() => saveDraft()}>Simpan</ActionButton>
          </div>
        </div></div>
      ) : null}
    </div>
  );
}

export function AccurateView({ preferredDatabaseId = "" }: { preferredDatabaseId?: string }) {
  const preferred = validDatabaseId(preferredDatabaseId) ?? "";
  const [info, setInfo] = useState<AccurateInfo | null>(null);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [savedDatabaseId, setSavedDatabaseId] = useState("");
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    api<AccurateInfo>("/api/settings").then((result) => {
      setInfo(result);
      setSavedDatabaseId(result.settings.accurateDatabaseId);
      setSettings(preferred && result.settings.accurateDatabaseId !== preferred
        ? { ...result.settings, accurateDatabaseId: preferred }
        : result.settings);
    }).catch((error: Error) => setMessage(error.message));
  }, [preferred]);

  if (!settings || !info) return <div className="card">{message || "Memuat…"}</div>;
  const connected = info.accurate.connected;
  return (
    <div className="grid g2">
      <div className="card">
        <h3>Koneksi Accurate</h3>
        {connected ? <div className="note">Terhubung{info.accurate.userEmail ? ` sebagai ${info.accurate.userEmail}` : ""}.</div> : <div className="warnbox">Belum terhubung. {info.accurate.configured ? "Lanjutkan OAuth." : `Env yang belum diisi: ${info.accurate.missing.join(", ") || "kredensial"}.`}</div>}
        {connected && info.accurate.missingCustomerScopes?.length ? <div className="warnbox mt">Token Accurate belum mencakup izin pelanggan ({info.accurate.missingCustomerScopes.join(", ")}). Klik Hubungkan Accurate lagi supaya nama pembeli bisa dicari dan dibuat di Accurate.</div> : null}
        <p className="small">Redirect: {info.accurate.redirectUri}</p>
        <p className="small mut">Client secret tidak disimpan di kode. Isi ACCURATE_CLIENT_ID dan ACCURATE_CLIENT_SECRET di environment.</p>
        <div className="filters">
          <a className="btn pri" href={preferred ? `/api/accurate/authorize?databaseId=${encodeURIComponent(preferred)}` : "/api/accurate/authorize"}>Hubungkan Accurate</a>
          <ActionButton className="btn" onClick={() => api<{ ok?: boolean; error?: string }>("/api/accurate/test", { method: "POST" }).then(() => setMessage(reportedOk("Koneksi Accurate OK."))).catch((error: Error) => setMessage(reported(error, "Tes koneksi gagal.")))}>Tes koneksi</ActionButton>
          <ActionButton className="btn" onClick={() => api("/api/accurate/disconnect", { method: "POST" }).then(() => location.reload())}>Putuskan</ActionButton>
        </div>
        <div className="mt">{info.accurate.salesPush ? <span className="pill p-ok">Pengiriman penjualan aktif</span> : <span className="pill p-warn">Hanya-baca · penjualan ditahan</span>}</div>
        {info.accurate.salesPush && !settings.accurateDatabaseId ? <div className="warnbox mt">Pengiriman penjualan aktif, tetapi ID database Accurate kosong. Pilih database sebelum sync.</div> : null}
        {preferred ? <div className="note mt">Database dari tautan integrasi Accurate: <b>{preferred}</b>. {savedDatabaseId === preferred ? "Database ini sudah tersimpan." : "Formulir memilih database ini. Klik Simpan untuk menyimpannya."}</div> : null}
        <DatabaseField connected={connected} highlighted={Boolean(preferred)} value={settings.accurateDatabaseId} onChange={(accurateDatabaseId) => setSettings({ ...settings, accurateDatabaseId })} />
        <div className="f mt"><label>Tanggal lapor PPN terakhir</label><input type="date" value={settings.ppnReportDate || ""} onChange={(event) => setSettings({ ...settings, ppnReportDate: event.target.value })} /></div>
        <div className="small mut">Pesanan bertanggal pada atau sebelum tanggal ini sudah tutup buku.</div>
        <div className="f mt"><label>Gudang default</label><input value={settings.defaultWarehouse || ""} placeholder="Utama" onChange={(event) => setSettings({ ...settings, defaultWarehouse: event.target.value })} /></div>
        <div className="small mut">Satu gudang untuk semua baris faktur bila lokasi tidak punya mapping. Isi nama gudang Accurate, biasanya Utama.</div>
        <div className="f mt"><label>Cabang default</label><input value={settings.defaultBranch || ""} onChange={(event) => setSettings({ ...settings, defaultBranch: event.target.value })} /></div>
        <label className="small"><input type="checkbox" checked={settings.requireWarehouse} onChange={(event) => setSettings({ ...settings, requireWarehouse: event.target.checked })} /> Wajibkan gudang bila lokasi terisi</label>
        <div className="f mt"><label>Lokasi Jubelio yang ditarik (satu per baris)</label>
          <textarea rows={8} value={(settings.jubelioLocations ?? []).join("\n")} onChange={(event) => setSettings({ ...settings, jubelioLocations: event.target.value.split("\n").map((line) => line.trim()).filter(Boolean) })} />
        </div>
        <div className="mt"><ActionButton className="btn pri" onClick={() => api("/api/settings", { method: "PUT", body: JSON.stringify(settings) }).then(() => setMessage(reportedOk("Pengaturan disimpan."))).catch((error: Error) => setMessage(reported(error, "Gagal menyimpan pengaturan.")))}>Simpan</ActionButton></div>
      </div>
      <div className="card">
        <h3>Pelanggan & gudang</h3>
        <p className="small">Faktur memakai nama pembeli pada pesanan. Nama yang sudah ada di Accurate dipakai nomornya. Nama yang belum ada dibuat, lalu disimpan supaya tidak dicari ulang. Mapping channel atau toko tidak dipakai lagi.</p>
        <div className="f mt"><label>Nomor pelanggan default</label><input value={settings.defaultCustomerNo} onChange={(event) => setSettings({ ...settings, defaultCustomerNo: event.target.value })} /></div>
        <div className="f mt"><label>Nama pelanggan default</label><input value={settings.defaultCustomerName} onChange={(event) => setSettings({ ...settings, defaultCustomerName: event.target.value })} /></div>
        <p className="small mut">Pelanggan default hanya dipakai bila pesanan tidak punya nama pembeli. Gudang dicocokkan ke lokasi Jubelio bila ada; selain itu dipakai gudang default.</p>
        {settings.locationMappings.map((row, index) => (
          <div key={row.id} className="filters" style={{ marginBottom: 6 }}>
            <input value={row.lokasiGudang} onChange={(event) => setSettings({ ...settings, locationMappings: settings.locationMappings.map((item, i) => i === index ? { ...item, lokasiGudang: event.target.value } : item) })} />
            <input value={row.warehouseName} onChange={(event) => setSettings({ ...settings, locationMappings: settings.locationMappings.map((item, i) => i === index ? { ...item, warehouseName: event.target.value } : item) })} />
          </div>
        ))}
      </div>
      {message ? <div className="note">{message}</div> : null}
      <div className="card mt">
        <h3>Aturan ke Accurate · Cancel / Retur / Tutup buku</h3>
        <ol className="rules">
          <li>Cancel belum tutup buku: status CANCELED di web, penjualan dihapus saat sync. Tidak di-soft-delete.</li>
          <li>Cancel sudah tutup buku: tidak diproses otomatis. Finance menangani manual, lalu Abaikan.</li>
          <li>Retur Case 1 balik semua: harga web tetap. Belum tutup buku = hapus penjualan. Sudah tutup buku = buat Retur.</li>
          <li>Retur Case 2/3: pesanan asal tetap berharga dan diproses seperti Case 1. Admin membuat no-R di Jubelio (harga 0, channel Internal, toko Barang Hilang); aplikasi tidak membuat pesanan -R.</li>
          <li>Pesanan yang sudah sync tidak bisa dihapus. {info.accurate.salesPush ? "Pengiriman penjualan ke Accurate sedang aktif." : "Pengiriman jual/retur ditahan sampai ACCURATE_SALES_PUSH=enabled."}</li>
        </ol>
      </div>
    </div>
  );
}

export function JubelioView() {
  const [info, setInfo] = useState<{ configured: boolean; email: string } | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  useEffect(() => {
    api<{ configured: boolean; email: string }>("/api/jubelio/test").then(setInfo).catch((error: Error) => setMessage(error.message));
  }, []);
  return (
    <div>
      <div className="pagehead">
        <div className="desc">Akun Jubelio untuk menarik pesanan dan master item. Rahasia tidak ditampilkan.</div>
        <div className="actions">
          <ActionButton className="btn" onClick={() => api("/api/jubelio/test", { method: "POST" }).then(() => setMessage(reportedOk("Koneksi Jubelio OK."))).catch((error: Error) => setMessage(reported(error, "Tes koneksi gagal.")))}>Tes koneksi</ActionButton>
        </div>
      </div>
      {message ? <div className="note" style={{ marginBottom: 12 }}>{message}</div> : null}
      <div className="grid g2">
        <div className="card">
          <h3>Akun {info?.configured ? <span className="pill p-ok">Terhubung</span> : <span className="pill p-warn">Belum diisi</span>}</h3>
          <p className="small">Email: {info?.email || "—"}</p>
          <p className="small mut">Password dan token tidak pernah ditampilkan di halaman ini.</p>
        </div>
        <div className="card">
          <h3>Jadwal otomatis</h3>
          <table><tbody>
            <tr><td>Harian</td><td>16:00 WIB</td><td>H-1 s/d H-3</td></tr>
            <tr><td>Mingguan</td><td>Minggu 23:59 WIB</td><td>H-4 s/d H-28</td></tr>
            <tr><td>Lanjutan</td><td>Setiap 5 menit</td><td>job yang belum selesai</td></tr>
            <tr><td>Tombol Sync</td><td>Master Data › Pesanan</td><td>H-1 saja</td></tr>
          </tbody></table>
        </div>
      </div>
    </div>
  );
}
