"use client";

import type { MouseEvent } from "react";
import type { LossAnalysis, LossCause } from "@/lib/domain/loss-cause";
import { lossDrillSearch, type PesananFilters } from "@/lib/domain/order-list";
import { formatNumber, numId, rp } from "@/lib/format";

const CAUSE_CLASS: Record<LossCause, string> = {
  "Diskon besar": "p-bad",
  "Biaya platform tinggi": "p-bad",
  "HPP belum lengkap": "p-warn",
  "Harga jual di bawah HPP": "p-bad",
};

function pct(ratio: number): string {
  return `${formatNumber(ratio * 100, 1)}%`;
}

function feePct(ratio: number | null): string {
  if (ratio == null || !Number.isFinite(ratio)) return "—";
  return pct(ratio);
}

export function LossAnalysisPanel({
  analysis,
  filters,
  excludePpn,
  onOpen,
}: {
  analysis: LossAnalysis;
  filters: PesananFilters;
  excludePpn: boolean;
  onOpen: (event: MouseEvent<HTMLElement>, href: string) => void;
}) {
  const stores = analysis.byStoreChannel.slice(0, 25);
  const skus = analysis.bySku.slice(0, 25);
  const lossShare = analysis.allOrders > 0 ? analysis.orders / analysis.allOrders : 0;
  return (
    <div className="card" style={{ marginBottom: 12 }}>
      <h3>Analisis pesanan rugi <small>profit &lt; 0 · revenue − HPP − biaya platform</small></h3>
      <div className="warnbox">
        <b>{numId(analysis.orders)} pesanan rugi</b>
        {" · total kerugian "}
        <b className="dn">{rp(Math.abs(analysis.loss))}</b>
        {" · "}
        {pct(lossShare)} dari {numId(analysis.allOrders)} pesanan pada filter ini.
      </div>
      <p className="mut" style={{ margin: "10px 0 0", fontSize: 12.5 }}>
        Penyebab satu label per pesanan. Diskon = (penjualan kotor − revenue) / penjualan kotor.
        <b> Diskon besar</b> bila diskon &gt; 20% atau diskon adalah kontributor rupiah terbesar.
        <b> Biaya platform tinggi</b> bila biaya/revenue &gt; 20% atau biaya adalah kontributor terbesar.
        <b> HPP belum lengkap</b> menang bila ada harga pokok 0 atau kosong.
        Sisanya <b>harga jual di bawah HPP</b>.
        Harga jual aman = HPP per unit / (1 − rata-rata % biaya channel itu), dibulatkan ke atas. Itu revenue minimum per unit sesudah diskon.
        {excludePpn ? " Exclude PPN aktif: revenue dan HPP tanpa PPN, biaya platform tidak diubah." : ""}
      </p>
      {analysis.orders === 0 ? <div className="note mt">Tidak ada pesanan rugi pada filter ini.</div> : null}
      {analysis.causes.length ? (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 12 }}>
          {analysis.causes.map((row) => (
            <div key={row.cause} className="card" style={{ padding: "8px 12px", minWidth: 160 }}>
              <span className={`pill ${CAUSE_CLASS[row.cause]}`}>{row.cause}</span>
              <div style={{ marginTop: 6 }}><b>{numId(row.orders)}</b> pesanan · <span className="dn">{rp(Math.abs(row.loss))}</span></div>
              <div className="mut">{pct(row.share)} dari kerugian</div>
            </div>
          ))}
        </div>
      ) : null}
      {stores.length ? (
        <>
          <h3 className="mt">Per toko dan channel <small>diurutkan dari kerugian terbesar{analysis.byStoreChannel.length > stores.length ? ` · ${stores.length} dari ${analysis.byStoreChannel.length}` : ""}</small></h3>
          <div className="tscroll">
            <table className="small">
              <thead>
                <tr>
                  <th>Toko</th>
                  <th>Channel</th>
                  <th className="n">Pesanan rugi</th>
                  <th className="n">Total kerugian</th>
                  <th className="n">Bagian kerugian</th>
                  <th className="n">% dari pesanan</th>
                </tr>
              </thead>
              <tbody>
                {stores.map((row) => {
                  const href = lossDrillSearch(filters, { store: row.store, channel: row.channel });
                  return (
                    <tr key={`${row.store}\0${row.channel}`} style={{ cursor: "pointer" }} onClick={(event) => onOpen(event, href)}>
                      <td><a href={href} onClick={(event) => { event.stopPropagation(); onOpen(event, href); }}>{row.store || "—"}</a></td>
                      <td>{row.channel || "—"}</td>
                      <td className="n">{numId(row.lossOrders)}</td>
                      <td className="n dn">{rp(Math.abs(row.loss))}</td>
                      <td className="n">{pct(row.share)}</td>
                      <td className="n">{pct(row.lossPct)} <span className="mut">({numId(row.lossOrders)}/{numId(row.allOrders)})</span></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      ) : null}
      {skus.length ? (
        <>
          <h3 className="mt">Per produk <small>kerugian baris SKU pada pesanan rugi · diurutkan dari kerugian terbesar{analysis.bySku.length > skus.length ? ` · ${skus.length} dari ${analysis.bySku.length}` : ""}</small></h3>
          <div className="tscroll">
            <table className="small">
              <thead>
                <tr>
                  <th>SKU</th>
                  <th className="n">Pesanan rugi</th>
                  <th className="n">Total kerugian</th>
                  <th className="n">Bagian kerugian</th>
                  <th className="n">% dari pesanan</th>
                  <th className="n">Harga jual aman</th>
                </tr>
              </thead>
              <tbody>
                {skus.map((row) => {
                  const href = lossDrillSearch(filters, { sku: row.sku });
                  return (
                    <tr key={row.sku} style={{ cursor: "pointer" }} onClick={(event) => onOpen(event, href)}>
                      <td>
                        <a href={href} onClick={(event) => { event.stopPropagation(); onOpen(event, href); }}>{row.sku}</a>
                        <div className="mut">{row.name || "—"}</div>
                      </td>
                      <td className="n">{numId(row.lossOrders)}</td>
                      <td className="n dn">{rp(Math.abs(row.loss))}</td>
                      <td className="n">{pct(row.share)}</td>
                      <td className="n">{pct(row.lossPct)} <span className="mut">({numId(row.lossOrders)}/{numId(row.allOrders)})</span></td>
                      <td className="n">
                        {row.breakEven == null ? (row.hppMissing ? "HPP belum lengkap" : "—") : (
                          <>
                            {rp(row.breakEven)}
                            <div className="mut">{row.channel || "—"} · biaya {feePct(row.feeRatio)}</div>
                            {row.hppMissing ? <div className="pill p-warn">sebagian HPP kosong</div> : null}
                          </>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="mut" style={{ margin: "8px 0 0", fontSize: 12 }}>
            Bagian kerugian SKU memakai profit baris (revenue − HPP − bagian biaya SKU) dan bisa tidak berjumlah 100%, karena baris yang untung pada pesanan yang sama tidak ikut. Klik baris untuk membuka Master Pesanan dengan filter Rugi dan toko/channel atau SKU itu.
          </p>
        </>
      ) : null}
    </div>
  );
}
