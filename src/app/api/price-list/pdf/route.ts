import { NextResponse } from "next/server";
import { contentDisposition } from "@/lib/export/files";
import { fail, requirePermission } from "@/lib/http";
import { parsePrintRequest, renderPriceListPdf } from "@/lib/pricelist/print";
import { loadPriceListState } from "@/lib/pricelist/service";

/** PDF of saved SRP and saved discounts. Prices only, never HPP or margin. */
export async function POST(request: Request) {
  try {
    await requirePermission("products.view");
    const printRequest = parsePrintRequest(await request.json());
    const state = await loadPriceListState();
    const { pdf, rows, skippedWithoutSrp } = await renderPriceListPdf(state.products, state.settings, printRequest, { brands: state.brands, categories: state.categories });
    return new NextResponse(new Uint8Array(pdf), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": contentDisposition("price-list.pdf"),
        "X-Price-List-Rows": String(rows),
        "X-Price-List-Skipped": String(skippedWithoutSrp),
      },
    });
  } catch (error) {
    return fail(error);
  }
}
