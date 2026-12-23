"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Pager, usePageSize } from "@/components/ui/pager";
import { SyncJobBlock } from "@/components/sync-jobs-card";
import { api } from "@/lib/api-client";
import { pollDelayMs, type SyncJobsResponse } from "@/lib/sync-jobs/view";

function problem(reason: unknown): string {
  return reason instanceof Error ? reason.message : "Permintaan gagal.";
}

export function SyncJobsListView() {
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize, hydrated] = usePageSize("sync-jobs", 25);
  const [data, setData] = useState<SyncJobsResponse>({ jobs: [], items: [], openNos: [] });
  const [failed, setFailed] = useState<string | null>(null);
  const [clock, setClock] = useState(() => Date.now());
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!hydrated) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        const next = await api<SyncJobsResponse>(`/api/sync/jobs?page=${page}&pageSize=${pageSize}`);
        if (cancelled) return;
        setData(next);
        setFailed(null);
        setClock(next.serverTime ? Date.parse(next.serverTime) : Date.now());
        setLoading(false);
        timer = setTimeout(poll, pollDelayMs(next.jobs, next.openCount));
      } catch (err) {
        if (cancelled) return;
        setFailed(problem(err));
        setLoading(false);
        timer = setTimeout(poll, 30_000);
      }
    };
    poll();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [hydrated, page, pageSize]);

  const total = data.total ?? data.jobs.length;

  return (
    <div>
      <div className="pagehead">
        <div className="desc">Semua job sync ke Accurate, terbaru dulu. Buka detail untuk melihat hasil atau error per pesanan.</div>
        <div className="actions">
          <Link className="btn" href="/sync">Kembali ke Pesanan</Link>
        </div>
      </div>
      <div className="tablecard">
        <div className="th3"><b>Semua job sync</b> <span className="small mut">{data.openCount ? `${data.openCount} job masih aktif` : "Tidak ada job aktif"}</span></div>
        {failed ? <div className="warnbox small" style={{ margin: 8 }}>{failed}</div> : null}
        {loading && !data.jobs.length ? <div className="small mut" style={{ padding: 8 }}>Memuat job sync…</div> : null}
        {!loading && !data.jobs.length && !failed ? <div className="small mut" style={{ padding: 8 }}>Belum ada job sync.</div> : null}
        {data.jobs.map((job) => <SyncJobBlock key={job.id} job={job} items={data.items} nowMs={clock} />)}
        <Pager page={page} pageSize={pageSize} total={total} shown={data.jobs.length} onPage={setPage} onPageSize={(size) => { setPageSize(size); setPage(0); }} />
      </div>
    </div>
  );
}
