import { NextResponse } from "next/server";
import { AppError } from "@/lib/errors";
import { contentDisposition } from "@/lib/export/files";
import { fail } from "@/lib/http";
import { priceListAccess, typeFromSegment } from "@/lib/price-lists/access";
import { priceListPdf } from "@/lib/price-lists/pdf";
import { loadPriceLists, priceListContext } from "@/lib/price-lists/service";

const MAX_PDF_ENTRIES = 300;

/** PDF of the ticked rows, or of one entry from its Lihat page: product data, price per channel, profit estimate. */
export async function POST(request: Request, context: { params: Promise<{ type: string }> }) {
  try {
    const type = typeFromSegment((await context.params).type);
    await priceListAccess(type);
    const body = await request.json().catch(() => null) as { ids?: unknown } | null;
    const ids = Array.isArray(body?.ids) ? body.ids.filter((id): id is string => typeof id === "string"): [];
    if (!ids.length) throw new AppError("Tidak ada data untuk diunduh.");
    if (ids.length > MAX_PDF_ENTRIES) throw new AppError("PDF maksimal " + MAX_PDF_ENTRIES + " data sekali unduh. Centang sebagian atau persempit pencarian, atau pakai Download Excel.");
    const [entries, ctx] = await Promise.all([loadPriceLists(type, ids), priceListContext()]);
    if (!entries.length) throw new AppError("Data tidak ditemukan.");
    const fees = new Map(ctx.categories.map((item) => [item.id, item.fees]));
    const pdf = await priceListPdf(entries, ctx.channels, fees);
    return new NextResponse(new Uint8Array(pdf), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": contentDisposition(type === "calculator" ? "calculator.pdf" : "price-list.pdf"),
      },
    });
  } catch (error) {
    return fail(error);
  }
}
