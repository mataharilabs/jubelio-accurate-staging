import { describe, expect, it } from "vitest";
import {
  DETAIL_EMPTY_LINES,
  DETAIL_ITEM_NO_AND_QTY,
  DETAIL_NESTED_ITEM,
  DETAIL_REJECTED,
  DETAIL_WITHOUT_LINES,
  DETAIL_WRAPPED_LIST,
} from "@/lib/accurate/invoice-detail.fixtures";
import { buildInvoice, invoiceListQuery, invoiceQuantityMismatch, parseSalesInvoiceDetail, readExistingInvoice, type ExistingInvoiceLine } from "@/lib/accurate/invoice";
import { SEEDED_SKU_SYNC_MAPS } from "@/lib/products/sku-sync-map";
import { defaultSettings } from "@/lib/db/defaults";
import type { OrderLine, OrderVersion } from "@/lib/db/types";

function version(patch: Partial<OrderVersion> = {}): OrderVersion {
  return {
    id: "v",
    noPesanan: "261026K5CE6NNP",
    versionNo: 1,
    importId: null,
    source: "import_clean",
    createdAt: "2026-10-26T00:00:00.000Z",
    createdBy: null,
    isCurrent: true,
    tanggal: "2026-10-26T03:17:29",
    day: "2026-10-26",
    channel: "Shopee",
    storeName: "Jansen Official Store",
    customerName: "Elops",
    customerCode: "ELO",
    province: "Jawa Timur",
    city: "Kota Surabaya",
    kurir: "SPX",
    status: "SHIPPED",
    lokasiGudang: "Lintas Sby",
    totalNilaiPesanan: 275000,
    totalDiskon: 8000,
    qty: 16,
    revenue: 267000,
    lines: [
      {
        id: "l",
        sku: "FLMFDX003LS",
        productName: "Flimty",
        qty: 16,
        unitPrice: 17187.5,
        subTotal: 275000,
        unitDiskon: 500,
        revenuePerUnit: 16687.5,
        missingWeight: false,
        bundleKey: null,
        unitCogs: null,
        flags: [],
      },
    ],
    ...patch,
  };
}

