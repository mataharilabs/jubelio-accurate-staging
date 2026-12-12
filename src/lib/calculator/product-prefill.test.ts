import { describe, expect, it } from "vitest";
import { normalizeChannelFees } from "@/lib/calculator/channel-fees";
import { applyPriceListPrices, priceChannelForName, productChannels, productPrefill, type CalculatorProductData } from "@/lib/calculator/product-prefill";
import { calculatorInputFromUnknown, defaultCalculatorInput, simulateCalculator, simulateChannel } from "@/lib/domain/profit-calculator";
import { defaultPriceListSettings } from "@/lib/pricelist/pricing";

const settings = defaultPriceListSettings();
const fees = normalizeChannelFees([
  { channel: "Shopee", adminPct: 10, paymentPct: 2, servicePct: 8, fixedPerOrder: 1250 },
  { channel: "POS", paymentPct: 1 },
  { channel: "Website", paymentPct: 3 },
]);

function data(patch: Partial<CalculatorProductData> = {}): CalculatorProductData {
  return { sku: "S-1", name: "Sabun", categoryId: "c1", categoryName: "Sabun Mandi", hpp: 40_000, srp: 100_000, fees, feeMissingChannels: [], feeStatus: "ok", settings, srpMissing: false, categoryFeesMissing: false, ...patch };
}

describe("per-channel harga jual in the Calculator", () => {
  it("a channel's own price wins over the main harga jual; empty or 0 uses the main price", () => {
    const input = { ...defaultCalculatorInput(), hpp: 40_000, sellingPrice: 100_000 };
    const own = simulateChannel(input, { channel: "POS", adminPct: 0, paymentPct: 0, servicePct: 0, fixedPerOrder: 0, sellingPrice: 90_000 });
    expect(own.sellingPrice).toBe(90_000);
    expect(own.profitPerUnit).toBe(50_000);
    const main = simulateChannel(input, { channel: "POS", adminPct: 0, paymentPct: 0, servicePct: 0, fixedPerOrder: 0, sellingPrice: 0 });
    expect(main.sellingPrice).toBe(100_000);
  });

  it("saved scenarios keep channel prices and the data source; older scenarios load without them", () => {
    const saved = calculatorInputFromUnknown({ ...defaultCalculatorInput(), source: "product", channels: [{ channel: "Offline Tier 1", adminPct: 0, sellingPrice: 80_000 }, { channel: "Shopee", adminPct: 5, sellingPrice: "" }] });
    expect(saved?.source).toBe("product");
    expect(saved?.channels[0]).toEqual({ channel: "Offline Tier 1", adminPct: 0, paymentPct: 0, servicePct: 0, fixedPerOrder: 0, sellingPrice: 80_000 });
    expect(saved?.channels[1]).not.toHaveProperty("sellingPrice");
    const old = calculatorInputFromUnknown({ ...defaultCalculatorInput(), source: "weird" });
    expect(old).not.toHaveProperty("source");
  });
});

