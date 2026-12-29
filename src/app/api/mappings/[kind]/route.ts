import { NextResponse } from "next/server";
import { getStore } from "@/lib/db";
import { AppError } from "@/lib/errors";
import { fail, requirePermission } from "@/lib/http";
import { closeCityReviews, closeProvinceReviews } from "@/lib/region/apply";

export async function GET(_request: Request, context: { params: Promise<{ kind: string }> }) {
  try {
    await requirePermission("mappings.manage");
    const { kind } = await context.params;
    const store = await getStore();
    if (kind === "channel") {
      const url = new URL(_request.url);
      const rows = await store.listChannelMaps();
      if (!url.searchParams.has("page") && !url.searchParams.has("pageSize") && !url.searchParams.has("limit")) return NextResponse.json(rows);
      const filter = url.searchParams.get("filter") ?? "semua";
      const pending = (row: { mappedAt?: string | null; needsReview?: boolean; channel?: string; store?: string }) => {
        if (typeof row.mappedAt === "string" && row.mappedAt) return false;
        if (row.mappedAt === null) return true;
        if (row.needsReview) return true;
        return !String(row.channel ?? "").trim() || !String(row.store ?? "").trim();
      };
      const filtered = rows.filter((row) => filter === "semua" || (filter === "belum") === pending(row));
      const page = Math.max(0, Number(url.searchParams.get("page") ?? 0) || 0);
      const pageSize = Math.max(1, Number(url.searchParams.get("pageSize") ?? url.searchParams.get("limit") ?? 25) || 25);
      return NextResponse.json({ rows: filtered.slice(page * pageSize, page * pageSize + pageSize), total: filtered.length, pending: rows.filter(pending).length, page, pageSize });
    }
    if (kind === "province") return NextResponse.json(await store.listProvinceMaps());
    if (kind === "city") return NextResponse.json(await store.listCityMaps());
    throw new AppError("Mapping tidak dikenal.");
  } catch (error) {
    return fail(error);
  }
}

export async function POST(request: Request, context: { params: Promise<{ kind: string }> }) {
  try {
    await requirePermission("mappings.manage");
    const { kind } = await context.params;
    const body = await request.json();
    const store = await getStore();
    if (kind === "channel") await store.saveChannelMap(body);
    else if (kind === "province") {
      const raw = String(body.raw ?? "").trim();
      if (!raw) throw new AppError("Isi provinsi mentah.");
      if (!String(body.official ?? "").trim()) throw new AppError("Isi provinsi resmi.");
      await store.saveProvinceMap({ ...body, raw });
      await closeProvinceReviews(store, raw);
    } else if (kind === "city") {
      const provinceRaw = String(body.provinceRaw ?? "").trim();
      const cityRaw = String(body.cityRaw ?? "").trim();
      if (!provinceRaw || !cityRaw) throw new AppError("Isi provinsi dan kota mentah.");
      if (!String(body.official ?? "").trim()) throw new AppError("Isi kab/kota resmi.");
      await store.saveCityMap({ ...body, provinceRaw, cityRaw });
      await closeCityReviews(store, provinceRaw, cityRaw, await store.listProvinceMaps());
    } else throw new AppError("Mapping tidak dikenal.");
    return NextResponse.json({ ok: true });
  } catch (error) {
    return fail(error);
  }
}

export async function DELETE(request: Request, context: { params: Promise<{ kind: string }> }) {
  try {
    await requirePermission("mappings.manage");
    const { kind } = await context.params;
    if (kind !== "channel") throw new AppError("Hanya mapping channel yang bisa dihapus dari sini.");
    const id = new URL(request.url).searchParams.get("id");
    if (!id) throw new AppError("Id kosong.");
    await (await getStore()).deleteChannelMap(id);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return fail(error);
  }
}
