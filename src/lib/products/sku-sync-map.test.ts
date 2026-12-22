import { describe, expect, it } from "vitest";
import {
  applyHppMultiplier,
  mapInvoiceLine,
  mappedInvoiceLines,
  parseSkuSyncMapInput,
  resolveSkuMap,
  SEEDED_SKU_SYNC_MAPS,
  skuMapIndex,
  upgradeLegacyBagusSeedUnit,
  usableAccurateCost,
} from "@/lib/products/sku-sync-map";

const maps = skuMapIndex(SEEDED_SKU_SYNC_MAPS);

describe("SKU sync map", () => {
  it("defaults an unmapped SKU to the same Accurate SKU, unit dasar, qty 1, rasio 1", () => {
    expect(resolveSkuMap("MRI001001L", maps)).toEqual({
      sku: "MRI001001L",
      accurateSku: "MRI001001L",
      accurateItemType: "single",
      accurateUnitName: null,
      accurateQty: 1,
      costSourceSku: "MRI001001L",
      hppUnitMultiplier: 1,
    });
  });

  it("maps Mirai Box and multiplies HPP by 3", () => {
    const mirai = resolveSkuMap("MRI001002L", maps);
    expect(mirai).toMatchObject({ accurateSku: "MRI001002L", accurateItemType: "single", accurateUnitName: "Box", accurateQty: 1, costSourceSku: "MRI001002L", hppUnitMultiplier: 3 });
    expect(applyHppMultiplier(3500, mirai.hppUnitMultiplier)).toBe(10500);
    expect(mapInvoiceLine({ sku: "MRI001002L", qty: 2, unitPrice: 20000 }, maps)).toEqual({
      sku: "MRI001002L",
      itemNo: "MRI001002L",
      quantity: 2,
      unitPrice: 20000,
      itemUnitName: "Box",
    });
  });

  it("keeps Bagus Group SKUs on the invoice and pulls HPP from the parent Persediaan SKU", () => {
    const group = resolveSkuMap("BGSSRA700BR", maps);
    expect(group).toMatchObject({ accurateSku: "BGSSRA700BR", accurateItemType: "group", accurateUnitName: null, accurateQty: 1, costSourceSku: "BGSSRA700", hppUnitMultiplier: 1 });
    expect(mapInvoiceLine({ sku: "BGSSRA700HT", qty: 1, unitPrice: 12000 }, maps)).toMatchObject({ itemNo: "BGSSRA700HT", itemUnitName: null });
    expect(mappedInvoiceLines([{ sku: "BGSSRA700BR", qty: 4 }], maps)).toEqual([{ sku: "BGSSRA700BR", qty: 4 }]);
    const groups = SEEDED_SKU_SYNC_MAPS.filter((row) => row.accurateItemType === "group");
    expect(groups).toHaveLength(11);
    expect(groups.every((row) => row.accurateUnitName == null)).toBe(true);
    expect(SEEDED_SKU_SYNC_MAPS.find((row) => row.sku === "MRI001002L")?.accurateUnitName).toBe("Box");
    const legacy = { ...SEEDED_SKU_SYNC_MAPS.find((row) => row.sku === "BGSSRA700HT")!, accurateUnitName: "Pcs" };
    expect(upgradeLegacyBagusSeedUnit(legacy).accurateUnitName).toBeNull();
    expect(upgradeLegacyBagusSeedUnit({ ...legacy, accurateUnitName: "PCS" }).accurateUnitName).toBe("PCS");
    expect(upgradeLegacyBagusSeedUnit({ ...SEEDED_SKU_SYNC_MAPS[0], accurateUnitName: "Box" }).accurateUnitName).toBe("Box");
  });

  it("treats Accurate 0 as missing HPP and rejects a non-positive qty or rasio", () => {
    expect(usableAccurateCost(0)).toBe(false);
    expect(usableAccurateCost(null)).toBe(false);
    expect(usableAccurateCost(3500)).toBe(true);
    expect(() => parseSkuSyncMapInput({ sku: "X", accurateQty: 0 })).toThrow(/Qty Accurate/);
    expect(() => parseSkuSyncMapInput({ sku: "X", hppUnitMultiplier: -1 })).toThrow(/Rasio HPP/);
    expect(parseSkuSyncMapInput({ sku: " FLIMTY ", accurateItemType: "Group", accurateUnitName: " Box " })).toMatchObject({
      sku: "FLIMTY",
      accurateSku: "FLIMTY",
      accurateItemType: "group",
      accurateUnitName: "Box",
      accurateQty: 1,
      hppUnitMultiplier: 1,
    });
  });
});