describe("Calculator: Data produk", () => {
  it("fills HPP, SRP, category fees, and price list prices; keeps marketing and packing", () => {
    const current = { ...defaultCalculatorInput(), marketing: { mode: "percent" as const, value: 7 }, packingPerOrder: 1500 };
    const filled = productPrefill(current, data());
    expect(filled.basis).toBe("srp");
    expect(filled.notes).toEqual([]);
    expect(filled.input).toMatchObject({ hpp: 40_000, sellingPrice: 100_000, source: "product", packingPerOrder: 1500, marketing: { mode: "percent", value: 7 } });
    const by = Object.fromEntries(filled.input.channels.map((row) => [row.channel, row]));
    expect(Object.keys(by)).toEqual(["Shopee", "TikTok Shop", "Tokopedia", "Lazada", "Blibli", "POS", "Website", "Internal", "Offline Tier 1", "Offline Tier 2", "Offline Distributor"]);
    expect(by.Shopee).toMatchObject({ adminPct: 10, servicePct: 8 });
    expect(by.Shopee).not.toHaveProperty("sellingPrice");
    expect(by.Website?.sellingPrice).toBe(95_000);
    expect(by.POS?.sellingPrice).toBe(90_000);
    expect(by.Internal).toMatchObject({ sellingPrice: 88_000, adminPct: 0, paymentPct: 0, fixedPerOrder: 0 });
    expect(by["Offline Tier 1"]?.sellingPrice).toBe(80_000);
    expect(by["Offline Tier 2"]?.sellingPrice).toBe(75_000);
    expect(by["Offline Distributor"]?.sellingPrice).toBe(70_000);
    const results = Object.fromEntries(simulateCalculator(filled.input).map((row) => [row.channel, row]));
    expect(results["Offline Distributor"]?.sellingPrice).toBe(70_000);
    expect(results.Shopee?.sellingPrice).toBe(100_000);
  });

  it("uses the history price as SRP when none is saved, and explains missing category, SRP, or HPP", () => {
    const filled = productPrefill(defaultCalculatorInput(), data({ srp: null, categoryId: null, categoryName: null, feeStatus: "noCategory", hpp: null }), 80_000);
    expect(filled.basis).toBe("history");
    expect(filled.input.sellingPrice).toBe(80_000);
    expect(filled.input.channels.find((row) => row.channel === "POS")?.sellingPrice).toBe(72_000);
    expect(filled.notes.join(" ")).toMatch(/Tentukan kategori dulu/);
    expect(filled.notes.join(" ")).toMatch(/SRP belum diisi/);
    expect(filled.notes.join(" ")).toMatch(/belum punya HPP/);
    const none = productPrefill({ ...defaultCalculatorInput(), sellingPrice: 12_345 }, data({ srp: null }), null);
    expect(none.basis).toBeNull();
    expect(none.input.sellingPrice).toBe(12_345);
    expect(none.input.channels.every((row) => row.sellingPrice == null)).toBe(true);
  });

  it("re-derives channel prices from a typed SRP and leaves other rows alone", () => {
    const rows = applyPriceListPrices([...productChannels(fees), { channel: "Toko teman", adminPct: 0, paymentPct: 0, servicePct: 0, fixedPerOrder: 0, sellingPrice: 1 }], 200_000, settings);
    const by = Object.fromEntries(rows.map((row) => [row.channel, row]));
    expect(by.Lazada?.sellingPrice).toBeUndefined();
    expect(by.Website?.sellingPrice).toBe(190_000);
    expect(by["Offline Tier 2"]?.sellingPrice).toBe(150_000);
    expect(by["Toko teman"]?.sellingPrice).toBe(1);
    expect(priceChannelForName("offline distributor")).toBe("distributor");
    expect(priceChannelForName("Jubelio POS")).toBe("pos");
  });
});

describe("Calculator: kategori dengan channel yang belum diisi (AJ-39)", () => {
  const partial = normalizeChannelFees([{ channel: "Shopee", adminPct: 10, paymentPct: 2, servicePct: 8, fixedPerOrder: 1250 }, { channel: "POS", paymentPct: 1 }]).filter((row) => row.channel === "Shopee" || row.channel === "POS");

  it("keeps only channels with a fee row (no zero rows), and names the missing ones in a note", () => {
    const filled = productPrefill(defaultCalculatorInput(), data({ fees: partial, feeMissingChannels: ["TikTok Shop", "Tokopedia", "Lazada", "Blibli", "Website"] }));
    const names = filled.input.channels.map((row) => row.channel);
    expect(names).toEqual(["Shopee", "POS", "Internal", "Offline Tier 1", "Offline Tier 2", "Offline Distributor"]);
    expect(filled.notes.join(" ")).toMatch(/Biaya platform belum diisi untuk: TikTok Shop, Tokopedia, Lazada, Blibli, Website/);
    expect(filled.notes.join(" ")).not.toMatch(/dihitung 0/);
    const results = Object.fromEntries(simulateCalculator(filled.input).map((row) => [row.channel, row]));
    expect(results.Shopee?.marginPct).not.toBeNull();
    expect(results.POS?.sellingPrice).toBe(90_000);
    expect(results.Blibli).toBeUndefined();
  });

  it("an explicit 0 fee row stays a channel with a margin", () => {
    const zero = [{ channel: "Shopee", adminPct: 0, paymentPct: 0, servicePct: 0, fixedPerOrder: 0 }];
    const filled = productPrefill(defaultCalculatorInput(), data({ fees: zero, feeMissingChannels: [] }));
    expect(filled.notes).toEqual([]);
    expect(filled.input.channels[0]).toMatchObject({ channel: "Shopee", adminPct: 0 });
  });
});
