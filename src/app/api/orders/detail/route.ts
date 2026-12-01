import { NextResponse } from "next/server";
import { getStore } from "@/lib/db";
import { AppError } from "@/lib/errors";
import { fail, requirePermission } from "@/lib/http";

export async function GET(request: Request) {
  try {
    await requirePermission("orders.view");
    const noPesanan = new URL(request.url).searchParams.get("no")?.trim() ?? "";
    if (!noPesanan) throw new AppError("Nomor pesanan wajib diisi.");
    return NextResponse.json(await (await getStore()).orderDetail(noPesanan));
  } catch (error) {
    return fail(error);
  }
}
