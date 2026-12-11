import { describe, expect, it } from "vitest";
import { AppError } from "@/lib/errors";
import {
  checkCatalogName,
  deleteCatalogItem,
  type CatalogDeleteStore,
  type CatalogKind,
  type CatalogRef,
} from "@/lib/products/catalog-rules";

type Product = { sku: string; categoryId: string | null; brandId: string | null; active: boolean };

/** In-memory store with the same rules as the database layer. */
function memoryStore(items: Record<CatalogKind, CatalogRef[]>, products: Product[]) {
  const log: string[] = [];
  const field = (kind: CatalogKind) => (kind === "brands" ? "brandId" : "categoryId") as "brandId" | "categoryId";
  const store: CatalogDeleteStore = {
    async getItem(kind, id) {
      return items[kind].find((row) => row.id === id) ?? null;
    },
    async countProducts(kind, id) {
      return products.filter((product) => product[field(kind)] === id).length;
    },
    async moveProducts(kind, from, to) {
      log.push("move " + kind + " " + from + " -> " + to);
      let moved = 0;
      for (const product of products) {
        if (product[field(kind)] === from) {
          product[field(kind)] = to;
          moved += 1;
        }
      }
      return moved;
    },
    async setActive(kind, id, active) {
      log.push("active " + kind + " " + id + " " + active);
      const row = items[kind].find((item) => item.id === id);
      if (row) row.active = active;
    },
  };
  return { store, log, items, products };
}

function fixture() {
  return memoryStore(
    {
      categories: [
        { id: "c1", name: "Sabun Mandi", active: true },
        { id: "c2", name: "Sampo", active: true },
        { id: "c3", name: "Lama", active: false },
        { id: "c4", name: "Kosong", active: true },
      ],
      brands: [
        { id: "b1", name: "Alpha", active: true },
        { id: "b2", name: "Beta", active: true },
      ],
    },
    [
      { sku: "S1", categoryId: "c1", brandId: "b1", active: true },
      { sku: "S2", categoryId: "c1", brandId: "b1", active: false },
      { sku: "S3", categoryId: "c2", brandId: "b2", active: true },
      { sku: "S4", categoryId: null, brandId: null, active: true },
    ],
  );
}

async function message(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    return (error as Error).message;
  }
  return "";
}

describe("delete category or brand with reassign", () => {
  it("moves every product (including deleted ones) to the target, then soft-deletes", async () => {
    const { store, log, items, products } = fixture();
    const result = await deleteCatalogItem(store, { kind: "categories", id: "c1", replacementId: "c2" });
    expect(result.moved).toBe(2);
    expect(result.replacement?.name).toBe("Sampo");
    expect(products.filter((product) => product.categoryId === "c2").map((product) => product.sku)).toEqual(["S1", "S2", "S3"]);
    expect(products.some((product) => product.categoryId === "c1")).toBe(false);
    expect(items.categories.find((row) => row.id === "c1")?.active).toBe(false);
    expect(log).toEqual(["move categories c1 -> c2", "active categories c1 false"]);
  });

  it("brands work the same way and leave categories alone", async () => {
    const { store, products } = fixture();
    const result = await deleteCatalogItem(store, { kind: "brands", id: "b1", replacementId: "b2" });
    expect(result.moved).toBe(2);
    expect(products.map((product) => product.brandId)).toEqual(["b2", "b2", "b2", null]);
    expect(products.map((product) => product.categoryId)).toEqual(["c1", "c1", "c2", null]);
  });

  it("requires a replacement while products still use it, and changes nothing without one", async () => {
    const { store, log, items } = fixture();
    expect(await message(deleteCatalogItem(store, { kind: "categories", id: "c1" }))).toMatch(/pengganti/);
    expect(await message(deleteCatalogItem(store, { kind: "categories", id: "c1", replacementId: "  " }))).toMatch(/pengganti/);
    expect(log).toEqual([]);
    expect(items.categories[0]?.active).toBe(true);
  });

  it("rejects itself, a deleted item and an unknown item as the replacement", async () => {
    const { store, log, items } = fixture();
    expect(await message(deleteCatalogItem(store, { kind: "categories", id: "c1", replacementId: "c1" }))).toMatch(/yang lain/);
    expect(await message(deleteCatalogItem(store, { kind: "categories", id: "c1", replacementId: "c3" }))).toMatch(/sudah dihapus/);
    expect(await message(deleteCatalogItem(store, { kind: "categories", id: "c1", replacementId: "nope" }))).toMatch(/tidak ditemukan/);
    expect(await message(deleteCatalogItem(store, { kind: "brands", id: "b1", replacementId: "c2" }))).toMatch(/tidak ditemukan/);
    expect(log).toEqual([]);
    expect(items.categories[0]?.active).toBe(true);
  });

  it("an unused item is deleted without a replacement, and nothing moves", async () => {
    const { store, log, products } = fixture();
    const result = await deleteCatalogItem(store, { kind: "categories", id: "c4" });
    expect(result).toEqual({ moved: 0, replacement: null });
    expect(log).toEqual(["active categories c4 false"]);
    expect(products.map((product) => product.categoryId)).toEqual(["c1", "c1", "c2", null]);
  });

  it("an unused item ignores a replacement that was sent", async () => {
    const { store, log } = fixture();
    const result = await deleteCatalogItem(store, { kind: "categories", id: "c4", replacementId: "c1" });
    expect(result.moved).toBe(0);
    expect(log).toEqual(["active categories c4 false"]);
  });

  it("an item that is missing or already deleted cannot be deleted again", async () => {
    const { store } = fixture();
    expect(await message(deleteCatalogItem(store, { kind: "categories", id: "c3" }))).toMatch(/sudah dihapus/);
    expect(await message(deleteCatalogItem(store, { kind: "categories", id: "zzz" }))).toMatch(/tidak ditemukan/);
  });
});

describe("name rules", () => {
  const rows: CatalogRef[] = [
    { id: "1", name: "Sabun Mandi", active: true },
    { id: "2", name: "Lama", active: false },
  ];

  it("trims and collapses spaces, and rejects an empty name", () => {
    expect(checkCatalogName(rows, "  Sampo   Anak ")).toBe("Sampo Anak");
    expect(() => checkCatalogName(rows, "   ")).toThrow(/kosong/);
  });

  it("rejects a duplicate, ignoring case, but not the item itself", () => {
    expect(() => checkCatalogName(rows, "sabun  mandi")).toThrow(/sudah dipakai/);
    expect(checkCatalogName(rows, "SABUN MANDI", "1")).toBe("SABUN MANDI");
  });

  it("a name held by a deleted item points to Pulihkan", () => {
    expect(() => checkCatalogName(rows, "lama")).toThrow(/Pulihkan/);
  });
});
