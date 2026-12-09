import { AppError } from "@/lib/errors";
import { buildPriceListPdf, type PdfInput } from "@/lib/pricelist/pdf";
import {
  channelLabel,
  channelPrice,
  filterPriceListProducts,
  isPriceListChannel,
  PRICE_LIST_CHANNEL_IDS,
  type PriceListChannelId,
  type PriceListProduct,
  type PriceListSettings,
} from "@/lib/pricelist/pricing";

export type PrintRequest = {
  channels: PriceListChannelId[];
  brandId: string;
  categoryId: string;
  q: string;
  title: string;
  note: string;
};

export function parsePrintRequest(raw: unknown): PrintRequest {
  const body = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  const wanted = Array.isArray(body.channels) ? body.channels.filter(isPriceListChannel) : [];
  // Fixed channel order, no duplicates, whatever order the client sent.
  const channels = PRICE_LIST_CHANNEL_IDS.filter((id) => wanted.includes(id));
  if (!channels.length) throw new AppError("Pilih minimal satu kolom harga untuk dicetak.");
  const text = (value: unknown, max: number) => (typeof value === "string" ? value.trim().slice(0, max) : "");
  return {
    channels,
    brandId: text(body.brandId, 80),
    categoryId: text(body.categoryId, 80),
    q: text(body.q, 80),
    title: text(body.title, 120) || "Price List",
    note: text(body.note, 400),
  };
}

export function formatPrintDate(now: Date): string {
  return new Intl.DateTimeFormat("id-ID", { timeZone: "Asia/Jakarta", day: "numeric", month: "long", year: "numeric" }).format(now);
}

/**
 * Pure part of the PDF: filter by brand, category, and search, keep products that have an SRP,
 * and price the chosen channels. HPP and margin never enter this function.
 */
export function printPdfInput(
  products: readonly PriceListProduct[],
  settings: PriceListSettings,
  request: PrintRequest,
  names: { brands: readonly { id: string; name: string }[]; categories: readonly { id: string; name: string }[] },
  now: Date,
): { input: PdfInput; skippedWithoutSrp: number } {
  const matched = filterPriceListProducts(products, { brandId: request.brandId, categoryId: request.categoryId, q: request.q });
  const priced = matched.filter((product) => product.srp != null && product.srp > 0);
  priced.sort((a, b) => (a.brandName ?? "").localeCompare(b.brandName ?? "", "id") || a.name.localeCompare(b.name, "id") || a.sku.localeCompare(b.sku));
  const filters: string[] = [];
  if (request.brandId) filters.push("Brand: " + (request.brandId === "none" ? "tanpa brand" : names.brands.find((item) => item.id === request.brandId)?.name ?? "-"));
  if (request.categoryId) filters.push("Kategori: " + (request.categoryId === "none" ? "tanpa kategori" : names.categories.find((item) => item.id === request.categoryId)?.name ?? "-"));
  if (request.q) filters.push("Cari: " + request.q);
  return {
    skippedWithoutSrp: matched.length - priced.length,
    input: {
      title: request.title,
      note: request.note,
      subtitle: filters.join(", "),
      generatedAt: formatPrintDate(now),
      columns: request.channels.map((id) => ({ id, label: id === "marketplace" ? "Marketplace (SRP)" : channelLabel(id) })),
      rows: priced.map((product) => ({
        sku: product.sku,
        name: product.name,
        brand: product.brandName ?? "",
        prices: Object.fromEntries(request.channels.map((id) => [id, channelPrice(product.srp ?? 0, id, settings)])),
      })),
    },
  };
}

export async function renderPriceListPdf(
  products: readonly PriceListProduct[],
  settings: PriceListSettings,
  request: PrintRequest,
  names: { brands: readonly { id: string; name: string }[]; categories: readonly { id: string; name: string }[] },
  now = new Date(),
): Promise<{ pdf: Buffer; rows: number; skippedWithoutSrp: number }> {
  const { input, skippedWithoutSrp } = printPdfInput(products, settings, request, names, now);
  return { pdf: await buildPriceListPdf(input), rows: input.rows.length, skippedWithoutSrp };
}
