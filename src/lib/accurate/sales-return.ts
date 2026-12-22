import { invoiceListQuery, ACCURATE_INVOICE_NUMBER_MAX, encodeBody, type InvoiceForReturn } from "@/lib/accurate/invoice";
import type { AppSettings, OrderVersion } from "@/lib/db/types";
import type { ReturnCase } from "@/lib/domain/phase3";
import { accurateDate, formatDecimal } from "@/lib/format";
import { resolveSkuMap, type SkuSyncMap } from "@/lib/products/sku-sync-map";

export const SALES_RETURN_PATH = "/accurate/api/sales-return/save.do";
export const SALES_RETURN_LIST_PATH = "/accurate/api/sales-return/list.do";
/** Prefix of the Retur Penjualan number. The rest is the order number, so one order has one return. */
export const SALES_RETURN_PREFIX = "RJ-";
/**
 * Field that ties a return line to the invoice line (detailItem[].id from sales-invoice/detail.do).
 * The public OpenAPI file does not list detailItem properties for sales-return/save.do.
 * Verify this name in the Accurate sandbox before enabling ACCURATE_SALES_PUSH for returns.
 */
export const SALES_RETURN_INVOICE_LINE_FIELD = "salesInvoiceDetailId";
/** SOP: warehouse Utama, branch empty. */
export const SALES_RETURN_DEFAULT_WAREHOUSE = "Utama";

export function salesReturnNumber(noPesanan: string): string {
  return `${SALES_RETURN_PREFIX}${noPesanan}`;
}

export function salesReturnNumberError(noPesanan: string): string | null {
  const number = salesReturnNumber(noPesanan ?? "");
  if (!noPesanan?.trim()) return "Nomor pesanan kosong, tidak bisa dipakai sebagai nomor Retur Penjualan.";
  if (number.length > ACCURATE_INVOICE_NUMBER_MAX) {
    return `Nomor Retur Penjualan "${number}" terlalu panjang (${number.length} karakter, maksimal ${ACCURATE_INVOICE_NUMBER_MAX}).`;
  }
  return null;
}

export function salesReturnListQuery(number: string): string {
  return invoiceListQuery(number);
}

export function salesReturnUrl(host: string, path = SALES_RETURN_PATH): string {
  return `${host.replace(/\/$/, "")}${path}`;
}

export type SalesReturnDraft = {
  noPesanan: string;
  number: string;
  fields: Record<string, string>;
  body: string;
  blockedReason: string | null;
};

/**
 * One Retur Penjualan (sales-return/save.do) for an order whose books are closed.
 * SOP: Case 1, 2 and 3 all return the original order in full (Case 2/3 lost goods come back as the
 * "<no>-R" order the Jubelio admin creates). Every line of the Accurate invoice is returned with its
 * invoice quantity. returnType INVOICE + invoiceNumber reference the invoice. Prices are PPN-inclusive.
 * Warehouse is settings.defaultWarehouse or Utama. Branch is left empty.
 * transDay is today's WIB date (the return is recorded in the open period, not the closed one).
 */
export function buildSalesReturn(input: {
  order: OrderVersion;
  invoice: InvoiceForReturn;
  returnCase: ReturnCase;
  settings: Pick<AppSettings, "defaultWarehouse">;
  transDay: string;
  skuMaps?: ReadonlyMap<string, SkuSyncMap> | readonly SkuSyncMap[] | null;
}): SalesReturnDraft {
  const { order, invoice, returnCase } = input;
  const reasons: string[] = [];
  const number = salesReturnNumber(order.noPesanan);
  const numberProblem = salesReturnNumberError(order.noPesanan);
  if (numberProblem) reasons.push(numberProblem);
  if (!invoice.lines.length) reasons.push("Faktur Accurate tidak punya baris untuk diretur.");
  if (!invoice.customerNo) reasons.push("Nomor pelanggan faktur Accurate kosong.");
  const warehouseName = input.settings.defaultWarehouse?.trim() || SALES_RETURN_DEFAULT_WAREHOUSE;
  const date = accurateDate(null, input.transDay);
  const fields: Record<string, string> = {
    number,
    returnType: "INVOICE",
    invoiceNumber: invoice.number || order.noPesanan,
    customerNo: invoice.customerNo,
    transDate: date,
    taxDate: date,
    description: `Retur Jubelio ${order.noPesanan} (Case ${returnCase})`.slice(0, 500),
    taxable: "true",
    inclusiveTax: "true",
  };
  invoice.lines.forEach((line, index) => {
    if (!(line.quantity > 0)) reasons.push(`Qty SKU ${line.itemNo} pada faktur Accurate tidak valid.`);
    const web = order.lines.find((item) => resolveSkuMap(item.sku, input.skuMaps).accurateSku === line.itemNo.trim());
    const mapped = web ? resolveSkuMap(web.sku, input.skuMaps) : null;
    const unitPrice = line.unitPrice ?? (web?.unitPrice != null && mapped ? web.unitPrice / mapped.accurateQty : web?.unitPrice) ?? null;
    fields[`detailItem[${index}].itemNo`] = line.itemNo;
    fields[`detailItem[${index}].quantity`] = formatDecimal(line.quantity, 4);
    if (unitPrice != null) fields[`detailItem[${index}].unitPrice`] = formatDecimal(unitPrice);
    if (line.itemCashDiscount != null) fields[`detailItem[${index}].itemCashDiscount`] = formatDecimal(line.itemCashDiscount);
    fields[`detailItem[${index}].${SALES_RETURN_INVOICE_LINE_FIELD}`] = line.detailId;
    fields[`detailItem[${index}].useTax1`] = "true";
    const unitName = line.itemUnitName || mapped?.accurateUnitName;
    if (unitName) fields[`detailItem[${index}].itemUnitName`] = unitName;
    fields[`detailItem[${index}].warehouseName`] = warehouseName;
  });
  const unique = [...new Set(reasons)];
  return { noPesanan: order.noPesanan, number, fields, body: encodeBody(fields), blockedReason: unique.length ? unique.join(" ") : null };
}