describe("buildInvoice", () => {
  it("sends unit price per piece and itemCashDiscount as unit diskon times qty", () => {
    const draft = buildInvoice(version(), defaultSettings(), null, undefined, { customerNo: "C-ELOPS", customerName: "Elops" });
    expect(draft.blockedReason).toBeNull();
    expect(draft.fields.customerNo).toBe("C-ELOPS");
    expect(draft.customerName).toBe("Elops");
    expect(draft.fields.transDate).toBe("26/10/2026");
    expect(draft.fields.branchName).toBe("Lintas Surabaya");
    expect(draft.fields["detailItem[0].itemNo"]).toBe("FLMFDX003LS");
    expect(draft.fields["detailItem[0].quantity"]).toBe("16");
    expect(draft.fields["detailItem[0].unitPrice"]).toBe("17187.5");
    expect(draft.fields["detailItem[0].itemCashDiscount"]).toBe("8000");
    expect(draft.fields["detailItem[0].warehouseName"]).toBe("Gudang Lintas Surabaya");
    expect(draft.action).toBe("create");
  });

  it("updates an existing invoice when Accurate already has an id", () => {
    const draft = buildInvoice(version(), defaultSettings(), "99");
    expect(draft.fields.id).toBe("99");
    expect(draft.action).toBe("update");
  });

  it("uses the buyer name and ignores channel customer mappings", () => {
    const unresolved = buildInvoice(version(), defaultSettings());
    expect(unresolved.fields.customerNo).toBeUndefined();
    expect(unresolved.blockedReason).toMatch(/Elops/);
    expect(unresolved.blockedReason).not.toMatch(/SHOPEE/);
  });

  it("falls back to the default customer only when the buyer name is empty", () => {
    const draft = buildInvoice(version({ customerName: "  " }), defaultSettings());
    expect(draft.blockedReason).toBeNull();
    expect(draft.fields.customerNo).toBe("UMUM");
    expect(draft.customerName).toBe("Pelanggan Umum");
  });

  it("sends the order number as the invoice number and marks prices as PPN-inclusive", () => {
    const current = version({
      noPesanan: "261116DDSHB0GM",
      totalNilaiPesanan: 51900,
      totalDiskon: 0,
      revenue: 51900,
      qty: 1,
      lines: [{
        ...version().lines[0],
        qty: 1,
        unitPrice: 51900,
        subTotal: 51900,
        unitDiskon: 0,
        revenuePerUnit: 51900,
      }],
    });
    const draft = buildInvoice(current, defaultSettings(), null, undefined, { customerNo: "C-1", customerName: "Elops" });
    expect(draft.blockedReason).toBeNull();
    expect(draft.action).toBe("create");
    expect(draft.fields.number).toBe("261116DDSHB0GM");
    expect(draft.fields.typeAutoNumber).toBeUndefined();
    expect(draft.body).not.toContain("typeAutoNumber");
    expect(draft.fields.taxable).toBe("true");
    expect(draft.fields.inclusiveTax).toBe("true");
    expect(draft.fields["detailItem[0].useTax1"]).toBe("true");
    expect(draft.fields["detailItem[0].useTax2"]).toBe("false");
    expect(draft.fields["detailItem[0].useTax3"]).toBe("false");
    expect(draft.fields["detailItem[0].unitPrice"]).toBe("51900");
    expect(draft.net).toBe(51900);
  });

  it("keeps the same invoice number when updating an existing Accurate id", () => {
    const draft = buildInvoice(version(), defaultSettings(), "99", undefined, { customerNo: "C-ELOPS", customerName: "Elops" });
    expect(draft.action).toBe("update");
    expect(draft.fields.id).toBe("99");
    expect(draft.fields.number).toBe("261026K5CE6NNP");
    expect(draft.fields.taxable).toBe("true");
    expect(draft.fields.inclusiveTax).toBe("true");
    expect(draft.fields.typeAutoNumber).toBeUndefined();
  });

  it("refuses an order number longer than Accurate's transaction number", () => {
    const draft = buildInvoice(version({ noPesanan: "N".repeat(51) }), defaultSettings(), null, undefined, { customerNo: "C-1", customerName: "Elops" });
    expect(draft.fields.number).toBeUndefined();
    expect(draft.fields.typeAutoNumber).toBeUndefined();
    expect(draft.blockedReason).toMatch(/terlalu panjang/);
    expect(draft.blockedReason).toMatch(/51 karakter, maksimal 50/);
  });

  it("reads an existing invoice by exact number from detail or list", () => {
    expect(invoiceListQuery("261116DDSHB0GM")).toContain("filter.number.op=EQUAL");
    expect(invoiceListQuery("261116DDSHB0GM")).toContain("filter.number.val=261116DDSHB0GM");
    expect(readExistingInvoice({ s: true, d: { id: 42, number: "261116DDSHB0GM" } }, "261116DDSHB0GM")).toEqual({
      id: "42",
      number: "261116DDSHB0GM",
    });
    expect(readExistingInvoice({ s: true, d: [{ id: 7, no: "261116DDSHB0GM" }, { id: 8, number: "LAIN" }] }, "261116DDSHB0GM")).toEqual({
      id: "7",
      number: "261116DDSHB0GM",
    });
    expect(readExistingInvoice({ s: true, d: [{ id: 8, number: "LAIN" }] }, "261116DDSHB0GM")).toBeNull();
    expect(readExistingInvoice({ s: false, d: ["Data tidak ditemukan"] }, "261116DDSHB0GM")).toBeNull();
    expect(() => readExistingInvoice({ s: false, d: ["Database terkunci"] }, "261116DDSHB0GM")).toThrow(/terkunci/);
  });

  it("blocks a line whose bundle weight is missing", () => {
    const current = version();
    current.lines = [{ ...current.lines[0], missingWeight: true, unitPrice: null, unitDiskon: null, bundleKey: "BDL-ITEM" }];
    const draft = buildInvoice(current, defaultSettings());
    expect(draft.blockedReason).toMatch(/Bobot bundle tidak ada/);
  });

  it("allows a Rp0 unit price and blocks a negative unit price before sending to Accurate", () => {
    const free = version();
    free.lines = [{ ...free.lines[0], sku: "FREEGIFT-NET", productName: "Free Gift Soapnet", qty: 1, unitPrice: 0, subTotal: 0, unitDiskon: 0, revenuePerUnit: 0 }];
    const zero = buildInvoice(free, defaultSettings(), null, undefined, { customerNo: "C-ELOPS", customerName: "Elops" });
    expect(zero.blockedReason).toBeNull();
    expect(zero.fields["detailItem[0].unitPrice"]).toBe("0");

    const negative = version();
    negative.lines = [{ ...negative.lines[0], sku: "FREEGIFT-NET", productName: "Free Gift Soapnet", qty: 1, unitPrice: -0.01, subTotal: -0.01, unitDiskon: 0, revenuePerUnit: -0.01 }];
    const blocked = buildInvoice(negative, defaultSettings(), null, undefined, { customerNo: "C-ELOPS", customerName: "Elops" });
    expect(blocked.blockedReason).toMatch(/Harga SKU FREEGIFT-NET tidak boleh negatif/);
  });

  it("keeps the create payload unchanged when existing lines are passed without an Accurate id", () => {
    const current = version();
    const resolved = { customerNo: "C-ELOPS", customerName: "Elops" };
    const created = buildInvoice(current, defaultSettings(), null, undefined, resolved);
    const ignored = buildInvoice(current, defaultSettings(), null, undefined, resolved, [
      { detailId: "501", itemNo: "FLMFDX003LS", quantity: 16 },
    ]);
    expect(ignored.action).toBe("create");
    expect(ignored.fields).toEqual(created.fields);
    expect(ignored.body).toBe(created.body);
    expect(ignored.fields["detailItem[0].id"]).toBeUndefined();
  });

  it("updates the existing Mirai line in place instead of adding another", () => {
    const same = buildInvoice(mirai(10), defaultSettings(), "99", undefined, { customerNo: "UMUM", customerName: "Pelanggan Umum" }, [
      { detailId: "501", itemNo: "MIRAI", quantity: 10 },
    ]);
    expect(same.blockedReason).toBeNull();
    expect(same.action).toBe("update");
    expect(same.fields.id).toBe("99");
    expect(same.fields["detailItem[0].id"]).toBe("501");
    expect(same.fields["detailItem[0].itemNo"]).toBe("MIRAI");
    expect(same.fields["detailItem[0].quantity"]).toBe("10");
    expect(same.fields["detailItem[0].unitPrice"]).toBe("1000");
    expect(same.fields["detailItem[0].itemCashDiscount"]).toBe("0");
    expect(same.fields["detailItem[0].useTax1"]).toBe("true");
    expect(same.fields["detailItem[1].itemNo"]).toBeUndefined();
    expect(same.fields["detailItem[1]._status"]).toBeUndefined();
    expect(same.body).toBe(new URLSearchParams(Object.entries(same.fields)).toString());

    const reduced = buildInvoice(mirai(5), defaultSettings(), "99", undefined, { customerNo: "UMUM", customerName: "Pelanggan Umum" }, [
      { detailId: "501", itemNo: "MIRAI", quantity: 10 },
    ]);
    expect(reduced.fields["detailItem[0].id"]).toBe("501");
    expect(reduced.fields["detailItem[0].quantity"]).toBe("5");
    expect(reduced.fields["detailItem[1].id"]).toBeUndefined();
  });

  it("deletes an Accurate line the web order no longer has and adds a web line without an id", () => {
    const current = mirai(2);
    current.lines = [{ ...miraiLine("BARU", 2), id: "new" }];
    const draft = buildInvoice(current, defaultSettings(), "99", undefined, { customerNo: "UMUM", customerName: "Pelanggan Umum" }, [
      { detailId: "501", itemNo: "MIRAI", quantity: 10 },
    ]);
    expect(draft.fields["detailItem[0].id"]).toBeUndefined();
    expect(draft.fields["detailItem[0].itemNo"]).toBe("BARU");
    expect(draft.fields["detailItem[0].quantity"]).toBe("2");
    expect(draft.fields["detailItem[1].id"]).toBe("501");
    expect(draft.fields["detailItem[1]._status"]).toBe("delete");
    expect(draft.fields["detailItem[1].itemNo"]).toBeUndefined();
    expect(draft.fields["detailItem[2].id"]).toBeUndefined();
  });

  it("pairs duplicate SKUs in sequence and deletes the leftover Accurate line", () => {
    const current = mirai(3);
    current.lines = [miraiLine("MIRAI", 3), { ...miraiLine("MIRAI", 4), id: "l2" }];
    current.qty = 7;
    const existing: ExistingInvoiceLine[] = [
      { detailId: "a", itemNo: "MIRAI", quantity: 10 },
      { detailId: "b", itemNo: "MIRAI", quantity: 4 },
      { detailId: "c", itemNo: "LAIN", quantity: 1 },
    ];
    const draft = buildInvoice(current, defaultSettings(), "99", undefined, { customerNo: "UMUM", customerName: "Pelanggan Umum" }, existing);
    expect(draft.fields["detailItem[0].id"]).toBe("a");
    expect(draft.fields["detailItem[0].quantity"]).toBe("3");
    expect(draft.fields["detailItem[1].id"]).toBe("b");
    expect(draft.fields["detailItem[1].quantity"]).toBe("4");
    expect(draft.fields["detailItem[2].id"]).toBe("c");
    expect(draft.fields["detailItem[2]._status"]).toBe("delete");
  });
});

