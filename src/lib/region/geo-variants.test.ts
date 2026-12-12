import { describe, expect, it } from "vitest";
import { rapikan, type RawSalesRow, type RapikanMaps } from "@/lib/cleanup/rapikan";
import { writeGeoMaps, type GeoMapInput } from "@/lib/db/geo-maps";
import { addReviews } from "@/lib/db/local-store";
import type { CityMapRow, ProvinceMapRow, ReviewItem } from "@/lib/db/types";
import { reviewsFromLines } from "@/lib/domain/orders";
import { regionKey } from "@/lib/region/names";
import { matchGeoOrderCount } from "@/lib/region/order-link";
import { buildGeoPairs, countPendingGeo, geoPairKey, geoSaveItems } from "@/lib/region/pairs";
import { reviewsToInsert } from "@/lib/region/review-gate";
import { commitGeoRows } from "@/lib/region/save-geo";

const MAPPED = "2026-12-11T06:58:23.648Z";

function prov(raw: string, official: string, patch: Partial<ProvinceMapRow> = {}): ProvinceMapRow {
  return { id: `p-${raw}`, raw, official, needsReview: false, mappedAt: MAPPED, ...patch };
}

function kota(provinceRaw: string, cityRaw: string, official: string, patch: Partial<CityMapRow> = {}): CityMapRow {
  return { id: `c-${provinceRaw}-${cityRaw}`, provinceRaw, cityRaw, official, needsReview: false, mappedAt: MAPPED, ...patch };
}

function review(id: string, kind: ReviewItem["kind"], rawKey: string, detail: Record<string, string>, status: ReviewItem["status"] = "open"): ReviewItem {
  return { id, kind, rawKey, detail, status };
}

describe("regionKey and geoPairKey", () => {
  it("folds spacing, case, NUL, full-width and punctuation typos into one key", () => {
    const key = regionKey("DKI Jakarta");
    for (const variant of ["D KI Jakarta", "DKI  Jakarta", "DKI Ja karta", "DKI Jak arta", "DKI JAKARTA", " dki jakarta ", "D.K.I. Jakarta", "DKI-Jakarta", "DKI\u0000 Jakarta", "ＤＫＩ Jakarta"]) {
      expect(regionKey(variant), variant).toBe(key);
    }
    expect(regionKey("Jawa Timu r")).toBe(regionKey("Jawa Timur"));
    expect(geoPairKey("DKI Jakarta", "Ko ta Administrasi Jakarta Barat")).toBe(geoPairKey("D KI Jakarta", "Kota Administrasi Jakarta Barat"));
  });

  it("keeps Kota and Kabupaten apart", () => {
    expect(geoPairKey("Jawa Timur", "Kota Blitar")).not.toBe(geoPairKey("Jawa Timur", "Kab. Blitar"));
    const rows = buildGeoPairs({
      provinces: [prov("Jawa Timur", "Jawa Timur")],
      cities: [kota("Jawa Timur", "Kota Blitar", "Kota Blitar"), kota("Jawa Timur", "Kab. Blitar", "Kabupaten Blitar")],
      reviews: [],
    });
    expect(rows.map((row) => row.cityOfficial).sort()).toEqual(["Kabupaten Blitar", "Kota Blitar"]);
  });
});

describe("pending rule", () => {
  it("a stale province review does not mark approved city rows pending", () => {
    const rows = buildGeoPairs({
      provinces: [prov("DKI Jakarta", "DKI Jakarta")],
      cities: [kota("DKI Jakarta", "Jakarta Barat", "Kota Administrasi Jakarta Barat")],
      reviews: [review("r1", "province", "DKI Jakarta", { province: "DKI Jakarta" })],
    });
    expect(rows).toHaveLength(1);
    expect(rows[0].pending).toBe(false);
    expect(countPendingGeo(rows)).toBe(0);
  });

  it("an unapproved city map or its own open city review still makes the row pending", () => {
    const rows = buildGeoPairs({
      provinces: [prov("Jawa Timur", "Jawa Timur")],
      cities: [
        kota("Jawa Timur", "Jember", "", { mappedAt: null }),
        kota("Jawa Timur", "Bojonegoro", "Kabupaten Bojonegoro"),
      ],
      reviews: [review("r2", "city", "Jawa Timur | Bojonegoro", { province: "Jawa Timur", city: "Bojonegoro" })],
    });
    expect(rows.filter((row) => row.pending).map((row) => row.cityRaw).sort()).toEqual(["Bojonegoro", "Jember"]);
  });
});

