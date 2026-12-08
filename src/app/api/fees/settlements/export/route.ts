import { NextResponse } from "next/server";
import * as XLSX from "xlsx";
import { paymentStatusLabel } from "@/lib/domain/order-list";
import { parseSettlementListSearch, SETTLEMENT_SOURCE_LABEL } from "@/lib/domain/settlement";
import { contentDisposition } from "@/lib/export/files";
import { requireFees } from "@/lib/fees/access";
import { listSettlements, type SettlementListRow } from "@/lib/fees/service";
import { fail } from "@/lib/http";

export async function GET(request: Request) {
  try {
    await requireFees(false);
    const parsed = parseSettlementListSearch(new URL(request.url).searchParams);
    const rows: SettlementListRow[] = [];
    let page = 0;
    for (;;) {
      const result = await listSettlements({ ...parsed, page, pageSize: 1000 });
      rows.push(...result.rows);
      if (!result.rows.length || page >= result.pages - 1) break;
      page += 1;
      if (page > 50) break;
    }
    const sheet = XLSX.utils.aoa_to_sheet([
      ["No pesanan", "Tgl pesanan", "Tgl settlement", "Channel", "Toko", "Sumber", "Revenue", "Total diterima", "Selisih", "Status"],
      ...rows.map((row) => [
        row.noPesanan,
        row.orderDay,
        row.settledAt,
        row.channel,
        row.storeName,
        SETTLEMENT_SOURCE_LABEL[row.source],
        row.revenue,
        row.received ?? "",
        row.diff ?? "",
        paymentStatusLabel(row.paymentStatus),
      ]),
    ]);
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, sheet, "Settlement");
    const body = XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer;
    return new NextResponse(new Uint8Array(body), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": contentDisposition("settlement.xlsx"),
      },
    });
  } catch (error) {
    return fail(error);
  }
}
