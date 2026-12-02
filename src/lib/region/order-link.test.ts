import { describe, expect, it } from "vitest";
import { parsePesananSearch } from "@/lib/domain/order-list";
import { geoOrdersHref, matchGeoOrderCount, regionCountHit } from "@/lib/region/order-link";

const NOTE = "(Unit 33H Titip Di Lobi Resepsionis)";

describe("geo order links", () => {
  it("puts the raw and official names in the pesanan filters and drops blanks", () => {
    const href = geoOrdersHref({
      provinceRaw: NOTE,
      provinceOfficial: "DKI Jakarta",
      cityRaw: "33H",
      cityOfficial: "Jakarta Pusat",
    });
    expect(href?.startsWith("/pesanan?")).toBe(true);
    const parsed = parsePesananSearch(new URLSearchParams(href!.slice(href!.indexOf("?") + 1)));
    expect(parsed.dataStatus).toBe("all");
    expect(parsed.provinces.split(",")).toEqual([NOTE, "DKI Jakarta"]);
    expect(parsed.cities.split(",")).toEqual(["33H", "Jakarta Pusat"]);
  });

  it("keeps a single value when the raw name is already the official name", () => {
    const href = geoOrdersHref({
      provinceRaw: "Jawa Timur",
      provinceOfficial: "Jawa Timur",
      cityRaw: "  Surabaya ",
      cityOfficial: "Surabaya",
    });
    const parsed = parsePesananSearch(new URLSearchParams(href!.slice(href!.indexOf("?") + 1)));
    expect(parsed.provinces).toBe("Jawa Timur");
    expect(parsed.cities).toBe("Surabaya");
  });

  it("hides the link when a value contains a comma, because splitList cannot round-trip it", () => {
    expect(geoOrdersHref({
      provinceRaw: "Jakarta, Pusat",
      provinceOfficial: "DKI Jakarta",
      cityRaw: "Jakarta",
      cityOfficial: "Jakarta Pusat",
    })).toBeNull();
  });

  it("hides the link when both sides are empty", () => {
    expect(geoOrdersHref({ provinceRaw: " ", provinceOfficial: "", cityRaw: "", cityOfficial: "" })).toBeNull();
  });

  it("omits an empty city", () => {
    const href = geoOrdersHref({ provinceRaw: "Bali", provinceOfficial: "Bali", cityRaw: "", cityOfficial: "" });
    const parsed = parsePesananSearch(new URLSearchParams(href!.slice(href!.indexOf("?") + 1)));
    expect(parsed.provinces).toBe("Bali");
    expect(parsed.cities).toBe("");
  });
});

describe("geo order counts", () => {
  const counts = [
    { province: NOTE, city: "33H", orders: 1 },
    { province: "Jawa Timur", city: "Surabaya", orders: 4 },
    { province: "JAWA TIMUR", city: "Kota Surabaya", orders: 2 },
    { province: "(Catatan lain)", city: "33H", orders: 9 },
    { province: "Jawa Timur", city: "", orders: 3 },
  ];

  it("matches a stored value against the raw name or the official name, once", () => {
    expect(matchGeoOrderCount({
      provinceRaw: "Jawa Timur",
      provinceOfficial: "JAWA TIMUR",
      cityRaw: "Surabaya",
      cityOfficial: "Kota Surabaya",
    }, counts)).toBe(6);
    expect(matchGeoOrderCount({
      provinceRaw: "Jawa Timur",
      provinceOfficial: "Jawa Timur",
      cityRaw: "Surabaya",
      cityOfficial: "Surabaya",
    }, counts)).toBe(4);
  });

  it("counts the parenthetical address note against itself and not against another note", () => {
    expect(regionCountHit(NOTE, NOTE)).toBe(true);
    expect(regionCountHit(NOTE, "(Catatan lain)")).toBe(false);
    expect(matchGeoOrderCount({
      provinceRaw: NOTE,
      provinceOfficial: "",
      cityRaw: "33H",
      cityOfficial: "",
    }, counts)).toBe(1);
  });

  it("matches an order stored under the official name after mapping", () => {
    expect(matchGeoOrderCount({
      provinceRaw: NOTE,
      provinceOfficial: "DKI Jakarta",
      cityRaw: "33H",
      cityOfficial: "Jakarta Pusat",
    }, [
      { province: "DKI Jakarta", city: "Jakarta Pusat", orders: 1 },
    ])).toBe(1);
  });

  it("counts every city in the province when the pair has no city, matching a link without a city filter", () => {
    expect(matchGeoOrderCount({
      provinceRaw: "Jawa Timur",
      provinceOfficial: "",
      cityRaw: "",
      cityOfficial: "",
    }, counts)).toBe(9);
  });
});
