import { NextResponse } from "next/server";
import { contentDisposition } from "@/lib/export/files";
import { requireFees } from "@/lib/fees/access";
import { paymentsExportBuffer } from "@/lib/fees/payment-sheet";
import { listPayments } from "@/lib/fees/service";
import { fail } from "@/lib/http";

export async function GET(request: Request) {
  try {
    await requireFees(false);
    const url = new URL(request.url);
    const q = url.searchParams.get("q") ?? "";
    const rows = [];
    let page = 0;
    for (;;) {
      const result = await listPayments({ q, page, pageSize: 1000 });
      rows.push(...result.rows);
      if (!result.rows.length || page >= result.pages - 1) break;
      page += 1;
    }
    const body = paymentsExportBuffer(rows);
    return new NextResponse(new Uint8Array(body), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": contentDisposition("pembayaran-dicatat.xlsx"),
      },
    });
  } catch (error) {
    return fail(error);
  }
}
