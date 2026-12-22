import { describe, expect, it } from "vitest";
import { rapikan, type RapikanMaps, type RawSalesRow } from "@/lib/cleanup/rapikan";
import {
  allocateBundleAmounts,
  autoBundleDraft,
  bundlesFromLegacyWeights,
  componentExtendedCost,
  defaultComponentWeights,
  groupBundles,
  parentFromBundleKey,
  prepareAutoBundles,
  coveredByLegacyWeight,
  splitLegacyBundleKey,
  splitWeights,
  weightTotalError,
} from "@/lib/domain/bundle-weight";
import type { BundleComponent } from "@/lib/db/types";

describe("bundle percentage allocation", () => {
  it("gives the rounding remainder to the last component so the parts sum to the line amount", () => {
    const rows = allocateBundleAmounts(100, [
      { sku: "A", qty: 1, weightPct: 33.3333 },
      { sku: "B", qty: 1, weightPct: 33.3333 },
      { sku: "C", qty: 1, weightPct: 33.3334 },
    ]);
    expect(rows.map((row) => row.amount)).toEqual([33.33, 33.33, 33.34]);
    expect(rows.reduce((sum, row) => sum + row.amount, 0)).toBe(100);
    expect(rows.map((row) => row.qty)).toEqual([1, 1, 1]);
  });

  it("keeps component quantity and extended HPP as unit cost times qty", () => {
    const rows = allocateBundleAmounts(100000, [
      { sku: "A", qty: 2, weightPct: 25 },
      { sku: "B", qty: 6, weightPct: 75 },
    ]);
    expect(rows.map((row) => row.qty)).toEqual([2, 6]);
    expect(rows.map((row) => row.amount)).toEqual([25000, 75000]);
    expect(componentExtendedCost(1000, rows[0].qty)).toBe(2000);
    expect(componentExtendedCost(500, rows[1].qty)).toBe(3000);
    expect(rows.reduce((sum, row) => sum + row.amount, 0)).toBe(100000);
  });

  it("keeps a 0% free-gift component at 0 and puts the rounding remainder on a weighted component", () => {
    const rows = allocateBundleAmounts(65300, [
      { sku: "FLH1", qty: 1, weightPct: 33.3333 },
      { sku: "PB1", qty: 1, weightPct: 33.3333 },
      { sku: "RS1", qty: 1, weightPct: 33.3333 },
      { sku: "FREEGIFT-NET", qty: 1, weightPct: 0 },
    ]);
    expect(rows.map((row) => row.amount)).toEqual([21766.67, 21766.67, 21766.66, 0]);
    expect(rows.map((row) => row.unitPrice)).toEqual([21766.67, 21766.67, 21766.66, 0]);
    expect(rows.every((row) => row.amount >= 0 && row.unitPrice >= 0)).toBe(true);
    expect(rows.reduce((sum, row) => sum + row.amount, 0)).toBe(65300);
  });

  it("keeps every 0% component at 0 even when it is not last, and never allocates a negative share", () => {
    const middle = allocateBundleAmounts(65300, [
      { sku: "FLH1", qty: 1, weightPct: 33.3333 },
      { sku: "FREEGIFT-NET", qty: 1, weightPct: 0 },
      { sku: "PB1", qty: 1, weightPct: 33.3333 },
      { sku: "RS1", qty: 1, weightPct: 33.3333 },
    ]);
    expect(middle.find((row) => row.sku === "FREEGIFT-NET")).toMatchObject({ amount: 0, unitPrice: 0 });
    expect(middle.every((row) => row.amount >= 0)).toBe(true);
    expect(middle.reduce((sum, row) => sum + row.amount, 0)).toBe(65300);

    const twoGifts = allocateBundleAmounts(100, [
      { sku: "A", qty: 1, weightPct: 50 },
      { sku: "GIFT-1", qty: 1, weightPct: 0 },
      { sku: "B", qty: 1, weightPct: 50 },
      { sku: "GIFT-2", qty: 1, weightPct: 0 },
    ]);
    expect(twoGifts.map((row) => row.amount)).toEqual([50, 0, 50, 0]);
    expect(twoGifts.reduce((sum, row) => sum + row.amount, 0)).toBe(100);

    const rounded = allocateBundleAmounts(0.05, [
      { sku: "A", qty: 1, weightPct: 10 },
      { sku: "B", qty: 1, weightPct: 10 },
      { sku: "C", qty: 1, weightPct: 10 },
      { sku: "D", qty: 1, weightPct: 10 },
      { sku: "E", qty: 1, weightPct: 10 },
      { sku: "F", qty: 1, weightPct: 10 },
      { sku: "G", qty: 1, weightPct: 10 },
      { sku: "H", qty: 1, weightPct: 10 },
      { sku: "I", qty: 1, weightPct: 10 },
      { sku: "J", qty: 1, weightPct: 10 },
    ]);
    expect(rounded.every((row) => row.amount >= 0)).toBe(true);
    expect(rounded.reduce((sum, row) => sum + row.amount, 0)).toBeCloseTo(0.05, 10);
  });

  it("keeps a negative parent amount on the weighted component so a later check can reject it", () => {
    const rows = allocateBundleAmounts(-100, [
      { sku: "A", qty: 1, weightPct: 100 },
      { sku: "FREEGIFT-NET", qty: 1, weightPct: 0 },
    ]);
    expect(rows.map((row) => row.amount)).toEqual([-100, 0]);
    expect(rows.reduce((sum, row) => sum + row.amount, 0)).toBe(-100);
  });

  it("splits an even total by qty and an even total equally, both ending at 100", () => {
    expect(splitWeights([{ qty: 1 }, { qty: 1 }, { qty: 2 }], "qty")).toEqual([25, 25, 50]);
    const even = splitWeights([{ qty: 1 }, { qty: 1 }, { qty: 1 }], "equal");
    expect(even.reduce((sum, value) => sum + value, 0)).toBe(100);
    expect(even[2]).toBeCloseTo(33.3334, 4);
    const tight = splitWeights([
      { qty: 3333336 },
      { qty: 3333336 },
      { qty: 3333327 },
      { qty: 1 },
    ], "qty");
    expect(tight.every((value) => value >= 0)).toBe(true);
    expect(tight.reduce((sum, value) => sum + value, 0)).toBeCloseTo(100, 4);
    expect(weightTotalError([
      { sku: "A", qty: 1, weightPct: 40 },
      { sku: "B", qty: 1, weightPct: 50 },
    ])).toMatch(/100%/);
    expect(weightTotalError([
      { sku: "A", qty: 1, weightPct: 40 },
      { sku: "B", qty: 1, weightPct: 60 },
    ])).toBeNull();
  });

  it("allocates bundle revenue and discount by percentage through rapikan", () => {
    const maps: RapikanMaps = {
      weights: new Map([["PAKET-A", 0.9], ["PAKET-B", 0.1]]),
      componentWeights: new Map([
        ["PAKET", [
          { sku: "A", qty: 1, weightPct: 30 },
          { sku: "B", qty: 3, weightPct: 70 },
        ]],
      ]),
      channels: new Map(),
      provinces: new Map(),
      cities: new Map(),
    };
    const base: RawSalesRow = {
      tanggal: new Date("2026-11-01T03:00:00Z"),
      noPesanan: "ORD-1",
      ref: "ORD-1",
      channel: "WEBSTORE",
      namaToko: "Toko",
      pelanggan: "Ani",
      kota: "Bandung",
      provinsi: "Jawa Barat",
      namaBarang: "Paket listing",
      sku: "PAKET",
      qty: 2,
      hargaJual: 10000,
      itemCodeBundle: "A",
      itemNameBundle: "Komponen A",
      qtyBundle: 1,
      kurir: "",
      lokasiGudang: null,
      status: "SHIPPED",
      totalPenjualanPerProduk: 20000,
      diskon: 1000,
      diskonLainnya: 0,
      biayaLainnya: 0,
    };
    const result = rapikan([
      base,
      { ...base, itemCodeBundle: "B", itemNameBundle: "Komponen B", qtyBundle: 3 },
    ], maps);
    const bySku = new Map(result.lines.map((line) => [line.sku, line]));
    expect(bySku.get("A")).toMatchObject({ qty: 2, subTotal: 6000, missingWeight: false });
    expect(bySku.get("B")).toMatchObject({ qty: 6, subTotal: 14000, missingWeight: false });
    expect(result.lines.reduce((sum, line) => sum + (line.subTotal ?? 0), 0)).toBe(20000);
    const discount = result.lines.reduce((sum, line) => sum + (line.unitDiskon ?? 0) * line.qty, 0);
    expect(discount).toBeCloseTo(1000, 6);
    expect((bySku.get("A")!.unitDiskon ?? 0) * 2).toBeCloseTo(300, 6);
    expect((bySku.get("B")!.unitDiskon ?? 0) * 6).toBeCloseTo(700, 6);
    expect(result.missingKeys).toEqual([]);
  });

  it("weights a new paket by price × qty, and falls back to an equal split when a price is missing", () => {
    expect(defaultComponentWeights([
      { qty: 1, price: 100 },
      { qty: 1, price: 300 },
    ])).toEqual({ weights: [25, 75], basis: "price" });
    expect(defaultComponentWeights([
      { qty: 2, price: 10 },
      { qty: 1, price: 30 },
    ]).weights).toEqual([40, 60]);
    const uneven = defaultComponentWeights([
      { qty: 1, price: 1 },
      { qty: 1, price: 1 },
      { qty: 1, price: 1 },
    ]);
    expect(uneven.basis).toBe("price");
    expect(uneven.weights.reduce((sum, value) => sum + value, 0)).toBeCloseTo(100, 4);
    expect(defaultComponentWeights([
      { qty: 4, price: 100 },
      { qty: 1, price: null },
    ])).toEqual({ weights: [50, 50], basis: "equal" });
    expect(defaultComponentWeights([{ qty: 9, price: 0 }]).basis).toBe("equal");
  });

  it("builds a draft and refuses to replace a paket that already has rows", () => {
    expect(autoBundleDraft("  PAKET ", [
      { sku: "A", qty: 1, price: 20 },
      { sku: "A", qty: 1, price: null },
      { sku: "B", qty: 1, price: 60 },
      { sku: " ", qty: 1, price: 5 },
    ])).toEqual({
      bundleSku: "PAKET",
      basis: "price",
      components: [
        { sku: "A", qty: 2, weightPct: 40 },
        { sku: "B", qty: 1, weightPct: 60 },
      ],
    });
    expect(autoBundleDraft("KOSONG", [])).toBeNull();
    const draft = autoBundleDraft("BARU", [{ sku: "A", qty: 1 }, { sku: "B", qty: 3 }]);
    const kept = autoBundleDraft("LAMA", [{ sku: "X", qty: 1, price: 10 }]);
    expect(draft?.basis).toBe("equal");
    expect(draft?.components.map((row) => row.weightPct)).toEqual([50, 50]);
    expect(prepareAutoBundles([draft!, kept!, draft!], new Set(["LAMA"]))).toEqual([draft]);
    expect(coveredByLegacyWeight("PAKET", ["A", "B"], ["PAKET-A", "PAKET-B"])).toBe(true);
    expect(coveredByLegacyWeight("PAKET", ["A", "B"], ["PAKET"])).toBe(true);
    expect(coveredByLegacyWeight("PAKET", ["A", "B"], ["LAIN-A"])).toBe(false);
  });

  it("marks an unconfirmed auto paket as Perlu dicek without treating a saved paket that way", () => {
    const row = (patch: Partial<BundleComponent>): BundleComponent => ({
      id: "1",
      bundleSku: "PAKET",
      sku: "A",
      qty: 1,
      weightPct: 100,
      position: 0,
      legacyKey: null,
      updatedAt: "2026-12-01T00:00:00.000Z",
      confirmedAt: null,
      needsReview: true,
      weightSource: "auto",
      weightBasis: "equal",
      ...patch,
    });
    const [auto] = groupBundles([row({})]);
    expect(auto).toMatchObject({ needsReview: true, weightBasis: "equal", confirmedAt: null });
    const [saved] = groupBundles([row({ confirmedAt: "2026-12-01T01:00:00.000Z", needsReview: false, weightSource: "manual", weightBasis: null })]);
    expect(saved).toMatchObject({ needsReview: false, weightBasis: null, confirmedAt: "2026-12-01T01:00:00.000Z" });
  });

  it("splits a legacy key on the longest known component SKU", () => {
    expect(splitLegacyBundleKey("BEECN-650-4X125-40100083-01", ["01", "40100083-01"])).toEqual({
      bundleSku: "BEECN-650-4X125",
      componentSku: "40100083-01",
    });
    expect(parentFromBundleKey("PAKET-A", "A")).toBe("PAKET");
    const bundles = bundlesFromLegacyWeights(
      [{ bundleKey: "PAKET-A" }, { bundleKey: "PAKET-B" }, { bundleKey: "SENDIRI" }],
      ["A", "B"],
    );
    expect(bundles).toEqual([
      {
        bundleSku: "PAKET",
        components: [
          { sku: "A", qty: 1, weightPct: 50 },
          { sku: "B", qty: 1, weightPct: 50 },
        ],
      },
      { bundleSku: "SENDIRI", components: [{ sku: "SENDIRI", qty: 1, weightPct: 100 }] },
    ]);
  });
});
