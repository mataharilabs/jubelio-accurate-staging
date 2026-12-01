import { describe, expect, it } from "vitest";
import { dashboardOrderHref } from "@/lib/domain/order-list";
import {
  PIE_OTHERS_LABEL,
  PIE_TOP_N,
  PRODUK_SECTIONS,
  TOKO_PIE_SECTIONS,
  formatSharePct,
  normalizeProductSkus,
  shareSlices,
} from "@/lib/domain/dashboard-share";

describe("dashboard contribution slices", () => {
  it("keeps the top slices and folds the rest into Lainnya", () => {
    const rows = [
      { key: "a", label: "Alpha", value: 50, href: "/pesanan?stores=Alpha" },
      { key: "b", label: "Beta", value: 30, href: "/pesanan?stores=Beta" },
      { key: "c", label: "Gamma", value: 15, href: "/pesanan?stores=Gamma" },
      { key: "d", label: "Delta", value: 5 },
    ];
    const chart = shareSlices(rows, { topN: 2, othersHref: "/pesanan" });
    expect(chart.slices.map((slice) => slice.label)).toEqual(["Alpha", "Beta", PIE_OTHERS_LABEL]);
    expect(chart.slices[0]).toMatchObject({ href: "/pesanan?stores=Alpha", share: 0.5, others: false });
    expect(chart.slices[2]).toMatchObject({ value: 20, share: 0.2, href: "/pesanan", others: true });
    expect(chart.slices.reduce((sum, slice) => sum + slice.share, 0)).toBeCloseTo(1, 8);
    expect(chart.omittedNegative).toBe(0);
    expect(formatSharePct(chart.slices[0].share)).toBe("50,0%");
  });

  it("leaves negative profit out of the donut and drops zeros", () => {
    const chart = shareSlices([
      { key: "win", label: "Untung", value: 80 },
      { key: "loss", label: "Rugi", value: -40 },
      { key: "flat", label: "Nol", value: 0 },
      { key: "nan", label: "Rusak", value: Number.NaN },
    ]);
    expect(chart.slices.map((slice) => slice.key)).toEqual(["win"]);
    expect(chart.slices[0].share).toBe(1);
    expect(chart.omittedNegative).toBe(1);
  });

  it("does not add Lainnya when every positive row fits", () => {
    const chart = shareSlices([
      { key: "a", label: "A", value: 2 },
      { key: "b", label: "B", value: 1 },
    ], { topN: PIE_TOP_N });
    expect(chart.slices).toHaveLength(2);
    expect(chart.slices.some((slice) => slice.others)).toBe(false);
  });

  it("merges duplicate keys before ranking", () => {
    const chart = shareSlices([
      { key: "a", label: "Toko", value: 10, href: "/a" },
      { key: "a", label: "Toko", value: 30 },
      { key: "b", label: "Lain", value: 10 },
    ], { topN: 1, othersHref: "/semua" });
    expect(chart.slices[0]).toMatchObject({ key: "a", value: 40, href: "/a" });
    expect(chart.slices[1]).toMatchObject({ others: true, value: 10, href: "/semua" });
  });
});

describe("dashboard produk contract", () => {
  it("lists the produk sections in the requested order and pies the toko contribution cards", () => {
    expect(PRODUK_SECTIONS).toEqual([
      "Tren Penjualan",
      "Top 10 Produk",
      "Top 10 Provinsi/Kota",
      "Top 10 Toko",
      "Top 10 Channel",
    ]);
    expect(TOKO_PIE_SECTIONS).toEqual([
      "Top 10 toko",
      "Top 10 channel",
      "Top 10 Provinsi/Kota",
      "Top 10 Brand",
    ]);
    expect(PIE_TOP_N).toBe(8);
  });

  it("treats a blank product selection as every SKU and keeps the first copy of each SKU", () => {
    expect(normalizeProductSkus([" A ", "", "A", "B", " B"])).toEqual(["A", "B"]);
    expect(normalizeProductSkus([])).toEqual([]);
  });

  it("opens Master Pesanan with the selected products plus the clicked dimension", () => {
    const href = dashboardOrderHref({
      from: "2026-10-01",
      to: "2026-10-31",
      preset: "oct2026",
      skus: ["KOMPONEN-A", "KOMPONEN-B"],
      stores: ["Bee & Flower"],
      includeReturns: false,
      extra: { province: "Jawa Timur", excludeCancelled: true },
    });
    const params = new URLSearchParams(href.slice(href.indexOf("?") + 1));
    expect(params.get("skus")).toBe("KOMPONEN-A,KOMPONEN-B");
    expect(params.get("stores")).toBe("Bee & Flower");
    expect(params.get("provinces")).toBe("Jawa Timur");
    expect(params.get("excludeCancelled")).toBe("1");
    expect(params.get("excludeReturns")).toBe("1");

    const one = dashboardOrderHref({
      from: "2026-10-01",
      to: "2026-10-31",
      skus: ["KOMPONEN-A", "KOMPONEN-B"],
      includeReturns: false,
      extra: { skus: "KOMPONEN-A" },
    });
    const oneParams = new URLSearchParams(one.slice(one.indexOf("?") + 1));
    expect(oneParams.get("skus")).toBe("KOMPONEN-A");
  });
});
