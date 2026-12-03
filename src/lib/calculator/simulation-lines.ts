import { formatDeduction, type ChannelSimulation } from "@/lib/domain/profit-calculator";
import { formatNumber, rp } from "@/lib/format";

export type SimulationLine = {
  label: string;
  value: string;
  tone?: string;
  /** Signed rupiah in the seller waterfall. Omitted lines are reference or result only. */
  amount?: number;
};

function moneyTone(value: number): string {
  if (value > 0) return "up";
  if (value < 0) return "dn";
  return "";
}

function deduction(label: string, amount: number): SimulationLine {
  return { label, value: formatDeduction(amount), amount: amount ? -amount : 0 };
}

/**
 * Seller side of the full simulation.
 * Revenue is the reference for percent fees and percent profit.
 * The waterfall starts at nilai penjualan before the voucher and sums to totalProfit.
 */
export function sellerSimulationLines(row: ChannelSimulation): SimulationLine[] {
  const margin = row.marginPct == null ? "—" : `${formatNumber(row.marginPct, 2)}% dari revenue`;
  return [
    { label: "Revenue", value: rp(row.nilaiPenjualan) },
    { label: "Nilai penjualan sebelum voucher", value: rp(row.purchaseValue), amount: row.purchaseValue },
    deduction("Bagian voucher ditanggung penjual", row.sellerVoucher),
    deduction("HPP", row.hppTotal),
    deduction("Admin", row.adminFee),
    deduction("Pembayaran", row.paymentFee),
    deduction("Layanan/program", row.serviceFee),
    deduction("Tetap per pesanan (ongkir ditanggung penjual)", row.fixedFee),
    deduction("Biaya packing", row.packingFee),
    deduction("Marketing", row.marketing),
    deduction("Komisi afiliasi", row.affiliateFee),
    { label: "Subsidi platform (tidak mengurangi profit)", value: rp(row.platformVoucher) },
    { label: "Profit diterima penjual", value: `${rp(row.totalProfit)} · ${margin}`, tone: moneyTone(row.totalProfit) },
    { label: "Laba per unit", value: rp(row.profitPerUnit), tone: moneyTone(row.profitPerUnit) },
  ];
}

export function sellerWaterfallSum(lines: SimulationLine[]): number {
  return lines.reduce((total, line) => total + (line.amount ?? 0), 0);
}
