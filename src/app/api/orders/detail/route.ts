import { NextResponse } from "next/server";
import { getStore } from "@/lib/db";
import { AppError } from "@/lib/errors";
import { fail, requirePermission } from "@/lib/http";

export async function GET(request: Request) {
  try {
    await requirePermission("orders.view");
    const noPesanan = new URL(request.url).searchParams.get("no")?.trim() ?? "";
    if (!noPesanan) throw new AppError("Nomor pesanan wajib diisi.");
    const detail = await (await getStore()).orderDetail(noPesanan);
    const url = new URL(request.url);
    if (url.searchParams.has("versionPage") || url.searchParams.has("versionPageSize")) {
      const page = Math.max(0, Number(url.searchParams.get("versionPage") ?? 0) || 0);
      const pageSize = Math.max(1, Number(url.searchParams.get("versionPageSize") ?? 25) || 25);
      const versions = detail.versions ?? [];
      return NextResponse.json({
        ...detail,
        versions: versions.slice(page * pageSize, page * pageSize + pageSize),
        versionTotal: versions.length,
        versionPage: page,
        versionPageSize: pageSize,
      });
    }
    return NextResponse.json(detail);
  } catch (error) {
    return fail(error);
  }
}
