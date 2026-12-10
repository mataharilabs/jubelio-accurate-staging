import { NextResponse } from "next/server";
import * as XLSX from "xlsx";
import { fail, requirePermission } from "@/lib/http";
import { planProductImport } from "@/lib/products/import-plan";
import { listCatalog, listProducts, saveManualCost, saveProduct } from "@/lib/products/service";

export async function POST(request: Request) {
  try {
    const session = await requirePermission("products.manage");
    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof File)) return NextResponse.json({ error: "Pilih berkas Excel." }, { status: 400 });
    const book = XLSX.read(Buffer.from(await file.arrayBuffer()), { type: "buffer" });
    const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(book.Sheets[book.SheetNames[0]], { defval: "" });
    const [categories, brands, existing] = await Promise.all([listCatalog("categories"), listCatalog("brands"), listProducts({ active: "all" })]);
    const duplicate = String(form.get("duplicate") ?? "overwrite");
    const plan = planProductImport(rows, { categories, brands, existing, skipExisting: duplicate === "skip" });
    for (const item of plan.items) {
      await saveProduct({ sku: item.sku, name: item.name, categoryId: item.categoryId, brandId: item.brandId, active: item.active }, session.email);
      if (item.hpp != null) await saveManualCost(item.sku, item.hpp, "Impor Excel", session.email);
    }
    return NextResponse.json({ ok: true, count: plan.items.length, skipped: plan.skipped, unknownCategories: plan.unknownCategories, unknownBrands: plan.unknownBrands });
  } catch (error) {
    return fail(error);
  }
}
