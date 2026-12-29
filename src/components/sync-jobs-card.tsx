"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Pager, usePageSize } from "@/components/ui/pager";
import { api } from "@/lib/api-client";
import type { SyncJob, SyncJobItem } from "@/lib/sync-jobs/store";
import { otherActiveJobsHint } from "@/lib/sync-jobs/query";
import { ITEM_STATUS_LABEL, isOpenJob, jobProgressText, jobStatusLabel } from "@/lib/sync-jobs/view";

function stamp(value?: string | null) {
  if (!value) return "—";
  return new Date(value).toLocaleString("id-ID", { timeZone: "Asia/Jakarta", dateStyle: "short", timeStyle: "medium" });
}

export function SyncJobBlock({ job, items, nowMs }: { job: SyncJob; items: SyncJobItem[]; nowMs: number }) {
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = usePageSize(`job-items-${job.id}`, 25);
  const [mine, setMine] = useState<SyncJobItem[]>(items.filter((item) => item.jobId === job.id));
  const [total, setTotal] = useState(mine.length);
  useEffect(() => {
    if (!open) return;
    api<{ items: SyncJobItem[]; total: number }>(`/api/sync/jobs?jobId=${encodeURIComponent(job.id)}&itemPage=${page}&itemPageSize=${pageSize}`)
      .then((result) => { setMine(result.items); setTotal(result.total); })
      .catch(() => undefined);
  }, [open, job.id, page, pageSize]);
  const pct = job.total ? Math.round((job.doneCount / job.total) * 100) : 100;
  return (
    <div className="card" style={{ margin: 8, padding: 10 }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
        <div className="small">
          <b>{stamp(job.createdAt)}</b> · {job.createdBy} · <span className={`pill ${isOpenJob(job) ? "p-info" : job.failCount ? "p-warn" : "p-ok"}`}>{jobStatusLabel(job, nowMs)}</span>
        </div>
        <button type="button" className="btn sm" onClick={() => setOpen((value) => !value)}>{open ? "Tutup detail" : "Detail per pesanan"}</button>
      </div>
      <div className="small" style={{ marginTop: 6 }} role="status">{jobProgressText(job)}</div>
      <div aria-hidden="true" style={{ height: 6, background: "var(--line, #e5e7eb)", borderRadius: 3, marginTop: 4 }}>
        <div style={{ width: `${pct}%`, height: 6, background: job.failCount ? "var(--warn, #b54708)" : "var(--ok, #067647)", borderRadius: 3 }} />
      </div>
      {job.error ? <div className="small" style={{ marginTop: 4, whiteSpace: "normal" }}>{job.error}</div> : null}
      {open ? (
        <div className="tscroll" style={{ maxHeight: 260, marginTop: 8 }}>
          <table className="small">
            <thead><tr><th>No pesanan</th><th>Tindakan</th><th>Status</th><th>Keterangan</th></tr></thead>
            <tbody>
              {mine.map((item) => (
                <tr key={item.noPesanan}>
                  <td>{item.noPesanan}</td>
                  <td>{item.plannedAction ?? "—"}</td>
                  <td><span className={`pill ${item.status === "berhasil" ? "p-ok" : item.status === "gagal" ? "p-bad" : item.status === "dilewati" ? "p-gray" : "p-info"}`}>{ITEM_STATUS_LABEL[item.status]}</span></td>
                  <td style={{ whiteSpace: "normal", maxWidth: 420 }}>{item.error || item.note || (item.accurateNumber ? `Faktur ${item.accurateNumber}` : "")}</td>
                </tr>
              ))}
              {!mine.length ? <tr><td colSpan={4} className="mut">Tidak ada detail pesanan untuk job ini.</td></tr> : null}
            </tbody>
          </table>
          <Pager page={page} pageSize={pageSize} total={total} shown={mine.length} onPage={setPage} onPageSize={(next) => { setPageSize(next); setPage(0); }} />
        </div>
      ) : null}
    </div>
  );
}

/** AJ-43: newest background sync job on the Sinkron page, with live progress while it is open. */
export function SyncJobsCard({
  jobs,
  items,
  nowMs,
  failed,
  otherActive = 0,
}: {
  jobs: SyncJob[];
  items: SyncJobItem[];
  nowMs: number;
  failed: string | null;
  otherActive?: number;
}) {
  const latest = jobs[0] ?? null;
  const hint = otherActiveJobsHint(otherActive);
  return (
    <div className="tablecard" style={{ marginBottom: 12 }}>
      <div className="th3">
        <b>Job sync (background)</b>
        <span className="small mut">berjalan di server, tetap lanjut walau halaman ditutup atau internet putus</span>
        {hint ? <span className="small">{hint}</span> : null}
        <Link className="more-link" href="/sync/job">Lihat semua job</Link>
      </div>
      {failed ? <div className="warnbox small">{failed}</div> : null}
      {!latest && !failed ? <div className="small mut" style={{ padding: 8 }}>Belum ada job sync.</div> : null}
      {latest ? <SyncJobBlock job={latest} items={items} nowMs={nowMs} /> : null}
    </div>
  );
}
