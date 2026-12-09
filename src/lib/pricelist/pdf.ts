import { PDFDocument, StandardFonts, rgb, type PDFFont } from "pdf-lib";

/**
 * Printable Price List. Prices only: no HPP, no margin, no fee. The caller decides which
 * channel columns go in, so a reseller-facing file can carry just SRP and the Tier 1 price.
 * Built with pdf-lib (pure JS, no browser), so it runs on Vercel serverless.
 */

export type PdfColumn = { id: string; label: string };

export type PdfRow = {
  sku: string;
  name: string;
  brand: string;
  prices: Record<string, number>;
};

export type PdfInput = {
  title: string;
  note?: string;
  /** Short line under the title, e.g. the active filters. */
  subtitle?: string;
  generatedAt: string;
  columns: PdfColumn[];
  rows: PdfRow[];
};

/** Helvetica only has Latin-1. Anything else becomes "?", and a few common marks get a close match. */
export function pdfSafe(value: unknown): string {
  return String(value ?? "")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/\u2026/g, "...")
    .replace(/[^\x20-\x7e\u00a0-\u00ff]/g, "?");
}

export function pdfRupiah(value: number | undefined): string {
  if (value == null || !Number.isFinite(value) || value <= 0) return "-";
  return "Rp " + Math.round(value).toLocaleString("id-ID");
}

/** Cut text to fit a width and end it with "..." when it was cut. */
export function fitText(text: string, font: Pick<PDFFont, "widthOfTextAtSize">, size: number, width: number): string {
  const clean = pdfSafe(text);
  if (font.widthOfTextAtSize(clean, size) <= width) return clean;
  const dots = "...";
  let end = clean.length;
  while (end > 0 && font.widthOfTextAtSize(clean.slice(0, end) + dots, size) > width) end -= 1;
  return end > 0 ? clean.slice(0, end).trimEnd() + dots : "";
}

const COLOR_TEXT = rgb(0.1, 0.12, 0.18);
const COLOR_MUTED = rgb(0.4, 0.44, 0.52);
const COLOR_HEAD = rgb(0.9, 0.92, 0.97);
const COLOR_BAND = rgb(0.96, 0.97, 0.99);

export async function buildPriceListPdf(input: PdfInput): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.setTitle(pdfSafe(input.title));
  doc.setCreator("AsiaCommerce");
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);

  const landscape = input.columns.length > 3;
  const size: [number, number] = landscape ? [842, 595] : [595, 842];
  const [width, height] = size;
  const margin = 36;
  const rowHeight = 17;
  const fontSize = 8.5;
  const priceWidth = Math.min(96, Math.max(70, (width - margin * 2 - 230) / Math.max(1, input.columns.length)));
  const skuWidth = 78;
  const nameWidth = width - margin * 2 - skuWidth - priceWidth * input.columns.length;

  // Items: a brand band whenever the brand changes, then product rows.
  type Item = { kind: "brand"; label: string } | { kind: "row"; row: PdfRow };
  const items: Item[] = [];
  let lastBrand: string | null = null;
  for (const row of input.rows) {
    const brand = row.brand.trim() || "Tanpa brand";
    if (brand !== lastBrand) {
      items.push({ kind: "brand", label: brand });
      lastBrand = brand;
    }
    items.push({ kind: "row", row });
  }

  let page = doc.addPage(size);
  let y = height - margin;

  function head(first: boolean) {
    if (first) {
      page.drawText(fitText(input.title, bold, 16, width - margin * 2), { x: margin, y: y - 14, size: 16, font: bold, color: COLOR_TEXT });
      y -= 30;
      const sub = [input.subtitle, "Per " + input.generatedAt].filter(Boolean).join("  |  ");
      page.drawText(fitText(sub, font, 9, width - margin * 2), { x: margin, y: y - 8, size: 9, font, color: COLOR_MUTED });
      y -= 16;
      if (input.note?.trim()) {
        for (const line of wrapText(input.note.trim(), font, 9, width - margin * 2).slice(0, 4)) {
          page.drawText(line, { x: margin, y: y - 8, size: 9, font, color: COLOR_MUTED });
          y -= 12;
        }
      }
      y -= 8;
    }
    page.drawRectangle({ x: margin, y: y - rowHeight + 4, width: width - margin * 2, height: rowHeight, color: COLOR_HEAD });
    let x = margin + 4;
    page.drawText("SKU", { x, y: y - 8, size: fontSize, font: bold, color: COLOR_TEXT });
    x = margin + skuWidth + 4;
    page.drawText("Produk", { x, y: y - 8, size: fontSize, font: bold, color: COLOR_TEXT });
    input.columns.forEach((column, index) => {
      const label = fitText(column.label, bold, fontSize, priceWidth - 8);
      const textWidth = bold.widthOfTextAtSize(label, fontSize);
      const right = margin + skuWidth + nameWidth + priceWidth * (index + 1) - 4;
      page.drawText(label, { x: right - textWidth, y: y - 8, size: fontSize, font: bold, color: COLOR_TEXT });
    });
    y -= rowHeight;
  }

  head(true);
  let stripe = false;
  for (const item of items) {
    if (y - rowHeight < margin + 18) {
      page = doc.addPage(size);
      y = height - margin;
      head(false);
      stripe = false;
    }
    if (item.kind === "brand") {
      page.drawText(fitText(item.label, bold, 9.5, width - margin * 2), { x: margin + 4, y: y - 9, size: 9.5, font: bold, color: COLOR_TEXT });
      y -= rowHeight + 2;
      stripe = false;
      continue;
    }
    if (stripe) page.drawRectangle({ x: margin, y: y - rowHeight + 4, width: width - margin * 2, height: rowHeight, color: COLOR_BAND });
    stripe = !stripe;
    page.drawText(fitText(item.row.sku, font, fontSize, skuWidth - 8), { x: margin + 4, y: y - 8, size: fontSize, font, color: COLOR_TEXT });
    page.drawText(fitText(item.row.name, font, fontSize, nameWidth - 8), { x: margin + skuWidth + 4, y: y - 8, size: fontSize, font, color: COLOR_TEXT });
    input.columns.forEach((column, index) => {
      const label = pdfRupiah(item.row.prices[column.id]);
      const textWidth = font.widthOfTextAtSize(label, fontSize);
      const right = margin + skuWidth + nameWidth + priceWidth * (index + 1) - 4;
      page.drawText(label, { x: right - textWidth, y: y - 8, size: fontSize, font, color: COLOR_TEXT });
    });
    y -= rowHeight;
  }

  if (!items.length) {
    page.drawText("Tidak ada produk yang cocok dengan filter, atau SRP belum diisi.", { x: margin, y: y - 10, size: 10, font, color: COLOR_MUTED });
  }

  const all = doc.getPages();
  all.forEach((target, index) => {
    const label = "Halaman " + (index + 1) + " / " + all.length;
    target.drawText(label, { x: width - margin - font.widthOfTextAtSize(label, 8), y: margin - 14, size: 8, font, color: COLOR_MUTED });
  });
  return Buffer.from(await doc.save());
}

export function wrapText(text: string, font: Pick<PDFFont, "widthOfTextAtSize">, size: number, width: number): string[] {
  const lines: string[] = [];
  for (const paragraph of pdfSafe(text).split(/\r?\n/)) {
    let line = "";
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      const next = line ? line + " " + word : word;
      if (font.widthOfTextAtSize(next, size) <= width || !line) line = next;
      else {
        lines.push(line);
        line = word;
      }
    }
    lines.push(line);
  }
  return lines;
}