describe("merged spelling variants", () => {
  const provinces = [prov("DKI Jakarta", "DKI Jakarta"), prov("D KI Jakarta", "DKI Jakarta"), prov("DKI Ja karta", "DKI Jakarta")];
  const cities = [
    kota("DKI Jakarta", "Kota Administrasi Jakarta Barat", "Kota Administrasi Jakarta Barat"),
    kota("D KI Jakarta", "Kota Administrasi Jakarta Barat", "Kota Administrasi Jakarta Barat"),
    kota("DKI Ja karta", "Kota Administrasi Jakarta Barat", "", { mappedAt: null }),
    kota("DKI Jakarta", "Ko ta Administrasi Jakarta Barat", "Kota Administrasi Jakarta Barat"),
  ];

  it("shows one row with the clean spelling first and the others listed", () => {
    const rows = buildGeoPairs({ provinces, cities, reviews: [] });
    expect(rows).toHaveLength(1);
    expect(rows[0].provinceRaw).toBe("DKI Jakarta");
    expect(rows[0].cityRaw).toBe("Kota Administrasi Jakarta Barat");
    expect(rows[0].variants).toHaveLength(4);
    expect(rows[0].pending).toBe(true);
    expect(countPendingGeo(rows)).toBe(1);
  });

  it("counts each order row once across variants", () => {
    const [row] = buildGeoPairs({ provinces, cities, reviews: [] });
    const counts = [
      { province: "DKI Jakarta", city: "Kota Administrasi Jakarta Barat", orders: 800 },
      { province: "D KI Jakarta", city: "Ko ta Administrasi Jakarta Barat", orders: 4 },
      { province: "DKI Jakarta", city: "Kota Administrasi Jakarta Timur", orders: 9 },
    ];
    expect(matchGeoOrderCount(row, counts)).toBe(804);
  });

  it("Setujui on a merged row saves every variant, then the row is done", async () => {
    const store = memoryStore({ provinces, cities });
    const [row] = buildGeoPairs({ provinces: store.provinces, cities: store.cities, reviews: store.reviews });
    const items = geoSaveItems(row, { provinceOfficial: "DKI Jakarta", cityOfficial: "Kota Administrasi Jakarta Barat" });
    expect(items.map((item) => `${item.provinceRaw}|${item.cityRaw}`).sort()).toEqual([
      "D KI Jakarta|Kota Administrasi Jakarta Barat",
      "DKI Ja karta|Kota Administrasi Jakarta Barat",
      "DKI Jakarta|Ko ta Administrasi Jakarta Barat",
      "DKI Jakarta|Kota Administrasi Jakarta Barat",
    ]);
    const result = await commitGeoRows(store, items, async () => {});
    expect(result.failed).toEqual([]);
    expect(result.saved).toBe(4);
    expect(result.savedKeys).toEqual([row.key]);
    expect(store.cities.find((item) => item.provinceRaw === "DKI Ja karta")?.official).toBe("Kota Administrasi Jakarta Barat");
    const after = buildGeoPairs({ provinces: store.provinces, cities: store.cities, reviews: store.reviews });
    expect(countPendingGeo(after)).toBe(0);
  });
});

