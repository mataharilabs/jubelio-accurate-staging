import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import type { CategoryFeeRow } from "@/lib/calculator/category-fees";
import { fitText, pdfSafe, wrapText } from "@/lib/pricelist/pdf";
import { simulatePriceList, STATUS_LABEL, type PriceListEntry, type SalesChannel } from "@/lib/price-lists/model";

/**
 * PDF of Price List / Calculator entries (AJ-34): per entry the product data, then one row per
 * channel ticked Dijual with nilai jual, disc, MoQ and the profit estimate. Same pdf-lib helpers as the
 * old Price List PDF (pure JS, runs on Vercel). Unlike that file this one carries HPP and profit, because
 * the profit estimate is what it is for: internal use, not for resellers.
 */

export type PdfChannelRow = {
  channel: string;
  /** "5%" or "-". */
  disc: string;
  price: string;
  moq: string;
  qty: string;
  /** Profit cells, or a note ("Tidak berlaku (di bawah MoQ)") when the channel cannot be calculated. */
  profitPerUnit: string;
  margin: string;
  totalProfit: string;
  note: string;
  negative: boolean;
};

export type PdfEntryModel = {
  title: string;
  type: "Price List" | "Calculator";
  active: boolean;
  facts: { label: string; value: string }[];
  /** Short lines: marketing, voucher, Exclude PPN. */
  assumptions: string[];
  rows: PdfChannelRow[];
  note: string;
};

export function pdfMoney(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "-";
  const rounded = Math.round(value);
  return (rounded < 0 ? "-Rp " : "Rp ") + Math.abs(rounded).toLocaleString("id-ID");
}

function pct(value: number): string {
  return (Math.round(value * 100) / 100).toLocaleString("id-ID") + "%";
}

function amount(input: { mode: "percent" | "nominal"; value: number }): string | null {
  if (!(input.value > 0)) return null;
  return input.mode === "percent" ? pct(input.value) : pdfMoney(input.value);
}

