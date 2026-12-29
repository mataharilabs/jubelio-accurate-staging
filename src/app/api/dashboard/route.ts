import { NextResponse } from "next/server";
import { dashboardQuery } from "@/lib/api/query";
import { getStore } from "@/lib/db";
import type { DashboardQuery } from "@/lib/db/types";
import { fail, requirePermission } from "@/lib/http";
import { pageSlice } from "@/lib/list-page";
import type { DashboardReport } from "@/lib/db/types";

const LIST_KEYS = ["stores", "channels", "products", "brands", "provinces", "cities", "marketingLines", "unpaidOrders"] as const;

function sliceReportLists(report: DashboardReport, page: number, pageSize: number): DashboardReport & { listTotals: Record<string, number> } {
  const listTotals: Record<string, number> = {};
  const next = { ...report } as DashboardReport & { listTotals: Record<string, number> };
  for (const key of LIST_KEYS) {
    const rows = (report[key] ?? []) as unknown[];
    listTotals[key] = rows.length;
    (next as Record<string, unknown>)[key] = pageSlice(rows, page, pageSize).rows;
  }
  if (report.lossOrders?.rows) {
    listTotals.lossOrders = report.lossOrders.rows.length;
    next.lossOrders = { ...report.lossOrders, rows: pageSlice(report.lossOrders.rows, page, pageSize).rows };
  }
  next.listTotals = listTotals;
  return next;
}

export async function POST(request: Request) {
  try {
    await requirePermission("dashboard.view");
    const body = (await request.json()) as {
      query?: Partial<DashboardQuery>;
      periods?: { label: string; from: string; to: string }[];
      includeOptions?: boolean;
      optionsOnly?: boolean;
      listPage?: number;
      listPageSize?: number;
    };
    const store = await getStore();
    if (body.optionsOnly) return NextResponse.json({ reports: [], options: await store.filterOptions() });
    const base = dashboardQuery(body.query);
    const periods = body.periods?.length ? body.periods : [{ label: "Periode", from: base.from ?? "", to: base.to ?? "" }];
    const reports = await Promise.all(periods.map(async (period) => ({
      label: period.label,
      from: period.from,
      to: period.to,
      report: sliceReportLists(await store.dashboard(dashboardQuery(base, period.from || null, period.to || null)), body.listPage ?? 0, body.listPageSize ?? 25),
    })));
    const options = body.includeOptions ? await store.filterOptions() : undefined;
    return NextResponse.json({ reports, options });
  } catch (error) {
    return fail(error);
  }
}
