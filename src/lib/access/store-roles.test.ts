import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// File-backed access store (no Supabase), run inside a temp working directory.
// Every Supabase variable is removed so the test can never reach a real project.
const envKeys = [
  "SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_URL",
  "SUPABASE_ANON_KEY",
  "NEXT_PUBLIC_SUPABASE_ANON_KEY",
  "SUPABASE_SERVICE_ROLE_KEY",
] as const;
const savedEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
const savedCwd = process.cwd();
let dir = "";

async function store() {
  vi.resetModules();
  const mod = await import("@/lib/access/store");
  const { supabaseConfigured } = await import("@/lib/env");
  expect(supabaseConfigured()).toBe(false);
  return mod;
}

beforeEach(() => {
  for (const key of envKeys) delete process.env[key];
  dir = mkdtempSync(path.join(os.tmpdir(), "aj44-"));
  process.chdir(dir);
});

afterEach(() => {
  process.chdir(savedCwd);
  rmSync(dir, { recursive: true, force: true });
  for (const key of envKeys) {
    if (savedEnv[key] != null) process.env[key] = savedEnv[key];
  }
});

describe("saveRole", () => {
  it("updates a non-system role by id, including its name", async () => {
    const { listRoles, saveRole } = await store();
    await saveRole({ name: "Gudang", permissions: ["orders.view"] });
    const created = (await listRoles()).find((role) => role.name === "Gudang");
    expect(created).toBeTruthy();
    await saveRole({ id: created!.id, name: "Gudang & Kirim", permissions: ["orders.view", "orders.edit"] });
    const roles = await listRoles();
    expect(roles.filter((role) => role.name.startsWith("Gudang"))).toHaveLength(1);
    expect(roles.find((role) => role.id === created!.id)).toMatchObject({ name: "Gudang & Kirim", permissions: ["orders.view", "orders.edit"] });
  });

  it("refuses to edit the system Super Admin role", async () => {
    const { listRoles, saveRole } = await store();
    const system = (await listRoles()).find((role) => role.system);
    expect(system?.name).toBe("Super Admin");
    await expect(saveRole({ id: system!.id, name: "Diubah", permissions: [] })).rejects.toThrow(/Peran sistem/);
    expect((await listRoles()).find((role) => role.id === system!.id)?.name).toBe("Super Admin");
  });

  it("refuses a duplicate name and an unknown id", async () => {
    const { listRoles, saveRole } = await store();
    await saveRole({ name: "Gudang", permissions: [] });
    await saveRole({ name: "Kasir", permissions: [] });
    const kasir = (await listRoles()).find((role) => role.name === "Kasir");
    await expect(saveRole({ name: "gudang", permissions: [] })).rejects.toThrow(/sudah dipakai/);
    await expect(saveRole({ id: kasir!.id, name: "Gudang", permissions: [] })).rejects.toThrow(/sudah dipakai/);
    await expect(saveRole({ id: "tidak-ada", name: "Apa saja", permissions: [] })).rejects.toThrow(/tidak ditemukan/);
  });
});

describe("saveUser by updateId", () => {
  it("updates the existing row by id and never adds a second row", async () => {
    const { listRoles, listUsers, saveRole, saveUser } = await store();
    await saveRole({ name: "Kasir", permissions: [] });
    await saveRole({ name: "Gudang", permissions: [] });
    const kasir = (await listRoles()).find((role) => role.name === "Kasir")!;
    const gudang = (await listRoles()).find((role) => role.name === "Gudang")!;
    await saveUser({ email: "ana@example.com", roleId: kasir.id, active: true });
    const before = await listUsers();
    const ana = before.find((user) => user.email === "ana@example.com")!;
    await saveUser({ updateId: ana.id, email: ana.email, displayName: ana.displayName, roleId: gudang.id, active: true });
    const after = await listUsers();
    expect(after).toHaveLength(before.length);
    expect(after.find((user) => user.id === ana.id)?.roleId).toBe(gudang.id);
    await expect(saveUser({ updateId: "tidak-ada", email: "x@example.com", roleId: gudang.id })).rejects.toThrow(/tidak ditemukan/);
    expect(await listUsers()).toHaveLength(before.length);
  });
});
