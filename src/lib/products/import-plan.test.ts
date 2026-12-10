import { describe, expect, it } from "vitest";
import { planProductImport, type ImportExisting } from "@/lib/products/import-plan";

const categories = [{ id: "c-sabun", name: "Sabun Mandi", active: true }, { id: "c-old", name: "Kesehatan", active: false }, { id: "c-health", name: "Kesehatan", active: true }];
const brands = [{ id: "b-bee", name: "Bee", active: true }];
const existing: ImportExisting[] = [
  { sku: "A-1", name: "Sabun A", categoryId: "c-old", brandId: "b-bee", active: true },
  { sku: "A-2", name: "Sabun B", categoryId: null, brandId: null, active: false },
];

describe("Master Produk Excel import", () => {
  it("sets known categories by name, case-insensitive, preferring active ones", () => {
    const plan = planProductImport([{ SKU: "A-1", Kategori: "sabun mandi" }, { SKU: "A-2", Kategori: "KESEHATAN" }], { categories, brands, existing, skipExisting: false });
    expect(plan.items.map((item) => [item.sku, item.categoryId])).toEqual([["A-1", "c-sabun"], ["A-2", "c-health"]]);
  });

  it("keeps the current category, brand, name, and status when the cell is empty or unknown, and reports unknown names", () => {
    const plan = planProductImport([{ SKU: "A-1", Nama: "", Kategori: "", Merek: "Lebah" }, { SKU: "A-2", Kategori: "Snack" }], { categories, brands, existing, skipExisting: false });
    const [a1, a2] = plan.items;
    expect(a1).toMatchObject({ sku: "A-1", name: "Sabun A", categoryId: undefined, brandId: undefined, active: true });
    expect(a2).toMatchObject({ sku: "A-2", categoryId: undefined, active: false });
    expect(plan.unknownCategories).toEqual(["Snack"]);
    expect(plan.unknownBrands).toEqual(["Lebah"]);
  });

  it("clears on purpose with '-', starts new SKUs without a category, and reads HPP", () => {
    const plan = planProductImport([{ SKU: "A-1", Kategori: "-", Merek: "-" }, { SKU: "N-1", Nama: "Baru", HPP: "12500" }, { SKU: "N-2", HPP: "-5" }], { categories, brands, existing, skipExisting: false });
    expect(plan.items[0]).toMatchObject({ categoryId: null, brandId: null });
    expect(plan.items[1]).toMatchObject({ sku: "N-1", name: "Baru", categoryId: null, brandId: null, active: true, hpp: 12_500 });
    expect(plan.items[2]).toMatchObject({ sku: "N-2", name: "N-2", hpp: null });
  });

  it("skips existing SKUs when asked, ignores rows without SKU, and lets the last row win", () => {
    const plan = planProductImport([{ SKU: "A-1", Kategori: "Sabun Mandi" }, { SKU: "" }, { SKU: "N-1", Kategori: "Kesehatan" }, { SKU: "N-1", Kategori: "Sabun Mandi" }], { categories, brands, existing, skipExisting: true });
    expect(plan.skipped).toBe(1);
    expect(plan.items).toHaveLength(1);
    expect(plan.items[0]).toMatchObject({ sku: "N-1", categoryId: "c-sabun" });
  });
});
