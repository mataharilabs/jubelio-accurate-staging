import { describe, expect, it } from "vitest";
import { channelFeeFromDb, channelFeePayload, channelFeesAreZero, isMissingChannelFeeTable, normalizeChannelFees, zeroChannelFees } from "@/lib/calculator/channel-fees";
import { CALCULATOR_CHANNELS } from "@/lib/domain/profit-calculator";

describe("shared channel fees", () => {
  it("always returns every standard channel in order, at 0 when nothing is stored", () => {
    const rows = normalizeChannelFees([]);
    expect(rows.map((row) => row.channel)).toEqual([...CALCULATOR_CHANNELS]);
    expect(channelFeesAreZero(rows)).toBe(true);
    expect(channelFeesAreZero(zeroChannelFees())).toBe(true);
    expect(normalizeChannelFees(null)).toEqual(rows);
  });

  it("keeps stored values, fills POS and Website, and drops negative or invalid numbers", () => {
    const rows = normalizeChannelFees([
      { channel: "Shopee", adminPct: 7, paymentPct: "5", servicePct: -3, fixedPerOrder: 1250 },
      { channel: "Jubelio POS", paymentPct: 1.5 },
      { channel: "Website", paymentPct: "abc", fixedPerOrder: 2000 },
    ]);
    const by = Object.fromEntries(rows.map((row) => [row.channel, row]));
    expect(by.Shopee).toEqual({ channel: "Shopee", adminPct: 7, paymentPct: 5, servicePct: 0, fixedPerOrder: 1250 });
    expect(by.POS).toEqual({ channel: "POS", adminPct: 0, paymentPct: 1.5, servicePct: 0, fixedPerOrder: 0 });
    expect(by.Website).toEqual({ channel: "Website", adminPct: 0, paymentPct: 0, servicePct: 0, fixedPerOrder: 2000 });
    expect(by.Lazada?.adminPct).toBe(0);
    expect(channelFeesAreZero(rows)).toBe(false);
  });

  it("keeps an extra channel after the standard ones and ignores a duplicate", () => {
    const rows = normalizeChannelFees([
      { channel: "Offline Market", adminPct: 3 },
      { channel: "Shopee", adminPct: 7 },
      { channel: "shopee", adminPct: 99 },
    ]);
    expect(rows.slice(0, 7).map((row) => row.channel)).toEqual([...CALCULATOR_CHANNELS]);
    expect(rows[0]?.adminPct).toBe(7);
    expect(rows[7]).toMatchObject({ channel: "Offline Market", adminPct: 3 });
    expect(rows).toHaveLength(8);
  });

  it("accepts an object body whose fees are objects, and rejects null or a non-array", () => {
    const rows = [{ channel: "Shopee", adminPct: 7 }];
    expect(channelFeePayload({ fees: rows })).toBe(rows);
    expect(channelFeePayload({ fees: [] })).toEqual([]);
    expect(channelFeePayload(null)).toBeNull();
    expect(channelFeePayload([])).toBeNull();
    expect(channelFeePayload({})).toBeNull();
    expect(channelFeePayload({ fees: null })).toBeNull();
    expect(channelFeePayload({ fees: [null] })).toBeNull();
    expect(channelFeePayload({ fees: ["Shopee"] })).toBeNull();
  });

  it("treats only a missing channel_fee_defaults relation as an unapplied migration", () => {
    expect(isMissingChannelFeeTable(null)).toBe(false);
    expect(isMissingChannelFeeTable({ code: "42P01", message: 'relation "channel_fee_defaults" does not exist' })).toBe(true);
    expect(isMissingChannelFeeTable({ code: "PGRST205", message: "Could not find the table 'public.channel_fee_defaults' in the schema cache" })).toBe(true);
    expect(isMissingChannelFeeTable({ code: "42P01" })).toBe(true);
    expect(isMissingChannelFeeTable({ code: "PGRST204", message: "Could not find the 'admin_pct' column of 'channel_fee_defaults' in the schema cache" })).toBe(false);
    expect(isMissingChannelFeeTable({ code: "23514", message: 'new row for relation "channel_fee_defaults" violates check constraint "channel_fee_defaults_nonneg"' })).toBe(false);
    expect(isMissingChannelFeeTable({ code: "42703", message: 'column "admin_pct" of relation "channel_fee_defaults" does not exist' })).toBe(false);
    expect(isMissingChannelFeeTable({ code: "42P01", message: 'relation "other_table" does not exist' })).toBe(false);
    expect(isMissingChannelFeeTable({ message: "schema cache" })).toBe(false);
    expect(isMissingChannelFeeTable({ message: "does not exist" })).toBe(false);
  });

  it("reads a database row", () => {
    expect(channelFeeFromDb({ channel: " POS ", admin_pct: "0", payment_pct: "2.5", service_pct: null, fixed_per_order: "0" })).toEqual({
      channel: "POS",
      adminPct: 0,
      paymentPct: 2.5,
      servicePct: 0,
      fixedPerOrder: 0,
    });
    expect(channelFeeFromDb({ channel: "" })).toBeNull();
  });
});
