import { describe, expect, it } from "vitest";
import { parsePesananSearch } from "@/lib/domain/order-list";
import { latestRecordedCost, type CostPoint } from "@/lib/products/cost";
import {
  compareProductRows,
  emptyProductFilters,
  mapProductPage,
  normalizeProductPeriod,
  pageProductRows,
  parseProductSearch,
  productExportParams,
  productPesananHref,
  PRODUCT_COLUMNS,
  readProductColumns,
  toggleProductSort,
  type ProductListRow,
} from "@/lib/products/master-list";

function row(patch: Partial<ProductListRow> = {}): ProductListRow {
  return {
    sku: "A",
    name: "Alpha",
    categoryId: null,
    categoryName: null,
    brandId: null,
    brandName: null,
    active: true,
    accurateFound: "unknown",
    hpp: 10,
    hppSource: "accurate",
    hppDate: "2026-11-01",
    hppCarried: false,
    hppUpdatedAt: null,
    firstSoldAt: null,
    ordered: false,
    updatedAt: null,
    updatedBy: null,
    ...patch,
  };
}

describe("product master list", () => {
  const rows = [
    row({ sku: "B", name: "Kedua", hpp: null, hppDate: null, accurateFound: "false" }),
    row({ sku: "A", name: "Pertama", hpp: 10, brandId: "b1", brandName: "Bee" }),
    row({ sku: "C", name: "Ketiga", hpp: 30, categoryId: "c1", categoryName: "Vitamin" }),
  ];

  it("sorts numeric columns with empty HPP last, and pages the result", () => {
    expect(pageProductRows(rows, { ...emptyProductFilters(), sort: "-hpp" }, new Set()).rows.map((item) => item.sku)).toEqual(["C", "A", "B"]);
    expect(pageProductRows(rows, { ...emptyProductFilters(), sort: "hpp" }, new Set()).rows.map((item) => item.sku)).toEqual(["A", "C", "B"]);
    const many = Array.from({ length: 11 }, (_, index) => row({ sku: String(index).padStart(2, "0"), name: `Nama ${index}`, hpp: index }));
    const first = pageProductRows(many, { ...emptyProductFilters(10), sort: "sku" }, new Set());
    expect(first.total).toBe(11);
    expect(first.rows).toHaveLength(10);
    expect(pageProductRows(many, { ...emptyProductFilters(10), sort: "sku", page: 1 }, new Set()).rows.map((item) => item.sku)).toEqual(["10"]);
    expect(compareProductRows(row({ sku: "B", name: "Kedua" }), row({ sku: "A", name: "Pertama" }), "name")).toBeLessThan(0);
  });

  it("keeps the existing gap, brand, and ordered filters", () => {
    const ordered = new Set(["A"]);
    const withOrdered = rows.map((item) => ({ ...item, ordered: ordered.has(item.sku) }));
    const none = pageProductRows(withOrdered, { ...emptyProductFilters(), gap: "noHpp" }, ordered);
    expect(none.rows.map((item) => item.sku)).toEqual(["B"]);
    expect(none.missingAccurate).toBe(1);
    const branded = pageProductRows(withOrdered, { ...emptyProductFilters(), brand: "b1", ordered: "yes" }, ordered);
    expect(branded.rows.map((item) => item.sku)).toEqual(["A"]);
    expect(pageProductRows(withOrdered, { ...emptyProductFilters(), ordered: "no" }, ordered).rows.map((item) => item.sku)).toEqual(["B", "C"]);
  });

  it("reads the URL the same way the list writes it, including the old noHpp flag", () => {
    const parsed = parseProductSearch(new URLSearchParams("q=nutri&brand=none&noHpp=1&sort=-hpp&page=2&limit=50&dataStatus=all&month=2026-11"));
    expect(parsed.gap).toBe("noHpp");
    expect(parsed.brand).toBe("none");
    expect(parsed.sort).toBe("-hpp");
    expect(parsed.page).toBe(2);
    expect(parsed.limit).toBe(50);
    expect(parsed.dataStatus).toBe("all");
    expect(parsed.month).toBe("2026-11");
    expect(productExportParams(parsed).get("noHpp")).toBe("1");
    expect(productExportParams(parsed).get("gap")).toBeNull();
    expect(toggleProductSort("", "hpp")).toBe("-hpp");
    expect(toggleProductSort("-hpp", "hpp")).toBe("hpp");
    expect(toggleProductSort("", "sku")).toBe("-sku");
  });

  it("restores columns from the URL, then local storage, in table order", () => {
    expect(readProductColumns("hpp,sku,nope", null)).toEqual(["sku", "hpp"]);
    expect(readProductColumns(null, JSON.stringify(["updatedAt", "brand"]))).toEqual(["brand", "updatedAt"]);
    expect(readProductColumns(null, null)).toEqual(PRODUCT_COLUMNS.filter((column) => column.defaultVisible).map((column) => column.id));
    expect(readProductColumns(null, null)).not.toContain("hppDate");
  });

  it("links to Master Pesanan for the SKU and the chosen period", () => {
    const href = productPesananHref("SKU 1", "2026-11-01", "2026-11-30");
    expect(href.startsWith("/pesanan?")).toBe(true);
    const parsed = parsePesananSearch(new URLSearchParams(href.slice(href.indexOf("?") + 1)));
    expect(parsed.skus).toBe("SKU 1");
    expect(parsed.from).toBe("2026-11-01");
    expect(parsed.to).toBe("2026-11-30");
    expect(parsed.excludeCancelled).toBe(true);
    expect(parsed.excludeReturns).toBe(false);
    expect(normalizeProductPeriod("", "", "2026-12-15")).toEqual({ from: "2026-11-01", to: "2026-11-30" });
    expect(normalizeProductPeriod("2026-11-30", "2026-11-01")).toEqual({ from: "2026-11-01", to: "2026-11-30" });
  });

  it("coerces a products_page payload and keeps a null HPP", () => {
    const page = mapProductPage({
      total: "2",
      page: 0,
      pageSize: 25,
      month: "2026-12-01",
      missingAccurate: 1,
      rows: [
        { sku: "A", name: "Satu", hpp: "1500.5", hppSource: "manual", active: true, ordered: true, accurateFound: "true" },
        { sku: "B", name: "Dua", hpp: null, active: false },
      ],
    });
    expect(page?.rows[0]?.hpp).toBe(1500.5);
    expect(page?.rows[0]?.ordered).toBe(true);
    expect(page?.rows[1]?.hpp).toBeNull();
    expect(page?.rows[1]?.active).toBe(false);
    expect(page?.missingAccurate).toBe(1);
  });

  it("picks the newest HPP and lets manual win inside that month", () => {
    const costs: CostPoint[] = [
      { sku: "A", periodMonth: "2026-10-01", unitCost: 1, source: "accurate", fetchedAt: "2026-10-02T00:00:00Z" },
      { sku: "A", periodMonth: "2026-11-01", unitCost: 9, source: "accurate", fetchedAt: "2026-11-03T00:00:00Z" },
      { sku: "A", periodMonth: "2026-11-01", unitCost: 8, source: "manual", fetchedAt: "2026-11-02T00:00:00Z" },
    ];
    expect(latestRecordedCost(costs)?.unitCost).toBe(8);
    expect(latestRecordedCost(costs)?.source).toBe("manual");
    expect(latestRecordedCost([])).toBeNull();
  });
});
