import { SUPER_ADMIN_ROLE } from "@/lib/auth/permissions";

export const LAST_SUPER_ADMIN =
  "Perubahan ditolak: harus tetap ada minimal satu Super Admin yang aktif. Jadikan pengguna lain Super Admin aktif terlebih dahulu.";

export type GuardUser = { id: string; email: string; roleId: string; active: boolean; displayName?: string; roleName?: string };
export type GuardRole = { id: string; name: string };

export type UserSaveRequest = {
  id?: string;
  email: string;
  roleId: string;
  active?: boolean;
};

export type UserSavePlan =
  | { ok: false; error: string; status: number }
  | {
      ok: true;
      /** Existing row being updated, or null for a new user. */
      target: GuardUser | null;
      /** Id to update by. Set for an edit, and also when "Tambah" repeats an email that already exists. */
      updateId: string | null;
      roleChanged: boolean;
      activeChanged: boolean;
    };

function norm(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * Decide how POST /api/users saves a user, and refuse changes that would leave no active Super Admin.
 * Pure: no I/O, so it is unit-tested directly.
 */
export function planUserSave(users: GuardUser[], roles: GuardRole[], input: UserSaveRequest): UserSavePlan {
  const email = norm(input.email);
  const role = roles.find((item) => item.id === input.roleId);
  if (!role) return { ok: false, error: "Peran tidak ditemukan.", status: 400 };

  let target: GuardUser | null;
  if (input.id) {
    target = users.find((user) => user.id === input.id) ?? null;
    if (!target) return { ok: false, error: "Pengguna tidak ditemukan.", status: 404 };
  } else {
    // "Tambah" with an email that already exists updates that row (upsert on email).
    target = users.find((user) => norm(user.email) === email) ?? null;
  }

  const superRoleIds = new Set(roles.filter((item) => item.name === SUPER_ADMIN_ROLE).map((item) => item.id));
  const nextActive = input.active !== false;

  if (target) {
    const wasSuper = target.active && superRoleIds.has(target.roleId);
    const staysSuper = nextActive && superRoleIds.has(role.id);
    if (wasSuper && !staysSuper) {
      const others = users.filter(
        (user) => user.id !== target.id && user.active && superRoleIds.has(user.roleId),
      ).length;
      if (others === 0) return { ok: false, error: LAST_SUPER_ADMIN, status: 409 };
    }
  }

  return {
    ok: true,
    target,
    updateId: input.id ?? target?.id ?? null,
    roleChanged: target ? target.roleId !== role.id : false,
    activeChanged: target ? target.active !== nextActive : false,
  };
}
