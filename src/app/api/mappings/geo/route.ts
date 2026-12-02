import { NextResponse } from "next/server";
import { recordAudit } from "@/lib/access/store";
import { getStore } from "@/lib/db";
import { AppError } from "@/lib/errors";
import { fail, requirePermission } from "@/lib/http";
import { buildGeoPairs, countPendingGeo } from "@/lib/region/pairs";
import { matchGeoOrderCount } from "@/lib/region/order-link";
import { commitGeoRows, geoAuditEntry, isGeoBulkBody } from "@/lib/region/save-geo";
import type { GeoOrderCount } from "@/lib/db/types";

export async function GET() {
  try {
    await requirePermission("mappings.manage");
    const store = await getStore();
    const [provinces, cities, reviews, counts] = await Promise.all([
      store.listProvinceMaps(),
      store.listCityMaps(),
      store.listReviews(),
      loadGeoCounts(store),
    ]);
    const rows = buildGeoPairs({ provinces, cities, reviews }).map((row) => ({
      ...row,
      orders: counts.ready && counts.rows ? matchGeoOrderCount(row, counts.rows) : null,
    }));
    return NextResponse.json({ rows, pending: countPendingGeo(rows), counts: counts.rows, countsReady: counts.ready });
  } catch (error) {
    return fail(error);
  }
}

async function loadGeoCounts(store: Awaited<ReturnType<typeof getStore>>): Promise<{ rows: GeoOrderCount[] | null; ready: boolean }> {
  try {
    const rows = await store.geoOrderCounts();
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
