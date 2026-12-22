import { buyerName } from "@/lib/accurate/customer";
import type { AppSettings, OrderVersion } from "@/lib/db/types";
import { AppError } from "@/lib/errors";
import { accurateDate, formatDecimal } from "@/lib/format";
import { mapInvoiceLine, mappedInvoiceLines, type SkuSyncMap } from "@/lib/products/sku-sync-map";

export const SALES_INVOICE_PATH = "/accurate/api/sales-invoice/save.do";
export const SALES_INVOICE_DELETE_PATH = "/accurate/api/sales-invoice/delete.do";
export const SALES_INVOICE_DETAIL_PATH = "/accurate/api/sales-invoice/detail.do";
export const SALES_INVOICE_LIST_PATH = "/accurate/api/sales-invoice/list.do";

/**
 * sales-invoice/save.do `number` is a string and the public OpenAPI schema does not
 * set maxLength (the sample "Halo Semua 123" is a generic placeholder). 50 is the
 * transaction-number length Accurate Online's form has historically enforced.
 * Longer order numbers are refused here so Accurate does not truncate or reject them.
 */
export const ACCURATE_INVOICE_NUMBER_MAX = 50;

export type InvoiceDraft = {
  noPesanan: string;
  endpoint: string;
  method: "POST";
  headers: Record<string, string>;
  fields: Record<string, string>;
  body: string;
  warnings: string[];
  blockedReason: string | null;
  customerName: string | null;
  gross: number;
  discount: number;
  net: number;
  action: "create" | "update" | "delete";
};

function same(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

export type ResolvedCustomer = { customerNo: string; customerName: string };

/**
 * Buyer name always wins. Channel/store customerMappings are not used.
 * A resolved Accurate customerNo is required when the order has a buyer name.
 * The default customer is only used when the buyer name is empty.
 */
function resolveCustomer(version: OrderVersion, settings: AppSettings, resolved?: ResolvedCustomer | null): { customerNo: string; customerName: string } | null {
  const name = buyerName(version.customerName);
  if (name) {
    if (resolved?.customerNo) return { customerNo: resolved.customerNo, customerName: resolved.customerName || name };
    return null;
  }
  if (settings.defaultCustomerNo) {
    return { customerNo: settings.defaultCustomerNo, customerName: settings.defaultCustomerName || settings.defaultCustomerNo };
  }
  return null;
}

export function encodeBody(fields: Record<string, string>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(fields)) params.append(key, value);
  return params.toString();
}

/** Manual invoice number. Null when it can be sent as sales-invoice/save.do `number`. */
export function invoiceNumberError(noPesanan: string): string | null {
  const number = noPesanan ?? "";
  if (!number.trim()) return "Nomor pesanan kosong, tidak bisa dipakai sebagai nomor faktur Accurate.";
  if (number.length > ACCURATE_INVOICE_NUMBER_MAX) {
    const shown = number.length > 80 ? `${number.slice(0, 80)}…` : number;
    return `Nomor pesanan "${shown}" terlalu panjang untuk nomor faktur Accurate (${number.length} karakter, maksimal ${ACCURATE_INVOICE_NUMBER_MAX}).`;
  }
  return null;
}

/** list.do exact match on the transaction number. */
export function invoiceListQuery(number: string): string {
  const params = new URLSearchParams();
  params.set("fields", "id,number");
  params.set("sp.page", "1");
  params.set("sp.pageSize", "20");
  params.set("filter.number.op", "EQUAL");
  params.set("filter.number.val", number);
  return params.toString();
}

export type ExistingInvoice = { id: string; number: string };

/** One sales-invoice/detail.do line. `detailId` is detailItem[].id, sent back on update. */
export type ExistingInvoiceLine = {
  detailId: string;
  itemNo: string;
  quantity: number;
  /** Optional, read when detail.do returns them. Used to price a Sales Return. */
  unitPrice?: number;
  itemCashDiscount?: number;
  warehouseName?: string;
  itemUnitName?: string;
};

