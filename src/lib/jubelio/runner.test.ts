import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DataStore } from "@/lib/db/store";
import { JubelioClient } from "@/lib/jubelio/client";
import { createJob, saveJob } from "@/lib/jubelio/jobs";
import { advancePull } from "@/lib/jubelio/runner";
import { deactivateSupersededProducts, ensureProducts } from "@/lib/products/service";

vi.mock("@/lib/db", () => ({
  getStore: vi.fn(),
}));

vi.mock("@/lib/products/service", () => ({
  ensureProducts: vi.fn(async () => []),
  deactivateSupersededProducts: vi.fn(async () => []),
}));

import { getStore } from "@/lib/db";

const detailOrder = {
  salesorder_id: 99,
  salesorder_no: "SO-99",
  transaction_date: "2026-10-27T17:30:00.000Z",
  ref_no: "587017731545663293",
  source_name: "TIKTOK",
  store_name: "Toko",
  shipping_full_name: "Pembeli",
  customer_name: "Pembeli",
  shipping_city: "JAKARTA",
  shipping_province: "DKI JAKARTA",
  courier: "JNE",
  internal_status: "COMPLETED",
  location_name: "Lintas Sby",
  items: [{
    item_id: 1,
    is_bundle: false,
    item_code: "50001897",
    description: "Produk asli",
    qty: 1,
    price: 10000,
    amount: 10000,
    loc_name: "Lintas Sby",
  }],
};

async function detailJob() {
  const job = await createJob("manual", "tester", ["2026-10-28"], "running");
  job.days = [];
  job.day = "2026-10-28";
  job.listDone = true;
  job.pendingIds = [detailOrder.salesorder_id];
  await saveJob(job);
  return job;
}