describe("POS warehouse location", () => {
  function posRow(patch: Partial<RawSalesRow>): RawSalesRow {
    return {
      tanggal: new Date("2026-12-09T03:00:00.000Z"),
      noPesanan: "JP/LTS-JKT/POS-LTSJKT/20261209/110128",
      ref: null,
      channel: "JUBELIO-POS",
      namaToko: "",
      pelanggan: "Umum",
      kota: "",
      provinsi: "",
      namaBarang: "Produk A",
      sku: "SKU-A",
      qty: 1,
      hargaJual: 10000,
      itemCodeBundle: null,
      itemNameBundle: null,
      qtyBundle: 0,
      kurir: null,
      lokasiGudang: "Lintas Jkt",
      status: "COMPLETED",
      totalPenjualanPerProduk: 10000,
      diskon: 0,
      diskonLainnya: 0,
      biayaLainnya: 0,
      ...patch,
    };
  }
  const maps: RapikanMaps = {
    weights: new Map(),
    channels: new Map(),
    provinces: new Map([["DKI Jakarta", { raw: "DKI Jakarta", official: "DKI Jakarta", needsReview: false }]]),
    cities: new Map(),
  };

  it("an empty province plus a Lintas Jkt warehouse gives no provinsi/kota flag and no review", () => {
    const result = rapikan([posRow({})], maps);
    expect(result.lines).toHaveLength(1);
    const [line] = result.lines;
    expect(line.province).toBe("DKI Jakarta");
    expect(line.city).toBe("Jakarta");
    expect(line.flags).not.toContain("provinsi");
    expect(line.flags).not.toContain("kota");
    expect(reviewsFromLines(result.lines).filter((item) => item.kind === "province" || item.kind === "city")).toEqual([]);
  });

  it("a typed but unmapped POS province still asks for a mapping", () => {
    const result = rapikan([posRow({ provinsi: "Jakarta Raya" })], maps);
    expect(result.lines[0].flags).toContain("provinsi");
  });
});

describe("import never re-opens a resolved review", () => {
  const item = { kind: "province" as const, rawKey: "DKI Jakarta", detail: { province: "DKI Jakarta" } };

  it("reviewsToInsert skips an existing review of any status", () => {
    expect(reviewsToInsert([item], [{ kind: "province", rawKey: "DKI Jakarta" }], [], [])).toEqual([]);
    expect(reviewsToInsert([item], [], [], [])).toEqual([item]);
  });

  it("reviewsToInsert skips reviews whose map is already approved", () => {
    const cityItem = { kind: "city" as const, rawKey: "D KI Jakarta | Jakarta Barat", detail: { province: "D KI Jakarta", city: "Jakarta Barat" } };
    const provinces = [prov("DKI Jakarta", "DKI Jakarta")];
    const cities = [kota("DKI Jakarta", "Jakarta Barat", "Kota Administrasi Jakarta Barat")];
    expect(reviewsToInsert([item, cityItem], [], provinces, cities)).toEqual([]);
    expect(reviewsToInsert([item], [], [prov("DKI Jakarta", "", { mappedAt: null })], [])).toEqual([item]);
  });

  it("local store keeps a resolved review resolved", () => {
    const db = { reviews: [review("r1", "province", "DKI Jakarta", { province: "DKI Jakarta" }, "resolved")], provinces: [], cities: [] };
    addReviews(db, [item]);
    expect(db.reviews).toHaveLength(1);
    expect(db.reviews[0].status).toBe("resolved");
  });
});

