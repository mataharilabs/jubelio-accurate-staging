import { describe, expect, it } from "vitest";
import { BUYER_CODE_FROM_DAY, buyerCodeFromName, usesBuyerCode } from "@/lib/cleanup/customer-code";
import { customerCode, resolveCustomerCode, type CleanLine } from "@/lib/cleanup/rapikan";
import { buildManualOrder } from "@/lib/domain/manual-order";
import { versionFromCleanLines } from "@/lib/domain/orders";
import { planCancels, planImport } from "@/lib/domain/plan";

describe("buyerCodeFromName", () => {
  it("takes the first 5 characters exactly as stored", () => {
    expect(buyerCodeFromName("S**** D*****")).toBe("S****");
    expect(buyerCodeFromName("Yolanda Kamar No 37")).toBe("Yolan");
    expect(buyerCodeFromName("m***anto")).toBe("m***a");
  });

  it("does not trim, uppercase or skip any character", () => {
    expect(buyerCodeFromName("ab cd ef")).toBe("ab cd");
    expect(buyerCodeFromName("  abcd")).toBe("  abc");
    expect(buyerCodeFromName("V*** ✿")).toBe("V*** ");
    expect(buyerCodeFromName("12345678")).toBe("12345");
    expect(buyerCodeFromName("-_.,!x")).toBe("-_.,!");
    expect(buyerCodeFromName("A***lia ")).toBe("A***l");
  });

  it("counts Unicode characters, not bytes or UTF-16 units", () => {
    expect(buyerCodeFromName("😀😀😀😀😀😀")).toBe("😀😀😀😀😀");
    expect(buyerCodeFromName("😀a😀b😀c")).toBe("😀a😀b😀");
    expect(buyerCodeFromName("Ñandú Pérez")).toBe("Ñandú");
    expect(buyerCodeFromName("田中太郎さん")).toBe("田中太郎さ");
    expect(Array.from(buyerCodeFromName("😀😀😀😀😀😀")).length).toBe(5);
  });

  it("keeps a name shorter than 5 characters whole", () => {
    expect(buyerCodeFromName("Rita")).toBe("Rita");
    expect(buyerCodeFromName("i**")).toBe("i**");
    expect(buyerCodeFromName("😀")).toBe("😀");
    expect(buyerCodeFromName("abcde")).toBe("abcde");
  });

  it("gives an empty code for a null, undefined, empty or blank name", () => {
    expect(buyerCodeFromName(null)).toBe("");
    expect(buyerCodeFromName(undefined)).toBe("");
    expect(buyerCodeFromName("")).toBe("");
    expect(buyerCodeFromName("   ")).toBe("");
  });
});

describe("usesBuyerCode (order day, WIB)", () => {
  it("starts on 2026-12-01", () => {
    expect(BUYER_CODE_FROM_DAY).toBe("2026-12-01");
    expect(usesBuyerCode("2026-11-30")).toBe(false);
    expect(usesBuyerCode("2026-12-01")).toBe(true);
    expect(usesBuyerCode("2026-12-31")).toBe(true);
    expect(usesBuyerCode("2027-01-01")).toBe(true);
    expect(usesBuyerCode("2026-12-01T00:00:00")).toBe(true);
  });

  it("is false for a missing or malformed day", () => {
    expect(usesBuyerCode("")).toBe(false);
    expect(usesBuyerCode(null)).toBe(false);
    expect(usesBuyerCode(undefined)).toBe(false);
    expect(usesBuyerCode("01/12/2026")).toBe(false);
  });
});

describe("resolveCustomerCode", () => {
  it("keeps the old rule before 1 December", () => {
    expect(resolveCustomerCode("Rina Wati", "2026-11-30", null)).toBe(customerCode("Rina Wati"));
    expect(resolveCustomerCode("Rina Wati", "2026-11-30", null)).toBe("RIN");
    expect(resolveCustomerCode("Rina Wati", "2026-11-30", "ABC")).toBe("ABC");
  });

  it("always recomputes from the buyer name from 1 December, ignoring a code from a file", () => {
    expect(resolveCustomerCode("S**** D*****", "2026-12-01", null)).toBe("S****");
    expect(resolveCustomerCode("S**** D*****", "2026-12-01", "SDX")).toBe("S****");
    expect(resolveCustomerCode("", "2026-12-01", "XXX")).toBe("");
  });
});

