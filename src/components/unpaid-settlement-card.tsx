"use client";

import { useEffect, useState } from "react";
import { reported, Spinner } from "@/components/ui/feedback";
import { api } from "@/lib/api-client";
import { settlementSummaryQuery, unpaidSettlementHref, type SettlementScope } from "@/lib/domain/settlement";
import type { SettlementSummary } from "@/lib/fees/service";
import { numId, rp } from "@/lib/format";

export function useSettlementSummary(scope: SettlementScope | null, revision = 0) {
  const [summary, setSummary] = useState<SettlementSummary | null>(null);
  const [loading, setLoading] = useState(Boolean(scope));
  const [error, setError] = useState<string | null>(null);
  const key = scope ? settlementSummaryQuery(scope).toString() : "";

  useEffect(() => {
    if (!scope || !key) {
      setSummary(null);
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    api<SettlementSummary>(`/api/fees/settlement-summary?${key}`, { signal: controller.signal })
      .then((result) => {
        if (controller.signal.aborted) return;
        setSummary(result);
        setError(null);
      })
      .catch((err: Error) => {
        if (controller.signal.aborted || err.name === "AbortError") return;
        setSummary(null);
        setError(reported(err, "Gagal memuat data"));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => { controller.abort(); };
    // `key` is the serialized scope, so a new object with the same filters does not refetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, revision]);

  return { summary, loading, error };
}

export function UnpaidSettlementCard({
  scope,
  summary,
  loading,
  error,
  onRetry,
}: {
  scope: SettlementScope;
  summary: SettlementSummary | null;
  loading: boolean;
  error: string | null;
  onRetry?: () => void;
}) {
  const totalHref = unpaidSettlementHref(scope);
  const unpaid = summary?.unpaid;
  return (
    <div className="card mt">
      <h3>Belum ada settlement</h3>
      <p className="small mut">
        {scope.includeReturns
          ? "Status Retur dipilih, jadi pesanan retur yang belum ada settlement ikut dihitung. Batal tetap tidak masuk."
          : "Bukan retur dan bukan batal."}
        {" "}Revenue bukan nol, tanpa baris di order_fees maupun order_payments. Angka ini sama dengan jumlah pesanan di Master Pesanan untuk filter yang sama.
        {scope.excludePpn ? " Revenue tanpa PPN (÷ 1,11)." : ""}
      </p>
      {error ? (
        <div className="warnbox">
          Gagal memuat data. {error}
          {onRetry ? <div className="mt"><button type="button" className="btn sm" onClick={onRetry}>Coba lagi</button></div> : null}
        </div>
      ) : null}
      {loading && !unpaid && !error ? <div className="table-loading" role="status"><Spinner /> Menghitung pesanan…</div> : null}
      {unpaid && !error ? (
        <>
          <a href={totalHref} className="mt" style={{ display: "inline-block" }}>
            <b>{numId(unpaid.orders)} pesanan</b>
            <span className="mut"> · revenue {rp(unpaid.revenue)}</span>
          </a>
          <div className="tscroll mt" style={{ maxHeight: 280 }}>
            <table className="small cards">
              <thead><tr><th>Toko</th><th>Channel</th><th className="n">Pesanan</th><th className="n">Revenue</th></tr></thead>
              <tbody>
                {unpaid.groups.map((row) => (
                  <tr key={`${row.storeName}:${row.channel}`}>
                    <td data-label="Toko"><a href={unpaidSettlementHref(scope, { store: row.storeName, channel: row.channel })}>{row.storeName || "—"}</a></td>
                    <td data-label="Channel">{row.channel || "—"}</td>
                    <td data-label="Pesanan" className="n">{numId(row.orders)}</td>
                    <td data-label="Revenue" className="n">{rp(row.revenue)}</td>
                  </tr>
                ))}
                {!unpaid.groups.length ? <tr><td colSpan={4} className="mut">Tidak ada pesanan tanpa settlement pada filter ini.</td></tr> : null}
              </tbody>
            </table>
          </div>
        </>
      ) : null}
    </div>
  );
}

export function UnpaidSettlementPanel({ scope }: { scope: SettlementScope }) {
  const [revision, setRevision] = useState(0);
  const state = useSettlementSummary(scope, revision);
  return <UnpaidSettlementCard scope={scope} {...state} onRetry={() => setRevision((value) => value + 1)} />;
}
