"use client";

import { formatDeduction, type ChannelSimulation } from "@/lib/domain/profit-calculator";
import { sellerSimulationLines } from "@/lib/calculator/simulation-lines";
import { formatNumber, rp } from "@/lib/format";
import { STATUS_LABEL, type ChannelResult } from "@/lib/price-lists/model";

export const REVENUE_HINT = "Revenue = Gross Revenue Seller / jumlah unit. Gross Revenue Seller = nilai pembelian − porsi voucher ditanggung penjual. Nilai pembelian = harga jual × unit − diskon toko (nominal Rp sekali per pesanan). Subsidi voucher platform tidak mengurangi Gross Revenue Seller.";

export function moneyClass(value: number): string {
  if (value > 0) return "up";
  if (value < 0) return "dn";
  return "";
}

function VoucherPill({ applies, ignored = false }: { applies: boolean; ignored?: boolean }) {
  if (ignored) return <span className="pill p-warn">Voucher diabaikan</span>;
  return (
    <span className="pill" style={{ background: applies ? "var(--okb)" : "var(--badb)", color: applies ? "var(--ok)" : "var(--bad)" }}>
      {applies ? "Voucher berlaku" : "Voucher tidak berlaku"}
    </span>
  );
}

/** Tabel Perkiraan profit per channel. Channels not ticked Dijual are not in results. */
export function ProfitTable({ results, excludePpn, targetMarginPct }: { results: ChannelResult[]; excludePpn: boolean; targetMarginPct: number }) {
  if (!results.length) return <div className="note">Belum ada channel yang dicentang Dijual.</div>;
  return (
    <div className="tscroll">
      <table className="cards">
        <thead>
          <tr>
            <th>Channel</th>
            <th className="n">Nilai jual</th>
            <th className="n">Qty</th>
            <th>Status</th>
            <th>Voucher</th>
            <th className="n">{excludePpn ? "Gross Revenue Seller (tanpa PPN)" : "Gross Revenue Seller"}</th>
            <th className="n">{excludePpn ? "HPP / unit (tanpa PPN)" : "HPP / unit"}</th>
            <th className="n">Laba / unit</th>
            <th className="n" title={REVENUE_HINT}>Margin (% revenue)</th>
            <th className="n">Laba total</th>
            <th className="n">Harga impas</th>
          </tr>
        </thead>
        <tbody>
          {results.map((result) => {
            const sim = result.simulation;
            if (!sim) {
              return (
                <tr key={result.channel.id} className={result.status === "belowMoq" ? "deleted" : ""}>
                  <td data-label="Channel">{result.channel.name}</td>
                  <td className="n" data-label="Nilai jual">{result.price > 0 ? rp(result.price) : "—"}</td>
                  <td className="n" data-label="Qty">{formatNumber(result.quantity, 0)}{result.status === "belowMoq" ? <div className="small mut">MoQ {formatNumber(result.row.moq, 0)}</div> : null}</td>
                  <td data-label="Status" colSpan={8}><span className="pill p-warn">{STATUS_LABEL[result.status]}</span> <span className="mut">—</span></td>
                </tr>
              );
            }
            return (
              <tr key={result.channel.id}>
                <td data-label="Channel">{result.channel.name}</td>
                <td className="n" data-label="Nilai jual">{rp(result.price)}</td>
                <td className="n" data-label="Qty">{formatNumber(result.quantity, 0)}</td>
                <td data-label="Status">
                  <span className="pill" style={{ background: sim.feasible ? "var(--okb)" : "var(--badb)", color: sim.feasible ? "var(--ok)" : "var(--bad)" }}>{sim.verdict}</span>
                  {result.belowTarget ? <div><span className="pill p-bad">Di bawah target {formatNumber(targetMarginPct, 2)}%</span></div> : null}
                </td>
                <td data-label="Voucher"><VoucherPill applies={sim.voucherApplies} ignored={sim.voucherIgnored} /></td>
                <td className="n" data-label="Gross Revenue Seller">{rp(sim.excludePpn ? sim.revenueBasis : sim.grossRevenueSeller)}</td>
                <td className="n" data-label="HPP / unit">{rp(sim.hpp)}</td>
                <td className={"n " + moneyClass(sim.profitPerUnit)} data-label="Laba / unit">{rp(sim.profitPerUnit)}</td>
                <td className={"n " + (sim.marginPct == null ? "" : moneyClass(sim.marginPct))} data-label="Margin">{sim.marginPct == null ? "—" : formatNumber(sim.marginPct, 2) + "%"}</td>
                <td className={"n " + moneyClass(sim.totalProfit)} data-label="Laba total">{rp(sim.totalProfit)}</td>
                <td className="n" data-label="Harga impas">{sim.breakEvenPrice == null ? "Tidak tercapai" : rp(sim.breakEvenPrice)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function MoneyLine({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", gap: 12, padding: "2px 0" }}>
      <span className="mut">{label}</span>
      <span className={tone || ""}>{value}</span>
    </div>
  );
}

/** Rincian lengkap satu channel (sama dengan Calculator sebelumnya). */
export function Breakdown({ row }: { row: ChannelSimulation }) {
  return (
    <div className="card" style={{ padding: 12 }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <b>{row.channel}</b>
        <VoucherPill applies={row.voucherApplies} ignored={row.voucherIgnored} />
      </div>
      <div className="small" style={{ marginTop: 8, display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 16 }}>
        <div>
          <b>Sisi pembeli</b>
          <MoneyLine label="Harga jual / unit" value={rp(row.sellingPrice)} />
          <MoneyLine label="Jumlah unit" value={formatNumber(row.quantity, 0)} />
          <MoneyLine label="Subtotal" value={rp(row.sellingPrice * row.quantity)} />
          <MoneyLine label={row.discountMode === "nominal" ? "Diskon toko (Rp per pesanan)" : "Diskon toko"} value={formatDeduction(row.sellerDiscountTotal)} />
          <MoneyLine label="Nilai pembelian" value={rp(row.purchaseValue)} />
          <MoneyLine label="Diskon voucher co-funded" value={formatDeduction(row.voucherDiscount)} />
          <MoneyLine label="Yang dibayar pembeli" value={rp(row.buyerPays)} tone="up" />
        </div>
        <div>
          <b>Sisi penjual</b>
          <p className="mut">Persen biaya platform, marketing, dan afiliasi dihitung dari Gross Revenue Seller (nilai pembelian − porsi voucher penjual). Subsidi voucher platform tidak mengurangi dasar biaya maupun profit. Margin % memakai Gross Revenue Seller sebagai penyebut.{row.excludePpn ? " Exclude PPN aktif: PPN dikeluarkan dari Gross Revenue Seller, dan HPP tanpa PPN (DPP). Biaya tidak dibagi 1,11." : ""}</p>
          {sellerSimulationLines(row).map((line) => <MoneyLine key={line.label} label={line.label} value={line.value} tone={line.tone} />)}
        </div>
      </div>
    </div>
  );
}

/** Download a POST response as a file. */
export async function downloadPost(url: string, body: unknown, filename: string): Promise<void> {
  const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({ error: "Gagal mengunduh." })) as { error?: string };
    throw new Error(payload.error || "Gagal mengunduh.");
  }
  const blob = await response.blob();
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 1500);
}

export function formatUpdated(iso?: string | null): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("id-ID", { timeZone: "Asia/Jakarta", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(date) + " WIB";
}

export function basePath(type: "price_list" | "calculator"): string {
  return type === "calculator" ? "/calculator" : "/price-list";
}

export function apiBase(type: "price_list" | "calculator"): string {
  return type === "calculator" ? "/api/price-lists/calculator" : "/api/price-lists/price-list";
}
