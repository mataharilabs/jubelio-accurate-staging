import { listUsers, permissionsFor } from "@/lib/access/store";
import { ADMIN_ROLE, canMaintainMaster, hasPermission, SUPER_ADMIN_ROLE } from "@/lib/auth/permissions";
import type { Session } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";
import { requireSession } from "@/lib/http";
import type { PriceListType } from "@/lib/price-lists/model";

/**
 * Same rules as before AJ-34.
 * Price List: see with products.view; add, edit, delete with products.manage (or Super Admin / Admin).
 * Calculator: see and add with dashboard.view; edit and delete your own entries, Super Admin / Admin any.
 */
export type PriceListAccess = { session: Session; role: string; canCreate: boolean; isAdmin: boolean; granted: readonly string[] };

export function typeFromSegment(segment: string): PriceListType {
  if (segment === "price-list" || segment === "price_list") return "price_list";
  if (segment === "calculator") return "calculator";
  throw new AppError("Halaman tidak dikenal.", 404);
}

export async function priceListAccess(type: PriceListType): Promise<PriceListAccess> {
  const session = await requireSession();
  const granted = await permissionsFor(session);
  const viewPermission = type === "calculator" ? "dashboard.view" : "products.view";
  if (!hasPermission(granted, viewPermission)) throw new AppError("Tidak punya izin untuk tindakan ini.", 403);
  const users = await listUsers().catch(() => []);
  const role = users.find((user) => user.email.toLowerCase() === session.email.toLowerCase())?.roleName ?? "";
  const isAdmin = role === SUPER_ADMIN_ROLE || role === ADMIN_ROLE;
  const canCreate = type === "calculator" ? true : canMaintainMaster(role, granted, "products.manage");
  return { session, role, canCreate, isAdmin, granted };
}

/** May this user edit or delete the entry? */
export function canChange(access: PriceListAccess, type: PriceListType, createdBy: string): boolean {
  if (type === "price_list") return access.canCreate;
  return access.isAdmin || createdBy.toLowerCase() === access.session.email.toLowerCase();
}

export function requireChange(access: PriceListAccess, type: PriceListType, createdBy: string | null): void {
  const allowed = createdBy == null ? access.canCreate : canChange(access, type, createdBy);
  if (!allowed) {
    throw new AppError(type === "calculator"
      ? "Hanya pembuat, Super Admin, atau Admin yang bisa mengubah atau menghapus data ini."
      : "Tidak punya izin untuk tindakan ini. Hanya Super Admin dan Admin.", 403);
  }
}
