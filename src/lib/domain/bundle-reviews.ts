import type { ReviewItem } from "@/lib/db/types";
import { parentFromBundleKey } from "@/lib/domain/bundle-weight";

export function bobotParentSku(review: Pick<ReviewItem, "kind" | "rawKey" | "detail">): string | null {
  if (review.kind !== "bobot") return null;
  const key = (review.detail.bundleKey || review.rawKey || "").trim();
  const sku = (review.detail.sku || "").trim();
  return parentFromBundleKey(key, sku);
}

export function openBobotReviewsForBundle(reviews: readonly ReviewItem[], bundleSku: string): ReviewItem[] {
  const sku = bundleSku.trim();
  if (!sku) return [];
  return reviews.filter((review) => review.kind === "bobot" && review.status === "open" && bobotParentSku(review) === sku);
}

/** Open bobot reviews whose parent paket does not already have components. */
export function openBobotReviewsWithoutComponents(reviews: readonly ReviewItem[], bundleSkus: ReadonlySet<string>): ReviewItem[] {
  return reviews.filter((review) => {
    if (review.kind !== "bobot" || review.status !== "open") return false;
    const parent = bobotParentSku(review);
    return !parent || !bundleSkus.has(parent);
  });
}

export async function resolveBundleBobotReviews(
  store: { listReviews(): Promise<ReviewItem[]>; resolveReview(id: string): Promise<void> },
  bundleSku: string,
): Promise<number> {
  const matches = openBobotReviewsForBundle(await store.listReviews(), bundleSku);
  for (const review of matches) await store.resolveReview(review.id);
  return matches.length;
}
