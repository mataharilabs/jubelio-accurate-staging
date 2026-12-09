import { NextResponse } from "next/server";
import * as XLSX from "xlsx";
import { recordAudit } from "@/lib/access/store";
import { fail, requireMaster } from "@/lib/http";
import { loadPriceListState, saveSrp } from "@/lib/pricelist/service";
import { parseSrpSheet } from "@/lib/pricelist/sheet";

/** Excel import of SRP (columns SKU and SRP). Only the products and SRP in the file change. */
export async function POST(request: Request) {
  try {
    const session = await requireMaster("products.manage");
    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof File)) return NextResponse.json({ error: "Pilih berkas Excel." }, { status: 400 });
    const book = XLSX.read(Buffer.from(await file.arrayBuffer()), { type: "buffer" });
    const sheet = book.Sheets[book.SheetNames[0]];
    const rows = sheet ? XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: "" }) : [];
    if (rows.length > 5000) return NextResponse.json({ error: "Maksimal 5000 baris per berkas." }, { status: 400 });
    const state = await loadPriceListState();
    const parsed = parseSrpSheet(rows, new Set(state.products.map((product) => product.sku)));
    const saved = await saveSrp(parsed.items, session.email);
    if (saved) {
      await recordAudit({
        actorEmail: session.email,
        action: "price_list.import",
        entity: "product_price_list",
        entityId: "import",
        before: null,
        after: { count: saved, file: file.name.slice(0, 120) },
      });
    }
    return NextResponse.json({
      ok: true,
      saved,
      unknownSkus: parsed.unknownSkus.slice(0, 20),
      unknownCount: parsed.unknownSkus.length,
      invalid: parsed.invalid.slice(0, 20),
      invalidCount: parsed.invalid.length,
      emptySrp: parsed.emptySrp,
    });
  } catch (error) {
    return fail(error);
  }
}
