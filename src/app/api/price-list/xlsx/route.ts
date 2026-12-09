import { NextResponse } from "next/server";
import { contentDisposition } from "@/lib/export/files";
import { fail, requirePermission } from "@/lib/http";
import { filterPriceListProducts } from "@/lib/pricelist/pricing";
import { loadPriceListState } from "@/lib/pricelist/service";
import { priceListWorkbookBuffer } from "@/lib/pricelist/sheet";

/** Excel of SRP and channel prices (no HPP, no margin). Also the template for the import. */
export async function GET(request: Request) {
  try {
    await requirePermission("products.view");
    const params = new URL(request.url).searchParams;
    const state = await loadPriceListState();
    const rows = filterPriceListProducts(state.products, {
      brandId: params.get("brand") ?? "",
      categoryId: params.get("category") ?? "",
      q: (params.get("q") ?? "").slice(0, 80),
    });
    const buffer = priceListWorkbookBuffer(rows, state.settings);
    return new NextResponse(new Uint8Array(buffer), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": contentDisposition("price-list.xlsx"),
      },
    });
  } catch (error) {
    return fail(error);
  }
}