describe("parseSalesInvoiceDetail", () => {
  it("reads detail.do lines from nested item, itemNo, and a wrapped list", () => {
    expect(parseSalesInvoiceDetail(DETAIL_NESTED_ITEM)).toEqual([
      { detailId: "501", itemNo: "MIRAI", quantity: 10 },
    ]);
    expect(parseSalesInvoiceDetail(DETAIL_ITEM_NO_AND_QTY)).toEqual([
      { detailId: "502", itemNo: "MIRAI", quantity: 5 },
      { detailId: "503", itemNo: "LAIN", quantity: 1 },
    ]);
    expect(parseSalesInvoiceDetail(DETAIL_WRAPPED_LIST)).toEqual([
      { detailId: "504", itemNo: "MIRAI", quantity: 2.5 },
    ]);
    expect(parseSalesInvoiceDetail(DETAIL_EMPTY_LINES)).toEqual([]);
  });

  it("rejects a failed envelope and a body without the detail rows", () => {
    expect(() => parseSalesInvoiceDetail(DETAIL_REJECTED)).toThrow(/tidak ditemukan/);
    expect(() => parseSalesInvoiceDetail(DETAIL_WITHOUT_LINES)).toThrow(/daftar baris/);
    expect(() => parseSalesInvoiceDetail({ s: true, d: { detailItem: [{ id: 1, quantity: 1 }] } })).toThrow(/nomor barang/);
    expect(() => parseSalesInvoiceDetail({ s: true, d: { detailItem: [{ id: 1, itemNo: "MIRAI", quantity: "   " }] } })).toThrow(/tidak bisa dibaca/);
    expect(parseSalesInvoiceDetail({ s: true, d: { detailItem: [{ id: 1, itemNo: "MIRAI", quantity: "0" }, { id: 2, itemNo: "NOL", quantity: 0 }] } })).toEqual([
      { detailId: "1", itemNo: "MIRAI", quantity: 0 },
      { detailId: "2", itemNo: "NOL", quantity: 0 },
    ]);
  });
});

