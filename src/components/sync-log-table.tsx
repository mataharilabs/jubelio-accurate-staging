import { syncLogActionLabel, type SyncLogRow } from "@/lib/domain/sync-log";
import { syncLogEmptyText } from "@/lib/domain/sync-queue";

function stamp(value?: string | null) {
  if (!value) return "—";
  return value.slice(0, 16).replace("T", " ");
}

export function SyncLogTable({
  rows,
  loading,
  failed,
  emptyFiltered,
  onRetry,
}: {
  rows: SyncLogRow[];
  loading: boolean;
  failed: boolean;
  emptyFiltered?: boolean;
  onRetry?: () => void;
}) {
  return (
    <div className="tscroll"><table className="small cards"><thead><tr><th>Waktu</th><th>Oleh</th><th>Aksi</th><th>No pesanan</th><th>Keterangan</th></tr></thead><tbody>
      {rows.map((entry, index) => (
        <tr key={`${entry.at}-${entry.noPesanan}-${index}`}>
          <td data-label="Waktu">{stamp(entry.at)}</td>
          <td data-label="Oleh">{entry.actor || "—"}</td>
          <td data-label="Aksi"><span className={`pill ${entry.action === "ignore" ? "p-gray" : entry.action === "blocked" ? "p-warn" : "p-info"}`}>{syncLogActionLabel(entry)}</span></td>
          <td data-label="No">{entry.noPesanan}</td>
          <td data-label="Keterangan" className="small" style={{ whiteSpace: "normal", maxWidth: 520 }}>{entry.note}</td>
        </tr>
      ))}
      {!loading && !rows.length ? (
        <tr>
          <td colSpan={5} className={failed ? "empty" : "mut"}>
            {failed ? syncLogEmptyText(true) : emptyFiltered ? "Tidak ada log untuk filter ini." : syncLogEmptyText(false)}
            {failed && onRetry ? <button type="button" className="btn sm" style={{ marginLeft: 8 }} onClick={onRetry}>Coba lagi</button> : null}
          </td>
        </tr>
      ) : null}
    </tbody></table></div>
  );
}
