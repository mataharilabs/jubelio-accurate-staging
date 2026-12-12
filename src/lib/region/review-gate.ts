import type { CityMapRow, ProvinceMapRow, ReviewItem } from "@/lib/db/types";
import { isMappingPending } from "@/lib/domain/phase3";
import { sameProvinceScope, sameRegion } from "@/lib/region/names";

type NewReview = Omit<ReviewItem, "id" | "status">;

function approved<T extends { official: string; needsReview: boolean; mappedAt?: string | null }>(rows: T[]): boolean {
  const usable = rows.filter((row) => row.official.trim() && !isMappingPending(row));
  if (!usable.length) return false;
  const officials = new Set(usable.map((row) => row.official.trim()));
  return officials.size === 1;
}

/** True when the Jubelio province already has an approved standard name. */
export function provinceApproved(provinces: ProvinceMapRow[], raw: string): boolean {
  if (!raw.trim()) return false;
  return approved(provinces.filter((row) => row.raw === raw || sameRegion(row.raw, raw)));
}

/** True when the Jubelio province + city already has an approved standard city. */
export function cityApproved(provinces: ProvinceMapRow[], cities: CityMapRow[], provinceRaw: string, cityRaw: string): boolean {
  if (!cityRaw.trim()) return false;
  return approved(cities.filter((row) =>
    (row.cityRaw === cityRaw || sameRegion(row.cityRaw, cityRaw))
    && (row.provinceRaw === provinceRaw || sameProvinceScope(row.provinceRaw, provinceRaw, provinces))));
}

/**
 * Reviews an import may write. A review that already exists (open or resolved) is never
 * written again, so a resolved review is not re-opened. A province or city review whose
 * map row is already approved is skipped.
 */
export function reviewsToInsert(
  items: NewReview[],
  existing: Pick<ReviewItem, "kind" | "rawKey">[],
  provinces: ProvinceMapRow[],
  cities: CityMapRow[],
): NewReview[] {
  const known = new Set(existing.map((row) => `${row.kind}\u0000${row.rawKey}`));
  const out: NewReview[] = [];
  for (const item of items) {
    const key = `${item.kind}\u0000${item.rawKey}`;
    if (known.has(key)) continue;
    if (item.kind === "province" && provinceApproved(provinces, item.detail.province || item.rawKey)) continue;
    if (item.kind === "city" && cityApproved(provinces, cities, item.detail.province ?? "", item.detail.city || item.rawKey)) continue;
    known.add(key);
    out.push(item);
  }
  return out;
}
