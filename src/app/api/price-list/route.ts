import { NextResponse } from "next/server";
import { listUsers, permissionsFor } from "@/lib/access/store";
import { canMaintainMaster } from "@/lib/auth/permissions";
import { fail, requirePermission } from "@/lib/http";
import { loadPriceListState } from "@/lib/pricelist/service";

export async function GET() {
  try {
    const session = await requirePermission("products.view");
    const granted = await permissionsFor(session);
    const users = await listUsers().catch(() => []);
    const role = users.find((user) => user.email.toLowerCase() === session.email.toLowerCase())?.roleName ?? "";
    return NextResponse.json({ ...(await loadPriceListState()), canEdit: canMaintainMaster(role, granted, "products.manage") });
  } catch (error) {
    return fail(error);
  }
}
