import { describe, expect, it } from "vitest";
import type { BundleRecord } from "@/lib/jubelio/adapter";
import { bundleRecordFromPayload, componentsFromJubelio, draftsForBundleOrders, itemLooksLikeBundle, stampBundleIdentity } from "@/lib/jubelio/bundle-catalog";

describe("Jubelio bundle catalog", () => {
  it("reads qty and prefers sell_price over price", () => {
    expect(componentsFromJubelio([
      { item_code: "A", qty: "2", sell_price: "1000", price: 5 },
      { item_code: "B", qty: 0, qty_in_base: 4, price: 250 },
      { item_code: "  ", qty: 1, price: 9 },
      { item_code: "C" },
    ])).toEqual([
      { sku: "A", qty: 2, price: 1000 },
      { sku: "B", qty: 4, price: 250 },
      { sku: "C", qty: 1, price: null },
    ]);
    expect(componentsFromJubelio({ bundles: [] })).toEqual([]);
  });

  it("matches the bundle SKU itself and ignores a component nested under another paket", () => {
    const body = {
      data: [{
        item_id: 7,
        item_code: "BDL",
        item_name: "Paket",
        bundles: [{ item_id: 70, item_code: "COMP", item_name: "Komponen", qty: 4, sell_price: 8000 }],
      }],
    };
    expect(bundleRecordFromPayload(body, "BDL")?.item_id).toBe(7);
    expect(bundleRecordFromPayload(body, "COMP")).toBeNull();
    expect(bundleRecordFromPayload({ item_id: 7, item_code: "BDL", bundles: [] }, "BDL")).toBeNull();
    expect(itemLooksLikeBundle(body, "BDL")).toBe(true);
    expect(itemLooksLikeBundle(body, "COMP")).toBe(false);
    expect(itemLooksLikeBundle({ data: [{ item_id: 7, item_code: "BDL", is_bundle: true, bundles: [] }] }, "BDL")).toBe(true);
  });

  it("stamps the order SKU and builds one draft from the cached component list", () => {
    const known = new Map<number, BundleRecord>([
      [7, { item_id: 7, bundles: [{ item_code: "A", qty: 1, sell_price: 100 }, { item_code: "B", qty: 1, sell_price: 300 }] }],
    ]);
    const orders = [{ items: [{ is_bundle: true, item_id: 7, item_code: "PAKET", description: "Nama paket" }] }];
    expect(stampBundleIdentity(orders, known).map((row) => row.item_code)).toEqual(["PAKET"]);
    expect(known.get(7)?.item_name).toBe("Nama paket");
    expect(draftsForBundleOrders(orders, known)).toEqual([
      {
        bundleSku: "PAKET",
        basis: "price",
        components: [
          { sku: "A", qty: 1, weightPct: 25 },
          { sku: "B", qty: 1, weightPct: 75 },
        ],
      },
    ]);
    expect(stampBundleIdentity(orders, known)).toEqual([]);
  });
});
