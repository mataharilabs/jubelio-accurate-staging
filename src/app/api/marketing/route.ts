import { NextResponse } from "next/server";
import { recordAudit } from "@/lib/access/store";
import { actorLabel, requireMarketing } from "@/lib/marketing/access";
import { marketingStoreChoices } from "@/lib/marketing/catalog";
import { wibMonth } from "@/lib/marketing/dates";
import { pageMarketing, softDeleteMarketing } from "@/lib/marketing/service";
import { fail } from "@/lib/http";
import { parseListPage } from "@/lib/list-page";
import { metricsOf, sumMetrics } from "@/lib/marketing/metrics";

export async function GET(request: Request) {
  try {
    await requireMarketing(false);
    const url = new URL(request.url);
    const month = url.searchParams.get("month") || wibMonth();
    const status = url.searchParams.get("status") === "deleted" || url.searchParams.get("status") === "all" ? url.searchParams.get("status") as "deleted" | "all" : "active";
    const paging = parseListPage(url.searchParams);
    const [page, stores] = await Promise.all([
      pageMarketing({
        month,
        status,
        q: paging.q,
        store: url.searchParams.get("store") ?? "",
        platform: url.searchParams.get("platform") ?? "",
        source: url.searchParams.get("source") ?? "",
        page: paging.page,
        pageSize: paging.pageSize,
      }),
      marketingStoreChoices(),
    ]);
    const cards = [...page.monthRows.reduce((map, row) => {
      const current = map.get(row.storeName) ?? { storeName: row.storeName, spend: 0, count: 0, platforms: new Set<string>() };
      current.spend += row.spend;
      current.count += 1;
      current.platforms.add(row.platform);
      map.set(row.storeName, current);
      return map;
    }, new Map<string, { storeName: string; spend: number; count: number; platforms: Set<string> }>()).values()]
      .map((card) => ({ ...card, platforms: [...card.platforms] }))
      .sort((a, b) => b.spend - a.spend);
    const filtered = page.monthRows.filter((row) => {
      if (url.searchParams.get("store") && row.storeName !== url.searchParams.get("store")) return false;
      if (url.searchParams.get("platform") && row.platform !== url.searchParams.get("platform")) return false;
      if (url.searchParams.get("source") && row.source !== url.searchParams.get("source")) return false;
      const needle = paging.q.toLowerCase();
      if (!needle) return true;
      return `${row.campaign} ${row.storeName} ${row.platform} ${row.sourceFile}`.toLowerCase().includes(needle);
    });
    const groups = [...filtered.reduce((map, row) => {
      const key = `${row.storeName}\u0000${row.platform}`;
      map.set(key, [...(map.get(key) ?? []), row]);
      return map;
    }, new Map<string, typeof filtered>()).entries()].map(([key, items]) => {
      const [storeName, platformName] = key.split("\u0000");
      const totals = sumMetrics(items);
      return { storeName, platform: platformName, count: items.length, totals, metrics: metricsOf(totals) };
    }).sort((a, b) => b.totals.spend - a.totals.spend);
    const totals = sumMetrics(filtered);
    return NextResponse.json({
      rows: page.rows,
      total: page.total,
      page: page.page,
      pageSize: page.pageSize,
      stores,
      month,
      status,
      cards,
      summary: { groups, totals, metrics: metricsOf(totals), spend: totals.spend },
    });
  } catch (error) {
    return fail(error);
  }
}

export async function DELETE(request: Request) {
  try {
    const session = await requireMarketing(true);
    const body = (await request.json()) as { ids?: string[] };
    const ids = Array.isArray(body.ids) ? body.ids.filter((id) => typeof id === "string") : [];
    const removed = await softDeleteMarketing(ids, await actorLabel(session));
    await recordAudit({ actorEmail: session.email, action: "marketing.delete", entity: "marketing_spend", entityId: null, before: null, after: { ids, removed } });
    return NextResponse.json({ ok: true, removed });
  } catch (error) {
    return fail(error);
  }
}
