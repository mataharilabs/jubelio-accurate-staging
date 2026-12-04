import { describe, expect, it } from "vitest";
import { itemMatchesLocations, ordersMatchingLocations } from "@/lib/jubelio/adapter";
import { catalogSkusOnWebOrders, webOrderLinesFromVersions } from "@/lib/jubelio/bundle-scope";

describe("location filter before bundle capture", () => {
  const locations = ["Lintas Sby"];

  it("keeps an allowed bundle and drops another location, including case and surrounding space", () => {
    const orders = ordersMatchingLocations([
      {
        location_name: "Lintas Sby",
        items: [
          { item_id: 1, is_bundle: true, item_code: "PAKET", loc_name: "Lintas Sby" },
          { item_id: 2, is_bundle: true, item_code: "BUNDLE-MG-TP-GREY-3.25", loc_name: "East Java & Co" },
          { item_id: 3, is_bundle: true, item_code: "LAIN", loc_name: "lintas sby" },
          { item_id: 4, is_bundle: true, item_code: "SPASI", loc_name: "Lintas Sby " },
        ],
      },
    ], locations);
    expect(orders.flatMap((order) => order.items?.map((item) => item.item_code))).toEqual(["PAKET"]);
    expect(itemMatchesLocations({ loc_name: "" }, { location_name: "Lintas Sby" }, locations)).toBe(true);
    expect(itemMatchesLocations({ loc_name: "" }, { location_name: "East Java & Co" }, locations)).toBe(false);
  });

  it("drops every item when the list is empty, and keeps every item when the list is omitted", () => {
    const orders = [{ location_name: "Lintas Sby", items: [{ item_code: "PAKET", loc_name: "Lintas Sby" }] }];
    expect(ordersMatchingLocations(orders, [])).toEqual([]);
    expect(ordersMatchingLocations(orders, null)).toEqual(orders);
  });
});

describe("catalog SKUs eligible for the bobot button", () => {
  it("keeps a bundle sold on a web order and skips a catalog-only other brand", () => {
    const allowed = catalogSkusOnWebOrders({
      catalogSkus: ["PAKET", "BUNDLE-MG-TP-GREY-3.25"],
      lines: [
        { sku: "A", bundleKey: "PAKET-A" },
        { sku: "B", bundleKey: null },
      ],
    });
    expect([...allowed]).toEqual(["PAKET"]);
  });

  it("keeps a bundle SKU stored on the line when components were not expanded", () => {
    const allowed = catalogSkusOnWebOrders({
      catalogSkus: ["PAKET"],
      lines: [{ sku: "PAKET", bundleKey: null }],
    });
    expect(allowed.has("PAKET")).toBe(true);
  });

  it("strips that line's component, not a longer suffix from another paket", () => {
    const allowed = catalogSkusOnWebOrders({
      catalogSkus: ["PAKET", "PAKET-X", "BEECN-650-4X125"],
      lines: [
        { sku: "A", bundleKey: "PAKET-X-A" },
        { sku: "40100083-01", bundleKey: "BEECN-650-4X125-40100083-01" },
      ],
    });
    expect([...allowed].sort()).toEqual(["BEECN-650-4X125", "PAKET-X"]);
  });

  it("ignores lines on a superseded order version", () => {
    const lines = webOrderLinesFromVersions([
      { isCurrent: true, lines: [{ sku: "A", bundleKey: "PAKET-A" }] },
      { isCurrent: false, lines: [{ sku: "GREY", bundleKey: "BUNDLE-MG-TP-GREY-3.25-GREY" }] },
    ]);
    const allowed = catalogSkusOnWebOrders({
      catalogSkus: ["PAKET", "BUNDLE-MG-TP-GREY-3.25"],
      lines,
    });
    expect([...allowed]).toEqual(["PAKET"]);
  });
});
