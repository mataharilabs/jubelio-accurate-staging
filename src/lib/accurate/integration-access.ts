import { cookies } from "next/headers";
import { findAppUser, listRoles } from "@/lib/access/store";
import { hasPermission } from "@/lib/auth/permissions";
import { readSessionToken, SESSION_COOKIE } from "@/lib/auth/session";

/** Existing active user with settings.manage. Does not create users or roles. */
export async function canManageAccurateSettings(): Promise<boolean> {
  const jar = await cookies();
  const session = await readSessionToken(jar.get(SESSION_COOKIE)?.value);
  if (!session) return false;
  try {
    const user = await findAppUser(session.email);
    if (!user?.active) return false;
    const roles = await listRoles();
    const permissions = roles.find((role) => role.id === user.roleId)?.permissions ?? [];
    return hasPermission(permissions, "settings.manage");
  } catch {
    return false;
  }
}