describe("detailChunk product cleanup", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(JubelioClient.prototype, "configured").mockReturnValue(true);
    vi.spyOn(JubelioClient.prototype, "get").mockImplementation(async (path: string) => {
      if (path.startsWith("/sales/orders/")) return detailOrder;
      throw new Error(`unexpected Jubelio path ${path}`);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("calls the superseded-SKU cleanup after ensureProducts when a new version was imported", async () => {
    const importRawLines = vi.fn(async () => ({ newVersions: 1, reviews: 0 }));
    vi.mocked(getStore).mockResolvedValue({
      getSettings: async () => ({ jubelioLocations: ["Lintas Sby"] }),
      importRawLines,
      listWeights: async () => [],
      listBundleComponents: async () => [],
      listChannelMaps: async () => [],
      listProvinceMaps: async () => [],
      listCityMaps: async () => [],
    } as unknown as DataStore);
    const job = await detailJob();
    await advancePull(job.id, 40_000);
    expect(importRawLines).toHaveBeenCalled();
    expect(ensureProducts).toHaveBeenCalled();
    expect(deactivateSupersededProducts).toHaveBeenCalledTimes(1);
    const importedAt = importRawLines.mock.invocationCallOrder[0];
    const ensuredAt = vi.mocked(ensureProducts).mock.invocationCallOrder[0];
    const cleanedAt = vi.mocked(deactivateSupersededProducts).mock.invocationCallOrder[0];
    expect(importedAt).toBeLessThan(ensuredAt);
    expect(ensuredAt).toBeLessThan(cleanedAt);
  });

  it("creates missing bundle weights before import and still imports when that step fails", async () => {
    const bundleOrder = {
      ...detailOrder,
      items: [{
        ...detailOrder.items[0],
        item_id: 424242,
        is_bundle: true,
        item_code: "PAKET",
        description: "Paket",
      }],
    };
    vi.spyOn(JubelioClient.prototype, "get").mockImplementation(async (path: string) => {
      if (path.startsWith("/sales/orders/")) return bundleOrder;
      if (path === "/inventory/items/424242") {
        return {
          item_code: "PAKET",
          item_name: "Paket",
          bundles: [
            { item_code: "A", qty: 1, sell_price: 100 },
            { item_code: "B", qty: 1, sell_price: 300 },
          ],
        };
      }
      throw new Error(`unexpected Jubelio path ${path}`);
    });
    const ensureAutoBundles = vi.fn(async () => {
      throw new Error("migrasi belum ada");
    });
    const importRawLines = vi.fn(async () => ({ newVersions: 1, reviews: 0 }));
    vi.mocked(getStore).mockResolvedValue({
      getSettings: async () => ({ jubelioLocations: ["Lintas Sby"] }),
      importRawLines,
      ensureAutoBundles,
      listWeights: async () => [],
      listBundleComponents: async () => [],
      listChannelMaps: async () => [],
      listProvinceMaps: async () => [],
      listCityMaps: async () => [],
    } as unknown as DataStore);
    const job = await detailJob();
    await advancePull(job.id, 40_000);
    expect(ensureAutoBundles).toHaveBeenCalledWith([
      {
        bundleSku: "PAKET",
        basis: "price",
        components: [
          { sku: "A", qty: 1, weightPct: 25 },
          { sku: "B", qty: 1, weightPct: 75 },
        ],
      },
    ]);
    expect(importRawLines).toHaveBeenCalled();
    expect(ensureAutoBundles.mock.invocationCallOrder[0]).toBeLessThan(importRawLines.mock.invocationCallOrder[0]);
  });

  it("does not catalog or weight a bundle from a location outside the settings list", async () => {
    const mixed = {
      ...detailOrder,
      items: [
        {
          ...detailOrder.items[0],
          item_id: 11,
          is_bundle: true,
          item_code: "PAKET",
          description: "Paket",
          loc_name: "Lintas Sby",
        },
        {
          ...detailOrder.items[0],
          item_id: 22,
          is_bundle: true,
          item_code: "BUNDLE-MG-TP-GREY-3.25",
          description: "Brand lain",
          loc_name: "East Java & Co",
        },
      ],
    };
    const paths: string[] = [];
    vi.spyOn(JubelioClient.prototype, "get").mockImplementation(async (path: string) => {
      paths.push(path);
      if (path.startsWith("/sales/orders/")) return mixed;
      if (path === "/inventory/items/11") {
        return {
          item_code: "PAKET",
          item_name: "Paket",
          bundles: [
            { item_code: "A", qty: 1, sell_price: 100 },
            { item_code: "B", qty: 1, sell_price: 300 },
          ],
        };
      }
      throw new Error(`unexpected Jubelio path ${path}`);
    });
    const ensureAutoBundles = vi.fn(async () => ["PAKET"]);
    vi.mocked(getStore).mockResolvedValue({
      getSettings: async () => ({ jubelioLocations: ["Lintas Sby"] }),
      importRawLines: vi.fn(async () => ({ newVersions: 0, reviews: 0 })),
      ensureAutoBundles,
      listWeights: async () => [],
      listBundleComponents: async () => [],
      listChannelMaps: async () => [],
      listProvinceMaps: async () => [],
      listCityMaps: async () => [],
    } as unknown as DataStore);
    const job = await detailJob();
    await advancePull(job.id, 40_000);
    expect(paths).not.toContain("/inventory/items/22");
    expect(ensureAutoBundles).toHaveBeenCalledTimes(1);
    expect(ensureAutoBundles).toHaveBeenCalledWith([expect.objectContaining({ bundleSku: "PAKET" })]);
  });

  it("still creates a bundle from an allowed location when settings locations are empty", async () => {
    const bundleOrder = {
      ...detailOrder,
      items: [{
        ...detailOrder.items[0],
        item_id: 11,
        is_bundle: true,
        item_code: "PAKET",
        description: "Paket",
        loc_name: "Lintas Sby",
      }],
    };
    vi.spyOn(JubelioClient.prototype, "get").mockImplementation(async (path: string) => {
      if (path.startsWith("/sales/orders/")) return bundleOrder;
      if (path === "/inventory/items/11") {
        return { item_code: "PAKET", item_name: "Paket", bundles: [{ item_code: "A", qty: 1, sell_price: 100 }] };
      }
      throw new Error(`unexpected Jubelio path ${path}`);
    });
    const ensureAutoBundles = vi.fn(async () => ["PAKET"]);
    vi.mocked(getStore).mockResolvedValue({
      getSettings: async () => ({ jubelioLocations: [] }),
      importRawLines: vi.fn(async () => ({ newVersions: 0, reviews: 0 })),
      ensureAutoBundles,
      listWeights: async () => [],
      listBundleComponents: async () => [],
      listChannelMaps: async () => [],
      listProvinceMaps: async () => [],
      listCityMaps: async () => [],
    } as unknown as DataStore);
    const job = await detailJob();
    await advancePull(job.id, 40_000);
    expect(ensureAutoBundles).toHaveBeenCalledWith([expect.objectContaining({ bundleSku: "PAKET" })]);
  });

  it("does not clean up when the import saved no new version", async () => {
    const importRawLines = vi.fn(async () => ({ newVersions: 0, reviews: 0 }));
    vi.mocked(getStore).mockResolvedValue({
      getSettings: async () => ({ jubelioLocations: ["Lintas Sby"] }),
      importRawLines,
      listWeights: async () => [],
      listBundleComponents: async () => [],
      listChannelMaps: async () => [],
      listProvinceMaps: async () => [],
      listCityMaps: async () => [],
    } as unknown as DataStore);
    const job = await detailJob();
    await advancePull(job.id, 40_000);
    expect(ensureProducts).toHaveBeenCalled();
    expect(deactivateSupersededProducts).not.toHaveBeenCalled();
  });
});