describe("invoiceQuantityMismatch", () => {
  it("names the SKU and both quantities when the saved invoice does not match", () => {
    const lines = [miraiLine("MIRAI", 10)];
    expect(invoiceQuantityMismatch(lines, [{ detailId: "501", itemNo: "MIRAI", quantity: 10 }])).toBeNull();
    expect(invoiceQuantityMismatch(lines, [{ detailId: "501", itemNo: "MIRAI", quantity: 20 }]))
      .toBe("Qty faktur Accurate tidak sama dengan pesanan web setelah update (SKU MIRAI: Accurate 20, pesanan 10).");
    expect(invoiceQuantityMismatch(lines, [
      { detailId: "501", itemNo: "MIRAI", quantity: 10 },
      { detailId: "502", itemNo: "MIRAI", quantity: 10 },
    ])).toMatch(/Accurate 20, pesanan 10/);
    const fractional = [
      { sku: "MIRAI", qty: 1.23456 },
      { sku: "MIRAI", qty: 1.23456 },
      { sku: "MIRAI", qty: 1.23456 },
    ];
    expect(invoiceQuantityMismatch(fractional, [{ detailId: "501", itemNo: "MIRAI", quantity: 3.7038 }])).toBeNull();
  });

  it("sends Mirai as Box and Bagus as the Group SKU, then verifies the mapped quantities", () => {
    const miraiOrder = mirai(2);
    miraiOrder.lines = [miraiLine("MRI001002L", 2)];
    const created = buildInvoice(miraiOrder, defaultSettings(), null, undefined, { customerNo: "UMUM", customerName: "Pelanggan Umum" }, null, SEEDED_SKU_SYNC_MAPS);
    expect(created.fields["detailItem[0].itemNo"]).toBe("MRI001002L");
    expect(created.fields["detailItem[0].itemUnitName"]).toBe("Box");
    expect(created.fields["detailItem[0].quantity"]).toBe("2");
    expect(created.fields["detailItem[0].unitPrice"]).toBe("1000");

    const updated = buildInvoice(miraiOrder, defaultSettings(), "99", undefined, { customerNo: "UMUM", customerName: "Pelanggan Umum" }, [
      { detailId: "501", itemNo: "MRI001002L", quantity: 2, itemUnitName: "Box" },
    ], SEEDED_SKU_SYNC_MAPS);
    expect(updated.fields["detailItem[0].id"]).toBe("501");
    expect(invoiceQuantityMismatch(miraiOrder.lines, [{ detailId: "501", itemNo: "MRI001002L", quantity: 2 }], SEEDED_SKU_SYNC_MAPS)).toBeNull();

    const bagus = mirai(3);
    bagus.lines = [miraiLine("BGSSRA700BR", 3)];
    const group = buildInvoice(bagus, defaultSettings(), null, undefined, { customerNo: "UMUM", customerName: "Pelanggan Umum" }, null, SEEDED_SKU_SYNC_MAPS);
    expect(group.fields["detailItem[0].itemNo"]).toBe("BGSSRA700BR");
    expect(group.fields["detailItem[0].itemUnitName"]).toBeUndefined();
    expect(group.fields["detailItem[0].quantity"]).toBe("3");
    expect(invoiceQuantityMismatch(bagus.lines, [{ detailId: "9", itemNo: "BGSSRA700BR", quantity: 3 }], SEEDED_SKU_SYNC_MAPS)).toBeNull();
  });

  it("blocks a unit conversion whose rounded qty and price would change the line amount", () => {
    const current = mirai(1);
    current.lines = [{ ...miraiLine("PECAH", 1), unitPrice: 120000, subTotal: 120000 }];
    const draft = buildInvoice(current, defaultSettings(), null, undefined, { customerNo: "UMUM", customerName: "Pelanggan Umum" }, null, [{
      sku: "PECAH", accurateSku: "PECAH", accurateItemType: "single", accurateUnitName: "Box", accurateQty: 0.08333333333333333,
      costSourceSku: null, hppUnitMultiplier: 1, notes: "", deletedAt: null, createdAt: null, updatedAt: null, updatedBy: null,
    }]);
    expect(draft.blockedReason).toMatch(/mengubah nilai baris/);
  });
});

function miraiLine(sku: string, qty: number): OrderLine {
  return {
    id: "l",
    sku,
    productName: sku,
    qty,
    unitPrice: 1000,
    subTotal: qty * 1000,
    unitDiskon: 0,
    revenuePerUnit: 1000,
    missingWeight: false,
    bundleKey: null,
    unitCogs: null,
    flags: [],
  };
}

function mirai(qty: number): OrderVersion {
  return version({
    customerName: "",
    lokasiGudang: null,
    qty,
    revenue: qty * 1000,
    totalNilaiPesanan: qty * 1000,
    totalDiskon: 0,
    lines: [miraiLine("MIRAI", qty)],
  });
}
