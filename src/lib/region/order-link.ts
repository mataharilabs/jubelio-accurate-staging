import { emptyPesananFilters, pesananSearchParams } from "@/lib/domain/order-list";
import { lastNDays } from "@/lib/domain/phase3";
import { foldRegion, sameRegion } from "@/lib/region/names";

export type GeoCountRow = { province: string; city: string; orders: number };

export type GeoPairNames = {
  provinceRaw: string;
  provinceOfficial: string;
  cityRaw: string;
  cityOfficial: string;
  /** Other raw spellings merged into the same row. Each count row is still added once. */
  variants?: { provinceRaw: string; cityRaw: string }[];
};

function provinceNames(input: GeoPairNames): string[] {
  return uniqueText([input.provinceRaw, ...(input.variants ?? []).map((row) => row.provinceRaw), input.provinceOfficial]);
}

function cityNames(input: GeoPairNames): string[] {
  return uniqueText([input.cityRaw, ...(input.variants ?? []).map((row) => row.cityRaw), input.cityOfficial]);
}

/**
 * Tautan /pesanan untuk satu pasangan provinsi/kota.
 * Memuat nilai mentah dan resmi: pesanan sebelum mapping menyimpan mentah,
 * pesanan setelah mapping menyimpan nama resmi.
 *
 * Batasan: parsePesananSearch memecah provinces dan cities lewat splitList
 * pada koma. Nilai yang mengandung koma tidak bisa dikirim lewat kontrak URL
 * itu, jadi tautannya disembunyikan (pemanggil menampilkan "—").
 */
export function geoOrdersHref(input: GeoPairNames): string | null {
  const provinces = provinceNames(input);
  const cities = cityNames(input);
  if ([...provinces, ...cities].some((value) => value.includes(","))) return null;
  if (!provinces.length && !cities.length) return null;
  const filters = emptyPesananFilters();
  filters.dataStatus = "all";
  filters.provinces = provinces.join(",");
  filters.cities = cities.join(",");
  const range = lastNDays(30);
  filters.from = range.from;
  filters.to = range.to;
  filters.preset = "d30";
  const params = pesananSearchParams(filters, true);
  const query = params.toString();
  return query ? `/pesanan?${query}` : null;
}

function uniqueText(values: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    const text = value.trim();
    if (!text || seen.has(text)) continue;
    seen.add(text);
    out.push(text);
  }
  return out;
}

/**
 * Cocok bila sameRegion benar. foldRegion membuang nilai yang seluruhnya
 * berada di dalam tanda kurung, sehingga dua catatan berbeda bisa terlipat
 * menjadi string kosong. Untuk kasus itu cocokkan teks aslinya.
 */
export function regionCountHit(candidate: string, stored: string): boolean {
  const left = candidate.trim();
  const right = stored.trim();
  if (!left || !right) return false;
  if (!sameRegion(left, right)) return false;
  if (!foldRegion(left) || !foldRegion(right)) return left.toLowerCase() === right.toLowerCase();
  return true;
}

/** Jumlah pesanan yang provinsi dan kotanya cocok dengan mentah atau resmi. Satu baris hitungan hanya dijumlah sekali. */
export function matchGeoOrderCount(pair: GeoPairNames, counts: readonly GeoCountRow[]): number {
  const provinces = provinceNames(pair);
  const cities = cityNames(pair);
  if (!provinces.length && !cities.length) return 0;
  let total = 0;
  for (const row of counts) {
    const provinceOk = provinces.length
      ? provinces.some((item) => regionCountHit(item, row.province))
      : !row.province.trim();
    // Tanpa kota, tautan /pesanan tidak mengirim cities, jadi daftarnya
    // mencakup semua kota di provinsi itu. Hitungan mengikuti tautan itu.
    const cityOk = cities.length
      ? cities.some((item) => regionCountHit(item, row.city))
      : true;
    if (provinceOk && cityOk) total += row.orders;
  }
  return total;
}