export function formatPdfDate(now: Date): string {
  return new Intl.DateTimeFormat("id-ID", { timeZone: "Asia/Jakarta", day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(now) + " WIB";
}

/** Pure part: what the PDF says about one entry. */
export function pdfEntryModel(entry: PriceListEntry, channels: readonly SalesChannel[], categoryFees: readonly CategoryFeeRow[] | null): PdfEntryModel {
  const isPriceList = entry.type === "price_list";
  const facts: { label: string; value: string }[] = [];
  if (isPriceList) {
    facts.push({ label: "Komponen", value: entry.componentType === "bundle" ? "Bundle" : "Single" });
    facts.push({ label: "SKU", value: entry.sku || "-" });
  }
  facts.push({ label: "Kategori", value: entry.categoryName || "-" });
  facts.push({ label: "HPP", value: pdfMoney(entry.hpp) + (entry.hpp != null ? (entry.hppIncludesPpn ? " (include PPN)" : " (belum PPN, dikali 1,11)") : "") });
  facts.push({ label: "SRP", value: pdfMoney(entry.srp) });
  facts.push({ label: "Target margin", value: pct(entry.targetMarginPct) });
  facts.push({ label: "Qty dibeli", value: entry.qtyMode === "moq" ? "Sesuai MoQ channel" : String(entry.quantity) });
  facts.push({ label: "Exclude PPN", value: entry.excludePpn ? "Ya (DPP penjualan dan DPP HPP, dibagi 1,11)" : "Tidak" });
  if (isPriceList && entry.componentType === "bundle" && entry.components.length) {
    facts.push({ label: "Isi bundle", value: entry.components.map((part) => part.sku + " x " + part.qty).join(", ") });
  }

  const assumptions: string[] = [];
  const store = amount(entry.storeDiscount);
  const acos = amount(entry.acos);
  if (store) assumptions.push("Disc toko " + store + (entry.storeDiscount.mode === "nominal" ? " per pesanan" : ""));
  const channelAcos = entry.channels.filter((row) => row.sold !== false).map((row) => row.acos ?? entry.acos);
  const acosUniform = channelAcos.every((item) => item.mode === (channelAcos[0]?.mode ?? entry.acos.mode) && item.value === (channelAcos[0]?.value ?? entry.acos.value));
  if (acosUniform && acos) assumptions.push("ACOS/biaya iklan " + acos);
  else if (!acosUniform) assumptions.push("ACOS per channel");
  if (entry.affiliatePct > 0) assumptions.push("Affiliate " + pct(entry.affiliatePct));
  if (entry.packingPerOrder > 0) assumptions.push("Packing " + pdfMoney(entry.packingPerOrder));
  const voucher = entry.voucher;
  if (voucher.discountPct > 0) {
    const parts = ["Voucher " + pct(voucher.discountPct)];
    if (voucher.maxDiscount != null) parts.push("maks " + pdfMoney(voucher.maxDiscount));
    if (voucher.minSpend != null) parts.push("min belanja " + pdfMoney(voucher.minSpend));
    parts.push("platform " + pct(voucher.platformPct) + " / penjual " + pct(voucher.sellerPct));
    const voucherOn = entry.channels.filter((row) => row.sold !== false && (row.useVoucher ?? entry.ignoreVoucher !== true));
    const voucherOff = entry.channels.filter((row) => row.sold !== false && (row.useVoucher ?? entry.ignoreVoucher !== true) === false);
    const voucherNote = voucherOff.length && voucherOn.length ? " (sebagian channel)" : voucherOn.length ? "" : " (diabaikan)";
    assumptions.push(parts.join(", ") + voucherNote);
  }

  const rows: PdfChannelRow[] = simulatePriceList(entry, channels, entry.categoryId ? categoryFees : null).map((result) => {
    const sim = result.simulation;
    const base = {
      channel: result.channel.name,
      disc: result.row.discountPct > 0 ? pct(result.row.discountPct) : "-",
      price: result.price > 0 ? pdfMoney(result.price) : "-",
      moq: String(Math.max(1, Math.round(result.row.moq || 1))),
      qty: String(result.quantity),
    };
    if (!sim) return { ...base, profitPerUnit: "-", margin: "-", totalProfit: "-", note: STATUS_LABEL[result.status], negative: false };
    return {
      ...base,
      profitPerUnit: pdfMoney(sim.profitPerUnit),
      margin: sim.marginPct == null ? "-" : pct(sim.marginPct),
      totalProfit: pdfMoney(sim.totalProfit),
      note: result.belowTarget ? "Di bawah target " + pct(entry.targetMarginPct) : "",
      negative: sim.totalProfit < 0,
    };
  });
  return { title: entry.name, type: isPriceList ? "Price List" : "Calculator", active: entry.active, facts, assumptions, rows, note: entry.note.trim() };
}

const TEXT = rgb(0.1, 0.12, 0.18);
const MUTED = rgb(0.4, 0.44, 0.52);
const HEAD = rgb(0.9, 0.92, 0.97);
const BAND = rgb(0.96, 0.97, 0.99);
const BAD = rgb(0.75, 0.15, 0.15);

type Column = { label: string; width: number; align: "left" | "right"; key: keyof PdfChannelRow };

/** Landscape A4. Entries flow one after another; a table row is never split across pages. */
export async function buildPriceListPdf(models: readonly PdfEntryModel[], meta: { title: string; generatedAt: string }): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.setTitle(pdfSafe(meta.title));
  doc.setCreator("AsiaCommerce");
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const size: [number, number] = [842, 595];
  const [width, height] = size;
  const margin = 36;
  const inner = width - margin * 2;
  const rowHeight = 16;
  const fs = 8.5;
  const columns: Column[] = [
    { label: "Channel", width: 120, align: "left", key: "channel" },
    { label: "Disc SRP", width: 50, align: "right", key: "disc" },
    { label: "Nilai jual", width: 88, align: "right", key: "price" },
    { label: "MoQ", width: 36, align: "right", key: "moq" },
    { label: "Qty", width: 36, align: "right", key: "qty" },
    { label: "Laba / unit", width: 88, align: "right", key: "profitPerUnit" },
    { label: "Margin", width: 52, align: "right", key: "margin" },
    { label: "Laba total", width: 92, align: "right", key: "totalProfit" },
    { label: "Catatan", width: inner - (120 + 50 + 88 + 36 + 36 + 88 + 52 + 92), align: "left", key: "note" },
  ];

  let page: PDFPage = doc.addPage(size);
  let y = height - margin;
  function ensure(space: number) {
    if (y - space >= margin + 16) return false;
    page = doc.addPage(size);
    y = height - margin;
    return true;
  }
  function text(value: string, x: number, size_: number, f: PDFFont, color = TEXT) {
    page.drawText(value, { x, y: y - size_, size: size_, font: f, color });
  }
  function tableHead() {
    page.drawRectangle({ x: margin, y: y - rowHeight + 4, width: inner, height: rowHeight, color: HEAD });
    let x = margin;
    for (const column of columns) {
      const label = fitText(column.label, bold, fs, column.width - 8);
      const at = column.align === "right" ? x + column.width - 4 - bold.widthOfTextAtSize(label, fs) : x + 4;
      page.drawText(label, { x: at, y: y - 8, size: fs, font: bold, color: TEXT });
      x += column.width;
    }
    y -= rowHeight;
  }

  models.forEach((model, index) => {
    if (index > 0) y -= 14;
    // Keep the title, facts and the first table rows together.
    const factLines = Math.ceil(model.facts.length / 2);
    ensure(34 + factLines * 12 + 30 + rowHeight * Math.min(3, Math.max(1, model.rows.length)));
    text(fitText(model.title, bold, 14, inner - 110), margin, 14, bold);
    const tag = model.type + (model.active ? "" : " - Dihapus");
    text(tag, width - margin - font.widthOfTextAtSize(tag, 9), 9, font, MUTED);
    y -= 22;
    const colWidth = inner / 2;
    model.facts.forEach((fact, at) => {
      const x = margin + (at % 2) * colWidth;
      const label = fact.label + ": ";
      page.drawText(pdfSafe(label), { x, y: y - 9 - Math.floor(at / 2) * 12, size: 8.5, font: bold, color: MUTED });
      const lw = bold.widthOfTextAtSize(pdfSafe(label), 8.5);
      page.drawText(fitText(fact.value, font, 8.5, colWidth - lw - 12), { x: x + lw, y: y - 9 - Math.floor(at / 2) * 12, size: 8.5, font, color: TEXT });
    });
    y -= factLines * 12 + 4;
    for (const line of model.assumptions.length ? wrapText("Asumsi: " + model.assumptions.join(" | "), font, 8.5, inner).slice(0, 3) : []) {
      ensure(12);
      text(line, margin, 8.5, font, MUTED);
      y -= 12;
    }
    if (model.note) {
      for (const line of wrapText("Keterangan: " + model.note, font, 8.5, inner).slice(0, 3)) {
        ensure(12);
        text(line, margin, 8.5, font, MUTED);
        y -= 12;
      }
    }
    y -= 4;
    ensure(rowHeight * 2);
    tableHead();
    if (!model.rows.length) {
      ensure(rowHeight);
      text("Belum ada channel yang dicentang Dijual.", margin + 4, 8.5, font, MUTED);
      y -= rowHeight;
    }
    model.rows.forEach((row, at) => {
      if (ensure(rowHeight)) tableHead();
      if (at % 2 === 1) page.drawRectangle({ x: margin, y: y - rowHeight + 4, width: inner, height: rowHeight, color: BAND });
      let x = margin;
      for (const column of columns) {
        const value = fitText(row[column.key] as string, font, fs, column.width - 8);
        const at_ = column.align === "right" ? x + column.width - 4 - font.widthOfTextAtSize(value, fs) : x + 4;
        const loss = row.negative && (column.key === "profitPerUnit" || column.key === "totalProfit" || column.key === "margin");
        page.drawText(value, { x: at_, y: y - 8, size: fs, font, color: loss ? BAD : TEXT });
        x += column.width;
      }
      y -= rowHeight;
    });
  });

  if (!models.length) page.drawText("Tidak ada data.", { x: margin, y: y - 10, size: 10, font, color: MUTED });

  const pages = doc.getPages();
  pages.forEach((target, index) => {
    const footer = pdfSafe(meta.title + "  |  " + meta.generatedAt + "  |  Halaman " + (index + 1) + " / " + pages.length);
    target.drawText(footer, { x: margin, y: margin - 14, size: 8, font, color: MUTED });
  });
  return Buffer.from(await doc.save());
}

export async function priceListPdf(
  entries: readonly PriceListEntry[],
  channels: readonly SalesChannel[],
  feesByCategory: ReadonlyMap<string, readonly CategoryFeeRow[]>,
  now = new Date(),
): Promise<Buffer> {
  const models = entries.map((entry) => pdfEntryModel(entry, channels, entry.categoryId ? feesByCategory.get(entry.categoryId) ?? [] : null));
  const kind = entries[0]?.type === "calculator" ? "Calculator" : "Price List";
  return buildPriceListPdf(models, { title: kind, generatedAt: formatPdfDate(now) });
}
