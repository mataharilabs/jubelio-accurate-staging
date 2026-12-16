import { describe, expect, it } from "vitest";
import { LAST_SUPER_ADMIN, planUserSave, type GuardRole, type GuardUser } from "@/lib/access/user-role-guard";

const roles: GuardRole[] = [
  { id: "r-super", name: "Super Admin" },
  { id: "r-admin", name: "Admin" },
  { id: "r-ecom", name: "E-Commerce Admin" },
];

const users: GuardUser[] = [
  { id: "u-boss", email: "boss@example.com", roleId: "r-super", active: true },
  { id: "u-old", email: "old.super@example.com", roleId: "r-super", active: false },
  { id: "u-ana", email: "ana@example.com", roleId: "r-ecom", active: true },
];

describe("planUserSave: last active Super Admin", () => {
  it("rejects changing the only active Super Admin to another role", () => {
    const plan = planUserSave(users, roles, { id: "u-boss", email: "boss@example.com", roleId: "r-admin", active: true });
    expect(plan).toEqual({ ok: false, error: LAST_SUPER_ADMIN, status: 409 });
  });

  it("rejects deactivating the only active Super Admin", () => {
    const plan = planUserSave(users, roles, { id: "u-boss", email: "boss@example.com", roleId: "r-super", active: false });
    expect(plan).toEqual({ ok: false, error: LAST_SUPER_ADMIN, status: 409 });
  });

  it("rejects demoting the only active Super Admin through Tambah with the same email", () => {
    const plan = planUserSave(users, roles, { email: "BOSS@example.com", roleId: "r-ecom", active: true });
    expect(plan).toMatchObject({ ok: false, error: LAST_SUPER_ADMIN });
  });

  it("allows the change when another active Super Admin remains", () => {
    const two = [...users, { id: "u-boss2", email: "boss2@example.com", roleId: "r-super", active: true }];
    const plan = planUserSave(two, roles, { id: "u-boss", email: "boss@example.com", roleId: "r-admin", active: true });
    expect(plan).toMatchObject({ ok: true, updateId: "u-boss", roleChanged: true });
  });

  it("allows deactivating an inactive Super Admin or changing a non-Super Admin", () => {
    expect(planUserSave(users, roles, { id: "u-old", email: "old.super@example.com", roleId: "r-super", active: false })).toMatchObject({ ok: true });
    expect(planUserSave(users, roles, { id: "u-ana", email: "ana@example.com", roleId: "r-admin", active: true })).toMatchObject({ ok: true, updateId: "u-ana", roleChanged: true });
    expect(planUserSave(users, roles, { id: "u-ana", email: "ana@example.com", roleId: "r-ecom", active: false })).toMatchObject({ ok: true, activeChanged: true });
  });

  it("keeps the only Super Admin when the role stays Super Admin and active", () => {
    expect(planUserSave(users, roles, { id: "u-boss", email: "boss@example.com", roleId: "r-super", active: true })).toMatchObject({ ok: true, roleChanged: false });
  });
});

describe("planUserSave: insert vs update", () => {
  it("treats a new email as an insert, which may send an invite", () => {
    expect(planUserSave(users, roles, { email: "baru@example.com", roleId: "r-ecom", active: true })).toMatchObject({ ok: true, target: null, updateId: null });
  });

  it("treats Tambah with an existing email as an update by id, so no invite is sent", () => {
    expect(planUserSave(users, roles, { email: "ana@example.com", roleId: "r-admin", active: true })).toMatchObject({ ok: true, updateId: "u-ana" });
  });

  it("rejects an unknown id or role", () => {
    expect(planUserSave(users, roles, { id: "missing", email: "x@example.com", roleId: "r-ecom" })).toMatchObject({ ok: false, status: 404 });
    expect(planUserSave(users, roles, { email: "baru@example.com", roleId: "missing" })).toMatchObject({ ok: false, status: 400 });
  });
});
