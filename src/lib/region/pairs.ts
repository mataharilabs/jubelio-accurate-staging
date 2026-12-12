import type { CityMapRow, ProvinceMapRow, ReviewItem } from "@/lib/db/types";
import { isMappingPending } from "@/lib/domain/phase3";
import { foldRegion, regionKey, sameRegion, suggestCity, suggestProvince } from "@/lib/region/names";

/** One Jubelio spelling folded into a merged row. */
export type GeoVariant = {
  provinceRaw: string;
  cityRaw: string;
  pending: boolean;
};

export type GeoPair = {
  key: string;
  provinceRaw: string;
  cityRaw: string;
  provinceOfficial: string;
  cityOfficial: string;
  mappedAt: string | null;
  pending: boolean;
  provinceSuggestion: string;
  citySuggestion: string;
  /** Every raw spelling that shares this row's compact key. The representative comes first. */
  variants: GeoVariant[];
};

/**
 * Row key: both names through regionKey (NFKC, no NUL, trimmed, lower case, without spaces and . - ( ) /).
 * "D KI Jakarta" and "DKI  Jakarta" share a key. "Kota Blitar" and "Kab. Blitar" do not.
 */
export function geoPairKey(province: string, city: string): string {
  return `${regionKey(province)}\u0000${regionKey(city)}`;
}

export type GeoRecommendation = {
  provinceRaw: string;
  cityRaw: string;
  provinceOfficial: string;
  cityOfficial: string;
};

/** A pending row whose province and city can be filled from the app's suggestion. */
export function recommendationOf(row: Pick<GeoPair, "pending" | "provinceRaw" | "cityRaw" | "provinceOfficial" | "cityOfficial" | "provinceSuggestion" | "citySuggestion">): GeoRecommendation | null {
  if (!row.pending) return null;
  const provinceRaw = row.provinceRaw.trim();
  const cityRaw = row.cityRaw.trim();
  if (!provinceRaw) return null;
  const provinceSuggestion = row.provinceSuggestion.trim();
  const citySuggestion = row.citySuggestion.trim();
  const suggested = Boolean(provinceSuggestion || (cityRaw && citySuggestion));
  if (!suggested) return null;
  const provinceOfficial = row.provinceOfficial.trim() || provinceSuggestion;
  const cityOfficial = cityRaw ? (row.cityOfficial.trim() || citySuggestion) : "";
  if (!provinceOfficial) return null;
  if (cityRaw && !cityOfficial) return null;
  return { provinceRaw, cityRaw, provinceOfficial, cityOfficial };
}

/**
 * Save payload for one merged row: the same standard names for every raw spelling,
 * so Setujui or Simpan maps all variants at once.
 */
export function geoSaveItems(
  row: Pick<GeoPair, "provinceRaw" | "cityRaw"> & { variants?: GeoVariant[] },
  official: { provinceOfficial: string; cityOfficial: string },
): GeoRecommendation[] {
  const variants = row.variants?.length ? row.variants : [{ provinceRaw: row.provinceRaw, cityRaw: row.cityRaw, pending: true }];
  const seen = new Set<string>();
  const out: GeoRecommendation[] = [];
  for (const variant of variants) {
    const provinceRaw = variant.provinceRaw.trim();
    const cityRaw = variant.cityRaw.trim();
    const exact = `${provinceRaw}\u0000${cityRaw}`;
    if (seen.has(exact)) continue;
    seen.add(exact);
    out.push({
      provinceRaw,
      cityRaw,
      provinceOfficial: official.provinceOfficial.trim(),
      cityOfficial: cityRaw ? official.cityOfficial.trim() : "",
    });
  }
  return out;
}

function later(left?: string | null, right?: string | null): string | null {
  const a = left || "";
  const b = right || "";
  if (!a && !b) return null;
  return a > b ? a : b;
}

type Single = Omit<GeoPair, "key" | "variants">;

function words(value: string): number {
  const folded = foldRegion(value);
  return folded ? folded.split(" ").length : 0;
}

/** Cleanest spelling first: equal to the standard name, then fewest broken words, then alphabetical. */
function representativeOrder(a: Single, b: Single): number {
  const exactA = a.provinceRaw === a.provinceOfficial && (!a.cityRaw || a.cityRaw === a.cityOfficial) ? 0 : 1;
  const exactB = b.provinceRaw === b.provinceOfficial && (!b.cityRaw || b.cityRaw === b.cityOfficial) ? 0 : 1;
  if (exactA !== exactB) return exactA - exactB;
  const wordsA = words(a.provinceRaw) + words(a.cityRaw);
  const wordsB = words(b.provinceRaw) + words(b.cityRaw);
  if (wordsA !== wordsB) return wordsA - wordsB;
  return a.provinceRaw.localeCompare(b.provinceRaw, "id") || a.cityRaw.localeCompare(b.cityRaw, "id");
}

