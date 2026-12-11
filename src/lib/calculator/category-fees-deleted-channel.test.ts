import { describe, expect, it } from "vitest";
import { categoryFeeSet, feeStatusFor, orphanCategoryFees, type CategoryFeeRow, type FeeChannel } from "@/lib/calculator/category-fees";

/**
 * Deleting a channel in Master Channel Penjualan is a soft delete of the channel only. The fee rows of
 * the category stay (category_channel_fees is never touched), so nothing outside Price List and Calculator
 * loses a fee, and restoring the channel brings its fee back.
 */
const shopee: FeeChannel = { id: "c1", name: "Shopee" };
const tiktok: FeeChannel = { id: "c2", name: "TikTok Shop" };
const rows: CategoryFeeRow[] = [
  { channel: "Shopee", channelId: "c1", adminPct: 8, paymentPct: 2, servicePct: 1, fixedPerOrder: 1000 },
  { channel: "TikTok Shop", channelId: "c2", adminPct: 6, paymentPct: 1, servicePct: 1, fixedPerOrder: 0 },
];

describe("channel dihapus", () => {
  it("fee kategori channel yang dihapus tetap ada di data, hanya tidak dipakai Price List/Calculator", () => {
    const afterDelete = [shopee];
    const set = categoryFeeSet(rows, afterDelete);
    expect(set.fees.map((fee) => fee.channel)).toEqual(["Shopee"]);
    expect(set.complete).toBe(true);
    expect(feeStatusFor("cat", new Map([["cat", rows]]), afterDelete).status).toBe("ok");
    const orphans = orphanCategoryFees(rows, afterDelete);
    expect(orphans).toHaveLength(1);
    expect(orphans[0]).toMatchObject({ channel: "TikTok Shop", adminPct: 6 });
  });

  it("dipulihkan: tidak ada fee yang hilang", () => {
    expect(orphanCategoryFees(rows, [shopee, tiktok])).toEqual([]);
    expect(categoryFeeSet(rows, [shopee, tiktok]).fees[1]).toMatchObject({ channel: "TikTok Shop", adminPct: 6 });
  });

  it("baris lama tanpa channel_id dicocokkan lewat nama; tanpa channel aktif semuanya tersimpan", () => {
    const legacy: CategoryFeeRow[] = [{ channel: " shopee ", adminPct: 5, paymentPct: 0, servicePct: 0, fixedPerOrder: 0 }];
    expect(orphanCategoryFees(legacy, [shopee])).toEqual([]);
    expect(orphanCategoryFees(rows, [])).toHaveLength(2);
    expect(orphanCategoryFees(undefined, [shopee])).toEqual([]);
  });
});
