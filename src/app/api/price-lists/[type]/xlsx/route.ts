import { NextResponse } from "next/server";
import { AppError } from "@/lib/errors";
import { contentDisposition } from "@/lib/export/files";
import { fail } from "@/lib/http";
import { priceListAccess, typeFromSegment } from "@/lib/price-lists/access";
import { loadPriceLists, priceListContext } from "@/lib/price-lists/service";
import { priceListWorkbook } from "@/lib/price-lists/sheet";

/** Excel of the ticked rows (the page sends every shown row when none is ticked). */
export async function POST(request: Request, context: { params: Promise<{ type: string }> }) {
  try {
    const type = typeFromSegment((await context.params).type);
    await priceListAccess(type);
    const body = await request.json().catch(() => null) as { ids?: unknown } | null;
    const ids = Array.isArray(body?.ids) ? body.ids.filter((id): id is string => typeof id === "string").slice(0, 5000) : [];
    if (!ids.length) throw new AppError("Tidak ada data untuk diunduh.");
    const [entries, ctx] = await Promise.all([loadPriceLists(type, ids), priceListContext()]);
    const fees = new Map(ctx.categories.map((item) => [item.id, item.fees]));
    const buffer = priceListWorkbook(entries, ctx.channels, fees);
    return new NextResponse(new Uint8Array(buffer), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": contentDisposition(type === "calculator" ? "calculator.xlsx" : "price-list.xlsx"),
      },
    });
  } catch (error) {
    return fail(error);
  }
}