/**
 * One row per Jubelio province + city, with spelling variants merged by geoPairKey.
 * A spelling is pending only when its own province or city map is missing or unapproved,
 * or when its own city review is still open. A province-wide review does not mark city rows.
 * A merged row is pending when any of its spellings is pending.
 */
export function buildGeoPairs(input: {
  provinces: ProvinceMapRow[];
  cities: CityMapRow[];
  reviews: ReviewItem[];
}): GeoPair[] {
  const singles = new Map<string, Single>();
  const provinceFor = (raw: string) => input.provinces.find((row) => row.raw === raw) ?? input.provinces.find((row) => sameRegion(row.raw, raw));
  const cityFor = (provinceRaw: string, cityRaw: string) =>
    input.cities.find((row) => row.provinceRaw === provinceRaw && row.cityRaw === cityRaw)
    ?? input.cities.find((row) => sameRegion(row.provinceRaw, provinceRaw) && sameRegion(row.cityRaw, cityRaw));

  const add = (provinceRaw: string, cityRaw: string) => {
    const provinceName = provinceRaw.trim();
    const cityName = cityRaw.trim();
    if (!provinceName && !cityName) return;
    const exact = `${provinceName}\u0000${cityName}`;
    if (singles.has(exact)) return;
    const province = provinceName ? provinceFor(provinceName) : undefined;
    const city = cityName ? cityFor(provinceName, cityName) : undefined;
    const provinceOfficial = province?.official.trim() ?? "";
    const cityOfficial = city?.official.trim() ?? "";
    const openCity = cityName
      ? input.reviews.some((review) => review.status === "open" && review.kind === "city" && sameRegion(review.detail.province || "", provinceName) && sameRegion(review.detail.city || review.rawKey, cityName))
      : false;
    const provincePending = provinceName ? (province ? isMappingPending(province) || !provinceOfficial : true) : false;
    const cityPending = cityName ? (city ? isMappingPending(city) || !cityOfficial : true) || openCity : false;
    const pending = provincePending || cityPending;
    const mappedAt = pending
      ? null
      : cityName
        ? later(province?.mappedAt, city?.mappedAt)
        : (province?.mappedAt ?? null);
    singles.set(exact, {
      provinceRaw: provinceName,
      cityRaw: cityName,
      provinceOfficial,
      cityOfficial,
      mappedAt,
      pending,
      provinceSuggestion: provinceName ? (suggestProvince(provinceName, input.provinces).official ?? "") : "",
      citySuggestion: cityName ? (suggestCity(provinceName, cityName, input.provinces, input.cities).official ?? "") : "",
    });
  };

  for (const city of input.cities) add(city.provinceRaw, city.cityRaw);
  for (const review of input.reviews) {
    if (review.status !== "open") continue;
    if (review.kind === "city") add(review.detail.province || "", review.detail.city || review.rawKey);
    if (review.kind === "province") {
      const raw = review.detail.province || review.rawKey;
      const covered = [...singles.values()].some((row) => sameRegion(row.provinceRaw, raw) && row.cityRaw);
      if (!covered) add(raw, "");
    }
  }
  for (const province of input.provinces) {
    const covered = [...singles.values()].some((row) => sameRegion(row.provinceRaw, province.raw));
    if (!covered) add(province.raw, "");
  }

  const groups = new Map<string, Single[]>();
  for (const single of singles.values()) {
    const key = geoPairKey(single.provinceRaw, single.cityRaw);
    const list = groups.get(key);
    if (list) list.push(single);
    else groups.set(key, [single]);
  }

  const rows: GeoPair[] = [];
  for (const [key, list] of groups) {
    list.sort(representativeOrder);
    const head = list[0];
    const pending = list.some((row) => row.pending);
    const firstFilled = (pick: (row: Single) => string) => pick(head) || list.map(pick).find(Boolean) || "";
    rows.push({
      key,
      provinceRaw: head.provinceRaw,
      cityRaw: head.cityRaw,
      provinceOfficial: firstFilled((row) => row.provinceOfficial),
      cityOfficial: head.cityRaw ? firstFilled((row) => row.cityOfficial) : "",
      mappedAt: pending ? null : list.reduce<string | null>((acc, row) => later(acc, row.mappedAt), null),
      pending,
      provinceSuggestion: firstFilled((row) => row.provinceSuggestion),
      citySuggestion: head.cityRaw ? firstFilled((row) => row.citySuggestion) : "",
      variants: list.map((row) => ({ provinceRaw: row.provinceRaw, cityRaw: row.cityRaw, pending: row.pending })),
    });
  }

  return rows.sort((a, b) => a.provinceRaw.localeCompare(b.provinceRaw, "id") || a.cityRaw.localeCompare(b.cityRaw, "id"));
}

export function countPendingGeo(pairs: GeoPair[]): number {
  return pairs.filter((row) => row.pending).length;
}
