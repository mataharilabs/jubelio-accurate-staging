import { formatDeduction, type ChannelSimulation } from "@/lib/domain/profit-calculator";
import { formatNumber, rp } from "@/lib/format";

export type SimulationLine = { label: string; value: string; tone?: string };

function moneyTone(value: number): string {
  if (value > 0) return "up";
  if (value < 0) return "dn";
  return "";
}

/** Seller side of the full simulation. Revenue is the reference before deductions. */
export function sellerSimulationLines(row: ChannelSimulation): SimulationLine[] {
  const margin = row.marginPct == null ? "—" : `${formatNumber(row.marginPct, 2)}% dari revenue`;
  return [
    { label: "Revenue", value: rp(row.nilaiPenjualan) },
    { label: "HPP", value: formatDeduction(row.hppTotal) },
    { label: "Bagian voucher ditanggung penjual", value: formatDeduction(row.sellerVoucher) },
    { label: "Admin", value: formatDeduction(row.adminFee) },
    { label: "Pembayaran", value: formatDeduction(row.paymentFee) },
    { label: "Layanan/program", value: formatDeduction(row.serviceFee) },
    { label: "Tetap per pesanan (ongkir ditanggung penjual)", value: formatDeduction(row.fixedFee) },
    { label: "Biaya packing", value: formatDeduction(row.packingFee) },
    { label: "Marketing", value: formatDeduction(row.marketing) },
    { label: "Komisi afiliasi", value: formatDeduction(row.affiliateFee) },
    { label: "Subsidi platform (tidak mengurangi profit)", value: rp(row.platformVoucher) },
    { label: "Profit diterima penjual", value: `${rp(row.totalProfit)} · ${margin}`, tone: moneyTone(row.totalProfit) },
    { label: "Laba per unit", value: rp(row.profitPerUnit), tone: moneyTone(row.profitPerUnit) },
  ];
}
