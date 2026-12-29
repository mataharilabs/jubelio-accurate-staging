import { NextResponse } from "next/server";
import { recordAudit } from "@/lib/access/store";
import { getStore } from "@/lib/db";
import { AppError } from "@/lib/errors";
import { fail, requirePermission } from "@/lib/http";
import { buildGeoPairs, countPendingGeo } from "@/lib/region/pairs";
import { matchGeoOrderCount } from "@/lib/region/order-link";
import { commitGeoRows, geoAuditEntry, isGeoBulkBody } from "@/lib/region/save-geo";
import type { GeoOrderCount } from "@/lib/db/types";

export async function GET(request: Request) {
  try {
    await requirePermission("mappings.manage");
    const url = new URL(request.url);
    const store = await getStore();
    const allPeriod = url.searchParams.get("period") === "all";
    const from = url.searchParams.get("from");
    const to = url.searchParams.get("to");
    const range = allPeriod ? undefined : { from: from || undefined, to: to || undefined };
    const [provinces, cities, reviews, counts] = await Promise.all([
      store.listProvinceMaps(),
      store.listCityMaps(),
      store.listReviews(),
      loadGeoCounts(store, range),
    ]);
    const built = buildGeoPairs({ provinces, cities, reviews }).map((row) => ({
      ...row,
      orders: counts.ready && counts.rows ? matchGeoOrderCount(row, counts.rows) : null,
    }));
    const pending = countPendingGeo(built);
    const q = (url.searchParams.get("q") ?? "").trim().toLowerCase();
    const mapFilter = url.searchParams.get("filter") ?? "";
    const filtered = built.filter((row) => {
      if (mapFilter === "belum" && !row.pending) return false;
      if (mapFilter === "sudah" && row.pending) return false;
      if (!q) return true;
      const variants = (row.variants ?? []).map((item) => `${item.provinceRaw} ${item.cityRaw}`).join(" ");
      const hay = `${row.provinceRaw} ${row.cityRaw} ${row.provinceOfficial} ${row.cityOfficial} ${row.provinceSuggestion} ${row.citySuggestion} ${variants}`.toLowerCase();
      return hay.includes(q);
    });
    const page = Math.max(0, Number(url.searchParams.get("page") ?? 0) || 0);
    const pageSize = Math.max(1, Number(url.searchParams.get("pageSize") ?? url.searchParams.get("limit") ?? 25) || 25);
    const paged = url.searchParams.has("page") || url.searchParams.has("pageSize") || url.searchParams.has("limit");
    const rows = paged ? filtered.slice(page * pageSize, page * pageSize + pageSize) : filtered;
    return NextResponse.json({ rows, pending, total: filtered.length, page, pageSize, countsReady: counts.ready, from: range?.from ?? null, to: range?.to ?? null });
  } catch (error) {
    return fail(error);
  }
}

async function loadGeoCounts(store: Awaited<ReturnType<typeof getStore>>, range?: { from?: string | null; to?: string | null }): Promise<{ rows: GeoOrderCount[] | null; ready: boolean }> {
  try {
    const rows = await store.geoOrderCounts(range);
    if (!rows) return { rows: null, ready: false };
    return { rows, ready: true };
  } catch {
    return { rows: null, ready: false };
  }
}

export async function POST(request: Request) {
  try {
    const session = await requirePermission("mappings.manage");
    const body = await request.json();
    const store = await getStore();
    const audit = async (row: Parameters<typeof geoAuditEntry>[1]) => {
      await recordAudit(geoAuditEntry(session.email, row));
    };
    if (isGeoBulkBody(body)) {
      if (!body.items.length) throw new AppError("Pilih minimal satu baris.");
      const outcome = await commitGeoRows(store, body.items, audit);
      return NextResponse.json(outcome);
    }
    const outcome = await commitGeoRows(store, [body], audit);
    if (!outcome.saved) throw new AppError(outcome.failed[0]?.error || "Gagal menyimpan mapping.");
    return NextResponse.json({ ok: true });
  } catch (error) {
    return fail(error);
  }
}
