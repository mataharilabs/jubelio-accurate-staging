import { redirect } from "next/navigation";
import { AppError } from "@/lib/errors";
import { requirePermission } from "@/lib/http";
import type { Permission } from "@/lib/auth/permissions";

/** Same login and permission gate as the Sinkron Pesanan APIs. */
export async function requirePagePermission(permission: Permission): Promise<{ ok: true } | { ok: false; message: string }> {
  try {
    await requirePermission(permission);
    return { ok: true };
  } catch (error) {
    if (error instanceof AppError && error.status === 401) redirect("/masuk");
    if (error instanceof AppError && error.status === 403) return { ok: false, message: error.message };
    throw error;
  }
}
