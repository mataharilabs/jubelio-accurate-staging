import { NextResponse } from "next/server";
import { getStore } from "@/lib/db";
import { applyDefaultOrderDates, filtersToOrderQuery, parsePesananSearch } from "@/lib/domain/order-list";
import { fail, requirePermission } from "@/lib/http";

export async function GET(request: Request) {
  try {
    await requirePermission("orders.view");
    const filters = applyDefaultOrderDates(parsePesananSearch(new URL(request.url).searchParams));
    const result = await (await getStore()).listOrders(filtersToOrderQuery(filters));
    return NextResponse.json(result);
  } catch (error) {
    return fail(error);
  }
}
