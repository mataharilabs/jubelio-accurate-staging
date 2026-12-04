import { describe, expect, it } from "vitest";
import { itemMatchesLocations, ordersMatchingLocations } from "@/lib/jubelio/adapter";
import { catalogSkusOnWebOrders } from "@/lib/jubelio/bundle-scope";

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
      orderSkus: ["A", "B"],
      bundleKeys: ["PAKET-A"],
      componentSkus: ["A", "B", "GREY"],
    });
    expect([...allowed]).toEqual(["PAKET"]);
  });

  it("keeps a bundle SKU stored on the line when components were not expanded", () => {
    const allowed = catalogSkusOnWebOrders({
      catalogSkus: ["PAKET"],
      orderSkus: ["PAKET"],
      bundleKeys: [],
      componentSkus: [],
    });
    expect(allowed.has("PAKET")).toBe(true);
  });
});