describe("regression: DKI Jakarta / Jawa Timur rows from 12 Dec 2026", () => {
  const provinces = [
    prov("D KI Jakarta", "DKI Jakarta"), prov("DKI  Jakarta", "DKI Jakarta"), prov("DKI Ja karta", "DKI Jakarta"),
    prov("DKI Jak arta", "DKI Jakarta"), prov("DKI Jakarta", "DKI Jakarta"), prov("DKI JAKARTA", "DKI Jakarta"),
    prov("Jawa Timu r", "Jawa Timur"), prov("Jawa Timur", "Jawa Timur"), prov("JAWA TIMUR", "Jawa Timur"),
    prov("SUMATERA SELATAN", "Sumatera Selatan"), prov("SULAWESI TENGGARA", "Sulawesi Tenggara"),
  ];
  const cities = [
    kota("D KI Jakarta", "Kota Administrasi Jakarta Utara", "Kota Administrasi Jakarta Utara"),
    kota("DKI  Jakarta", "Kota Administrasi Jakarta Pusat", "Kota Administrasi Jakarta Pusat"),
    kota("DKI Ja karta", "Kota Administrasi Jakarta Barat", "Kota Administrasi Jakarta Barat"),
    kota("DKI Jak arta", "Kota Administrasi Jakarta Timur", "Kota Administrasi Jakarta Timur"),
    kota("DKI Jakarta", "Jakarta Barat", "Kota Administrasi Jakarta Barat"),
    kota("DKI Jakarta", "Jakarta Pusat", "Kota Administrasi Jakarta Pusat"),
    kota("DKI Jakarta", "Jakarta Selatan", "Kota Administrasi Jakarta Selatan"),
    kota("DKI Jakarta", "Jakarta Timur", "Kota Administrasi Jakarta Timur"),
    kota("DKI Jakarta", "Jakarta Utara", "Kota Administrasi Jakarta Utara"),
    kota("DKI Jakarta", "Kab. Kepulauan Seribu", "Kabupaten Administrasi Kepulauan Seribu"),
    kota("DKI Jakarta", "Kota Administrasi Jakarta Barat", "Kota Administrasi Jakarta Barat"),
    kota("DKI Jakarta", "Kota Administrasi Jakarta Utara", "Kota Administrasi Jakarta Utara"),
    kota("DKI Jakarta", "Kota Administrasi Jakarta Pusat", "Kota Administrasi Jakarta Pusat"),
    kota("DKI JAKARTA", "KOTA JAKARTA BARAT", "Kota Administrasi Jakarta Barat"),
    kota("Jawa Timu r", "Kota Surabaya", "Kota Surabaya"),
    kota("Jawa Timur", "Kota Surabaya", "Kota Surabaya"),
    kota("Jawa Timur", "Kab. Blitar", "Kabupaten Blitar"),
    kota("Jawa Timur", "Blitar", "Kota Blitar"),
  ];
  const reviews = [
    review("p1", "province", "DKI Jakarta", { province: "DKI Jakarta" }),
    review("p2", "province", "Jawa Timur", { province: "Jawa Timur" }),
    review("c1", "city", "SUMATERA SELATAN | MUARA DUA", { city: "MUARA DUA", province: "SUMATERA SELATAN", provinceOfficial: "Sumatera Selatan" }),
    review("c2", "city", "SULAWESI TENGGARA | KAB. KONAWE UTARA", { city: "KAB. KONAWE UTARA", province: "SULAWESI TENGGARA", provinceOfficial: "Sulawesi Tenggara" }),
  ];

  it("only the two genuinely new cities stay pending, even with the stale province reviews open", () => {
    const rows = buildGeoPairs({ provinces, cities, reviews });
    expect(rows.filter((row) => row.pending).map((row) => row.cityRaw).sort()).toEqual(["KAB. KONAWE UTARA", "MUARA DUA"]);
    const barat = rows.find((row) => row.key === geoPairKey("DKI Jakarta", "Kota Administrasi Jakarta Barat"));
    expect(barat?.variants.map((item) => item.provinceRaw).sort()).toEqual(["DKI Ja karta", "DKI Jakarta"]);
    expect(rows.find((row) => row.key === geoPairKey("Jawa Timur", "Kota Surabaya"))?.variants).toHaveLength(2);
    expect(rows.filter((row) => regionKey(row.provinceRaw) === "jawatimur").map((row) => row.cityRaw).sort()).toEqual(["Blitar", "Kab. Blitar", "Kota Surabaya"]);
  });
});

function memoryStore(seed: { provinces: ProvinceMapRow[]; cities: CityMapRow[] }) {
  const provinces = seed.provinces.map((row) => ({ ...row }));
  const cities = seed.cities.map((row) => ({ ...row }));
  const reviews: ReviewItem[] = [];
  const store = {
    provinces,
    cities,
    reviews,
    async listProvinceMaps() { return provinces; },
    async listReviews() { return reviews; },
    async resolveReview(id: string) {
      const row = reviews.find((item) => item.id === id);
      if (row) row.status = "resolved" as const;
    },
    async saveProvinceMap(row: { raw: string; official: string; needsReview: boolean }) {
      const index = provinces.findIndex((item) => item.raw === row.raw);
      const next = prov(row.raw, row.official, { needsReview: row.needsReview });
      if (index >= 0) provinces[index] = { ...next, id: provinces[index].id };
      else provinces.push(next);
    },
    async saveCityMap(row: { provinceRaw: string; cityRaw: string; official: string; needsReview: boolean }) {
      const index = cities.findIndex((item) => item.provinceRaw === row.provinceRaw && item.cityRaw === row.cityRaw);
      const next = kota(row.provinceRaw, row.cityRaw, row.official, { needsReview: row.needsReview });
      if (index >= 0) cities[index] = { ...next, id: cities[index].id };
      else cities.push(next);
    },
    async saveGeoMaps(rows: GeoMapInput[]) {
      return writeGeoMaps(store, rows);
    },
  };
  return store;
}