/** Invoice header and lines from sales-invoice/detail.do, for a Sales Return. */
export type InvoiceForReturn = {
  id: string;
  number: string;
  customerNo: string;
  lines: ExistingInvoiceLine[];
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function text(value: unknown): string {
  return typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
}

function invoiceRows(bucket: unknown): Record<string, unknown>[] {
  if (Array.isArray(bucket)) {
    return bucket.flatMap((item) => {
      const record = asRecord(item);
      return record ? [record] : [];
    });
  }
  const record = asRecord(bucket);
  if (!record) return [];
  const nested = invoiceRows(record.d ?? record.list ?? record.data);
  const self = record.id != null || record.number != null || record.no != null ? [record] : [];
  return [...self, ...nested];
}

/** Read one invoice whose number matches exactly. Not-found is null; other Accurate errors throw. */
export function readExistingInvoice(body: unknown, number: string): ExistingInvoice | null {
  const json = asRecord(body) ?? {};
  if (json.s === false) {
    const detail = Array.isArray(json.d) ? json.d.map(String).join(" ") : text(json.d);
    if (!detail || /not found|tidak ditemukan|no data|tidak ada/i.test(detail)) return null;
    throw new AppError(detail);
  }
  for (const row of [...invoiceRows(json.d), ...invoiceRows(json.r)]) {
    const id = text(row.id);
    const found = text(row.number || row.no);
    if (id && found === number) return { id, number };
  }
  return null;
}

function detailItemNo(row: Record<string, unknown>): string {
  const direct = text(row.itemNo);
  if (direct) return direct;
  const item = asRecord(row.item);
  if (item) {
    const nested = text(item.no || item.itemNo || item.number);
    if (nested) return nested;
  }
  return text(row.no);
}

function detailQuantity(row: Record<string, unknown>): number | null {
  const raw = row.quantity != null && row.quantity !== "" ? row.quantity : row.qty;
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  if (typeof raw === "string") {
    const trimmed = raw.trim().replace(",", ".");
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/** detailItem array on an invoice object, or on the first invoice inside a list. */
function detailItemList(value: unknown): unknown[] | undefined {
  const record = asRecord(value);
  if (record && Object.prototype.hasOwnProperty.call(record, "detailItem")) {
    if (!Array.isArray(record.detailItem)) {
      throw new AppError("Detail faktur Accurate tidak berisi daftar baris.");
    }
    return record.detailItem;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const nested = detailItemList(item);
      if (nested) return nested;
    }
  }
  return undefined;
}

function parseDetailLine(value: unknown, index: number): ExistingInvoiceLine {
  const row = asRecord(value);
  if (!row) throw new AppError(`Baris faktur Accurate ke-${index + 1} tidak bisa dibaca. Update dibatalkan.`);
  const detailId = text(row.id != null && row.id !== "" ? row.id : row.detailId);
  const itemNo = detailItemNo(row);
  if (!detailId || !itemNo) {
    throw new AppError("Ada baris faktur Accurate tanpa id atau nomor barang. Update dibatalkan.");
  }
  const quantity = detailQuantity(row);
  if (quantity == null) {
    throw new AppError(`Qty SKU ${itemNo} pada faktur Accurate tidak bisa dibaca. Update dibatalkan.`);
  }
  const line: ExistingInvoiceLine = { detailId, itemNo, quantity };
  const unitPrice = optionalNumber(row.unitPrice);
  if (unitPrice != null) line.unitPrice = unitPrice;
  const discount = optionalNumber(row.itemCashDiscount);
  if (discount != null) line.itemCashDiscount = discount;
  const warehouse = asRecord(row.warehouse);
  const warehouseName = text(row.warehouseName) || (warehouse ? text(warehouse.name) : "");
  if (warehouseName) line.warehouseName = warehouseName;
  const unit = asRecord(row.itemUnit);
  const itemUnitName = text(row.itemUnitName) || (unit ? text(unit.name || unit.unitName) : "");
  if (itemUnitName) line.itemUnitName = itemUnitName;
  return line;
}

function optionalNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value.trim());
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/** Invoice object inside a detail.do envelope (d, r, or the body itself). */
function invoiceObject(json: Record<string, unknown>): Record<string, unknown> {
  for (const candidate of [json.d, json.r]) {
    const record = asRecord(candidate);
    if (record && (record.id != null || record.number != null || record.detailItem != null)) return record;
  }
  return json;
}

/**
 * Header (id, number, customerNo) and lines from sales-invoice/detail.do, for a Sales Return.
 * Throws when Accurate did not return s:true or the customer number is missing.
 */
export function parseInvoiceForReturn(body: unknown): InvoiceForReturn {
  const lines = parseSalesInvoiceDetail(body);
  const json = asRecord(body) ?? {};
  const invoice = invoiceObject(json);
  const customer = asRecord(invoice.customer);
  const customerNo = text(invoice.customerNo) || (customer ? text(customer.customerNo || customer.no) : "");
  if (!customerNo) throw new AppError("Nomor pelanggan pada faktur Accurate tidak terbaca. Retur dibatalkan.");
  return { id: text(invoice.id), number: text(invoice.number || invoice.no), customerNo, lines };
}

/**
 * detail.do?id= result. Null when Accurate says the invoice is not found (s:false with a
 * not-found message, or no record). Other refusals throw.
 */
export function readInvoiceById(body: unknown, id: string): ExistingInvoice | null {
  const json = asRecord(body) ?? {};
  if (json.s === false) {
    const detail = Array.isArray(json.d) ? json.d.map(String).join(" ") : text(json.d);
    if (!detail || /not found|tidak ditemukan|no data|tidak ada|sudah dihapus|deleted/i.test(detail)) return null;
    throw new AppError(detail);
  }
  const invoice = invoiceObject(json);
  const foundId = text(invoice.id);
  if (!foundId || foundId !== String(id).trim()) return null;
  return { id: foundId, number: text(invoice.number || invoice.no) };
}

/**
 * Lines from sales-invoice/detail.do.
 * Accepts detailItem[].id (or detailId), item.no or itemNo, and quantity (or qty).
 * Throws when Accurate did not return s:true or a detailItem array.
 */
export function parseSalesInvoiceDetail(body: unknown): ExistingInvoiceLine[] {
  const json = asRecord(body) ?? {};
  if (json.s !== true) {
    const detail = Array.isArray(json.d) ? json.d.map((item) => text(item)).filter(Boolean).join(" ") : text(json.d);
    throw new AppError(detail || "Accurate menolak detail faktur.");
  }
  const rows = detailItemList(json.d) ?? detailItemList(json.r) ?? detailItemList(json);
  if (!rows) throw new AppError("Detail faktur Accurate tidak berisi daftar baris.");
  return rows.map((row, index) => parseDetailLine(row, index));
}

/**
 * Match web lines to existing Accurate lines by itemNo, in order.
 * Duplicate SKUs pair with the next unused Accurate line of that SKU.
 * Web lines that find no line are new. Accurate lines that find no web line are deleted.
 */
function matchExistingLines(lines: { sku: string }[], existing: ExistingInvoiceLine[]): { ids: (string | null)[]; deleted: ExistingInvoiceLine[] } {
  const used = new Set<number>();
  const ids = lines.map((line) => {
    const sku = line.sku.trim();
    if (!sku) return null;
    const found = existing.findIndex((row, index) => !used.has(index) && row.itemNo.trim() === sku);
    if (found < 0) return null;
    used.add(found);
    return existing[found].detailId;
  });
  return { ids, deleted: existing.filter((_, index) => !used.has(index)) };
}

const QTY_EPS = 0.0001;

function sumQtyByItem(lines: { itemNo: string; quantity: number }[]): Map<string, number> {
  const totals = new Map<string, number>();
  for (const line of lines) {
    const itemNo = line.itemNo.trim();
    if (!itemNo || !Number.isFinite(line.quantity)) continue;
    totals.set(itemNo, (totals.get(itemNo) ?? 0) + line.quantity);
  }
  return totals;
}

/** Null when summed quantity per itemNo matches. Otherwise an Indonesian message naming the SKU and both quantities. */
export function invoiceQuantityMismatch(lines: { sku: string; qty: number }[], accurate: ExistingInvoiceLine[], skuMaps?: ReadonlyMap<string, SkuSyncMap> | readonly SkuSyncMap[] | null): string | null {
  const mapped = mappedInvoiceLines(lines, skuMaps);
  const wanted = sumQtyByItem(mapped.map((line) => ({ itemNo: line.sku, quantity: Number(formatDecimal(line.qty, 4)) })));
  const got = sumQtyByItem(accurate);
  const skus = [...new Set([...wanted.keys(), ...got.keys()])].sort((a, b) => a.localeCompare(b, "id"));
  const parts = skus.flatMap((sku) => {
    const webQty = wanted.get(sku) ?? 0;
    const accurateQty = got.get(sku) ?? 0;
    if (Math.abs(webQty - accurateQty) <= QTY_EPS) return [];
    return [`SKU ${sku}: Accurate ${formatDecimal(accurateQty, 4)}, pesanan ${formatDecimal(webQty, 4)}`];
  });
  if (!parts.length) return null;
  return `Qty faktur Accurate tidak sama dengan pesanan web setelah update (${parts.join("; ")}).`;
}

export function invoiceUrl(host: string): string {
  return `${host.replace(/\/$/, "")}${SALES_INVOICE_PATH}`;
}

export function deleteInvoiceUrl(host: string): string {
  return `${host.replace(/\/$/, "")}${SALES_INVOICE_DELETE_PATH}`;
}

/** Line totals already include PPN. Accurate's invoice total is this net. */
export function invoiceTotals(version: OrderVersion): { gross: number; discount: number; net: number } {
  const gross = version.lines.reduce((sum, line) => sum + (line.subTotal ?? 0), 0);
  const discount = version.lines.reduce((sum, line) => sum + (line.unitDiskon ?? 0) * line.qty, 0);
  return { gross, discount, net: gross - discount };
}

/**
 * One Accurate sales invoice for one order.
 * `number` is the order number (no_pesanan), on create and on update.
 * typeAutoNumber is omitted so Accurate does not apply an auto-number scheme.
 * Prices are PPN-inclusive: taxable + inclusiveTax, and useTax1 on each line.
 * detailItem[n].unitPrice is the cleaned Unit Price (per piece).
 * itemCashDiscount = Unit Diskon × Qty.
 * On update, pass `existingLines` from sales-invoice/detail.do. Each web line is matched to an
 * existing line by itemNo (duplicate SKUs in sequence). A match sends detailItem[n].id so Accurate
 * updates that line. An Accurate line with no web line is sent as detailItem[m]._status=delete.
 * A web line with no Accurate line is sent without id (new). Omit `existingLines` and the update
 * fields stay as they were. The create path (no accurateId) ignores `existingLines`.
 */
export function buildInvoice(version: OrderVersion, settings: AppSettings, accurateId?: string | null, endpoint = `{host}${SALES_INVOICE_PATH}`, resolved?: ResolvedCustomer | null, existingLines?: ExistingInvoiceLine[] | null, skuMaps?: ReadonlyMap<string, SkuSyncMap> | readonly SkuSyncMap[] | null): InvoiceDraft {
  const warnings: string[] = [];
  const reasons: string[] = [];
  const name = buyerName(version.customerName);
  const customer = resolveCustomer(version, settings, resolved);
  if (!version.lines.length) reasons.push("Pesanan tidak punya baris.");
  if (version.lines.length && !customer) {
    reasons.push(name
      ? `Nama pembeli "${name}" belum dipasangkan ke nomor pelanggan Accurate.`
      : "Pesanan tidak punya nama pembeli dan pelanggan default kosong.");
  }
  const location = version.lokasiGudang
    ? settings.locationMappings.find((row) => same(row.lokasiGudang, version.lokasiGudang ?? ""))
    : undefined;
  if (version.lokasiGudang && settings.requireWarehouse && !location?.warehouseName && !settings.defaultWarehouse) {
    reasons.push(`Gudang belum dipetakan untuk lokasi "${version.lokasiGudang}".`);
  } else if (version.lokasiGudang && !location?.warehouseName && !settings.defaultWarehouse) {
    warnings.push(`Lokasi "${version.lokasiGudang}" belum punya nama gudang Accurate.`);
  }

  const fields: Record<string, string> = {};
  if (accurateId) fields.id = accurateId;
  const numberError = invoiceNumberError(version.noPesanan);
  if (numberError) reasons.push(numberError);
  else fields.number = version.noPesanan;
  if (customer?.customerNo) fields.customerNo = customer.customerNo;
  fields.transDate = accurateDate(version.tanggal ? `${version.tanggal}Z` : null, version.day);
  fields.description = `Jubelio ${version.noPesanan}`.slice(0, 500);
  // Marketplace prices already include 11% PPN. Do not send typeAutoNumber with a manual number.
  fields.taxable = "true";
  fields.inclusiveTax = "true";
  const branchName = location?.branchName || settings.defaultBranch;
  // Satu gudang Accurate (biasanya "Utama") lewat defaultWarehouse bila lokasi tidak punya mapping.
  const warehouseName = location?.warehouseName || settings.defaultWarehouse;
  if (branchName) fields.branchName = branchName;

  const replacing = Boolean(accurateId) && Array.isArray(existingLines);
  const mappedLines = version.lines.map((line) => mapInvoiceLine(line, skuMaps));
  const matched = replacing ? matchExistingLines(mappedLines.map((line) => ({ sku: line.itemNo })), existingLines ?? []) : null;

  version.lines.forEach((line, index) => {
    const mapped = mappedLines[index];
    if (line.missingWeight || line.unitPrice == null || line.unitDiskon == null) {
      reasons.push(`Bobot bundle tidak ada untuk ${line.bundleKey || line.sku}.`);
    }
    if (!line.sku) reasons.push("Ada baris tanpa SKU.");
    if (!(line.qty > 0)) reasons.push(`Qty SKU ${line.sku || "—"} tidak valid.`);
    if ((line.unitPrice != null && line.unitPrice < 0) || (mapped.unitPrice != null && mapped.unitPrice < 0)) {
      reasons.push(`Harga SKU ${line.sku || mapped.itemNo || "—"} tidak boleh negatif.`);
    }
    const quantityText = formatDecimal(mapped.quantity, 4);
    const unitPriceText = formatDecimal(mapped.unitPrice ?? 0);
    if (line.unitPrice != null && mapped.unitPrice != null) {
      const sentAmount = Number(quantityText) * Number(unitPriceText);
      const webAmount = line.unitPrice * line.qty;
      if (Math.abs(sentAmount - webAmount) > 1) {
        reasons.push(`Konversi unit SKU ${line.sku} mengubah nilai baris setelah pembulatan qty.`);
      }
    }
    const detailId = matched?.ids[index];
    if (detailId) fields[`detailItem[${index}].id`] = detailId;
    fields[`detailItem[${index}].itemNo`] = mapped.itemNo;
    fields[`detailItem[${index}].quantity`] = quantityText;
    fields[`detailItem[${index}].unitPrice`] = unitPriceText;
    fields[`detailItem[${index}].itemCashDiscount`] = formatDecimal((line.unitDiskon ?? 0) * line.qty);
    fields[`detailItem[${index}].useTax1`] = "true";
    fields[`detailItem[${index}].useTax2`] = "false";
    fields[`detailItem[${index}].useTax3`] = "false";
    if (mapped.itemUnitName) fields[`detailItem[${index}].itemUnitName`] = mapped.itemUnitName;
    if (warehouseName) fields[`detailItem[${index}].warehouseName`] = warehouseName;
  });

  matched?.deleted.forEach((line, offset) => {
    const index = version.lines.length + offset;
    fields[`detailItem[${index}].id`] = line.detailId;
    fields[`detailItem[${index}]._status`] = "delete";
  });

  const { gross, discount } = invoiceTotals(version);
  const unique = [...new Set(reasons)];
  return {
    noPesanan: version.noPesanan,
    endpoint,
    method: "POST",
    headers: {
      Authorization: "Bearer <access_token>",
      "X-Session-ID": "<session dari open-db>",
      "Content-Type": "application/x-www-form-urlencoded",
    },
    fields,
    body: encodeBody(fields),
    warnings: [...new Set(warnings)],
    blockedReason: unique.length ? unique.join(" ") : null,
    customerName: customer?.customerName ?? null,
    gross,
    discount,
    net: gross - discount,
    action: accurateId ? "update" : "create",
  };
}

export function buildDeleteInvoice(noPesanan: string, accurateId: string): InvoiceDraft {
  const fields = { id: accurateId };
  return {
    noPesanan,
    endpoint: `{host}${SALES_INVOICE_DELETE_PATH}`,
    method: "POST",
    headers: {
      Authorization: "Bearer <access_token>",
      "X-Session-ID": "<session dari open-db>",
      "Content-Type": "application/x-www-form-urlencoded",
    },
    fields,
    body: encodeBody(fields),
    warnings: ["SOP penghapusan invoice di Accurate belum final. Permintaan ini memanggil sales-invoice/delete.do."],
    blockedReason: accurateId ? null : "Tidak ada id faktur Accurate untuk dihapus.",
    customerName: null,
    gross: 0,
    discount: 0,
    net: 0,
    action: "delete",
  };
}
