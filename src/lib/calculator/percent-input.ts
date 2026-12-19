import type { AmountMode } from "@/lib/domain/profit-calculator";

function num(value: string): number | null {
  if (!value.trim()) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Jumlah unit: kosong atau tidak valid dihitung sebagai 1. Angka 0 yang diketik tetap 0. */
export function parseQuantity(value: string): number {
  const parsed = num(value);
  return parsed == null ? 1 : parsed;
}

export type PercentField = { label: string; mode: AmountMode; value: string; zerosSales?: boolean };

/**
 * Peringatan untuk input persen di atas 100.
 * Diskon penjual dan voucher persen dibatasi 100% oleh perhitungan (pctPoints),
 * sehingga harga setelah diskon menjadi 0 tanpa penjelasan apa pun di layar.
 */
export function percentOverLimitWarnings(fields: PercentField[]): string[] {
  const warnings: string[] = [];
  for (const field of fields) {
    if (field.mode !== "percent") continue;
    const parsed = num(field.value);
    if (parsed == null || parsed <= 100) continue;
    const shown = parsed.toLocaleString("id-ID", { maximumFractionDigits: 2 });
    const effect = field.zerosSales
      ? " Perhitungan membatasinya ke 100%, jadi harga setelah diskon menjadi Rp0 dan Gross Revenue Seller menjadi Rp0."
      : "";
    warnings.push(
      field.label + " " + shown + "% melebihi 100%." + effect +
        " Jika maksudnya nominal rupiah (Rp" + shown + "), pindahkan tombol % ke Rp.",
    );
  }
  return warnings;
}