function line(patch: Partial<CleanLine> = {}): CleanLine {
  return {
    tanggal: "2026-12-01T00:00:00",
    day: "2026-12-01",
    noPesanan: "ORD-1",
    channel: "Shopee",
    storeName: "Toko B",
    sku: "SKU-1",
    productName: "Madu",
    qty: 1,
    unitPrice: 1000,
    subTotal: 1000,
    totalNilaiPesanan: 1000,
    totalDiskon: 0,
    unitDiskon: 0,
    revenuePerUnit: 1000,
    customerName: "S**** D*****",
    customerCode: "SDX",
    province: "Jawa Timur",
    city: "Kota Surabaya",
    kurir: "SPX",
    status: "COMPLETED",
    lokasiGudang: null,
    missingWeight: false,
    bundleKey: null,
    flags: [],
    ...patch,
  };
}

const meta = { id: "v1", versionNo: 1, importId: null, source: "import_raw" as const, createdAt: "2026-12-02T00:00:00.000Z", createdBy: null };

describe("order version customer code", () => {
  it("1 December 00:00 WIB gets the new code, 30 November 23:59 WIB keeps the old one", () => {
    const dec = versionFromCleanLines([line({ tanggal: "2026-12-01T00:00:00", day: "2026-12-01" })], meta);
    const nov = versionFromCleanLines([line({ tanggal: "2026-11-30T23:59:59", day: "2026-11-30", customerCode: "" })], meta);
    expect(dec.customerCode).toBe("S****");
    expect(nov.customerCode).toBe("SDX");
  });

  it("stores an emoji name by character and an empty name as an empty code", () => {
    expect(versionFromCleanLines([line({ customerName: "😀😀😀😀😀😀" })], meta).customerCode).toBe("😀😀😀😀😀");
    expect(versionFromCleanLines([line({ customerName: "" })], meta).customerCode).toBe("");
    expect(versionFromCleanLines([line({ customerName: "Ayu" })], meta).customerCode).toBe("Ayu");
  });

  it("recomputes the code when the name changes on a re-import", () => {
    const first = planImport(new Map(), [line()], { importId: null, source: "import_raw", createdAt: "2026-12-02T00:00:00.000Z", createdBy: null });
    expect(first.versions[0].customerCode).toBe("S****");
    const current = new Map([[first.versions[0].noPesanan, first.versions[0]]]);
    const again = planImport(current, [line({ customerName: "Budi Santoso" })], { importId: null, source: "import_raw", createdAt: "2026-12-03T00:00:00.000Z", createdBy: null });
    expect(again.versions).toHaveLength(1);
    expect(again.versions[0].customerName).toBe("Budi Santoso");
    expect(again.versions[0].customerCode).toBe("Budi ");
    expect(again.retireIds).toEqual([first.versions[0].id]);
  });

  it("a re-import with the same name creates no new version", () => {
    const first = planImport(new Map(), [line()], { importId: null, source: "import_raw", createdAt: "2026-12-02T00:00:00.000Z", createdBy: null });
    const current = new Map([[first.versions[0].noPesanan, first.versions[0]]]);
    const again = planImport(current, [line()], { importId: null, source: "import_raw", createdAt: "2026-12-03T00:00:00.000Z", createdBy: null });
    expect(again.versions).toHaveLength(0);
    expect(again.unchanged).toBe(1);
  });

  it("cancelling an order keeps its code", () => {
    const first = planImport(new Map(), [line()], { importId: null, source: "import_raw", createdAt: "2026-12-02T00:00:00.000Z", createdBy: null });
    const current = new Map([[first.versions[0].noPesanan, first.versions[0]]]);
    const cancelled = planCancels(current, [{ noPesanan: "ORD-1", status: "CANCELED", day: "2026-12-01", tanggal: null }], { importId: null, createdAt: "2026-12-03T00:00:00.000Z", createdBy: null });
    expect(cancelled.versions).toHaveLength(1);
    expect(cancelled.versions[0].status).toBe("CANCELED");
    expect(cancelled.versions[0].customerCode).toBe("S****");
  });

  it("a manual order follows the same rule on its WIB day", () => {
    const products = new Map([["SKU-1", "Madu"]]);
    const input = { noPesanan: "M-1", channel: "Shopee", storeName: "Toko", customerName: " Rina Wati ", status: "SHIPPED", province: "Jawa Timur", city: "Kota Surabaya", kurir: "", lines: [{ sku: "SKU-1", qty: 1, unitPrice: 1000, unitDiskon: 0 }] };
    const m = { createdAt: "2026-12-02T00:00:00.000Z", createdBy: null };
    const dec = buildManualOrder({ ...input, tanggal: "2026-12-01T00:00" }, products, m);
    const nov = buildManualOrder({ ...input, tanggal: "2026-11-30T23:59" }, products, m);
    expect(dec.day).toBe("2026-12-01");
    expect(dec.customerName).toBe("Rina Wati");
    expect(dec.customerCode).toBe("Rina ");
    expect(nov.day).toBe("2026-11-30");
    expect(nov.customerCode).toBe("RIN");
  });
});
