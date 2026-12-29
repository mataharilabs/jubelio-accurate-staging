"use client";

import { useEffect, useState } from "react";
import { ActionButton, reported, reportedOk, TableShell, toastBad, toastOk } from "@/components/ui/feedback";
import { Pager, usePageSize } from "@/components/ui/pager";
import { api } from "@/lib/api-client";
import { authStatusLabel, canResendInvite, inviteToast, normalizeEmail, type AuthStatus, type InviteResult } from "@/lib/access/invite-status";
import { PERMISSIONS } from "@/lib/auth/permissions";

type Role = { id: string; name: string; permissions: string[]; system: boolean };
type User = { id: string; email: string; displayName: string; roleId: string; active: boolean; authStatus?: AuthStatus };
type Audit = { id: string; at: string; actorEmail: string; action: string; entity: string; entityId: string | null };

function akunClass(status: AuthStatus): string {
  if (status === "signed_in") return "p-ok";
  if (status === "invited") return "p-info";
  if (status === "account") return "p-warn";
  return "p-gray";
}

export function UsersView() {
  const [roles, setRoles] = useState<Role[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [email, setEmail] = useState("");
  const [roleId, setRoleId] = useState("");
  const [roleName, setRoleName] = useState("");
  const [perms, setPerms] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [me, setMe] = useState<{ email: string; permissions: string[] } | null>(null);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [editingRoleId, setEditingRoleId] = useState<string | null>(null);
  const [manualLink, setManualLink] = useState<{ email: string; link: string } | null>(null);
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize, pageReady] = usePageSize("users", 25);
  const [total, setTotal] = useState(0);

  function load(nextPage = page, nextSize = pageSize) {
    setLoading(true);
    api<{ users: User[]; roles: Role[]; total: number; page: number }>(`/api/users?page=${nextPage}&pageSize=${nextSize}`).then((result) => {
      setUsers(result.users);
      setRoles(result.roles);
      setTotal(result.total ?? result.users.length);
      setPage(result.page ?? nextPage);
      if (!roleId && result.roles[0]) setRoleId(result.roles[0].id);
    }).catch((err: Error) => setError(reported(err, "Gagal memuat pengguna."))).finally(() => setLoading(false));
  }
  useEffect(() => { if (pageReady) load(0, pageSize); }, [pageReady]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    api<{ email: string; permissions?: string[] }>("/api/auth/me")
      .then((result) => setMe({ email: result.email, permissions: result.permissions ?? [] }))
      .catch(() => setMe({ email: "", permissions: [] }));
  }, []);
  const canManageUsers = me?.permissions.includes("users.manage") ?? false;
  const canManageRoles = me?.permissions.includes("roles.manage") ?? false;

  function addUser() {
    const address = normalizeEmail(email);
    return api<{ invite?: InviteResult }>("/api/users", { method: "POST", body: JSON.stringify({ email: address, roleId, active: true }) }).then((result) => {
      setEmail("");
      setError(null);
      reportedOk(result.invite ? inviteToast(result.invite, address, "save") : "Pengguna disimpan.");
      load();
    }).catch((err: Error) => {
      setError(reported(err, "Gagal menyimpan pengguna."));
      load();
    });
  }

  function resendInvite(user: User) {
    return api<{ invite: InviteResult }>("/api/users", { method: "POST", body: JSON.stringify({ email: user.email, invite: true }) }).then((result) => {
      setError(null);
      reportedOk(inviteToast(result.invite, user.email, "resend"));
      load();
    }).catch((err: Error) => setError(reported(err, "Gagal mengirim undangan.")));
  }

  async function copyText(text: string): Promise<boolean> {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {
      // fall through to the legacy copy
    }
    try {
      const area = document.createElement("textarea");
      area.value = text;
      area.setAttribute("readonly", "");
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(area);
      return ok;
    } catch {
      return false;
    }
  }

  function copyInviteLink(user: User) {
    return api<{ link: string }>("/api/users/invite-link", { method: "POST", body: JSON.stringify({ email: user.email }) }).then(async (result) => {
      setError(null);
      if (await copyText(result.link)) {
        toastOk("Link disalin. Berlaku 24 jam, kirim hanya ke orangnya langsung.");
        setManualLink(null);
      } else {
        setManualLink({ email: user.email, link: result.link });
        toastBad("Browser tidak mengizinkan menyalin otomatis. Salin link dari kotak di bawah.");
      }
      load();
    }).catch((err: Error) => setError(reported(err, "Gagal membuat link undangan.")));
  }

  function changeRole(user: User, nextRoleId: string) {
    if (!nextRoleId || nextRoleId === user.roleId) return Promise.resolve();
    const nextName = roles.find((role) => role.id === nextRoleId)?.name ?? "";
    setSavingId(user.id);
    return api("/api/users", { method: "POST", body: JSON.stringify({ id: user.id, email: user.email, roleId: nextRoleId, active: user.active }) }).then(() => {
      setError(null);
      reportedOk(`Peran ${user.email} diubah menjadi ${nextName}.`);
      load();
    }).catch((err: Error) => {
      setError(reported(err, "Gagal mengubah peran pengguna."));
      load();
    }).finally(() => setSavingId(null));
  }

  function startEditRole(role: Role) {
    setEditingRoleId(role.id);
    setRoleName(role.name);
    setPerms([...role.permissions]);
    setError(null);
  }

  function cancelEditRole() {
    setEditingRoleId(null);
    setRoleName("");
    setPerms([]);
  }

  function saveRoleForm() {
    const editing = editingRoleId;
    const body = editing ? { id: editing, name: roleName, permissions: perms } : { name: roleName, permissions: perms };
    return api("/api/users", { method: "PUT", body: JSON.stringify(body) }).then(() => {
      setRoleName("");
      setPerms([]);
      setEditingRoleId(null);
      setError(null);
      reportedOk(editing ? "Peran diperbarui." : "Peran ditambahkan.");
      load();
    }).catch((err: Error) => setError(reported(err, editing ? "Gagal menyimpan peran." : "Gagal menambah peran.")));
  }

  function setActive(user: User) {
    return api("/api/users", { method: "POST", body: JSON.stringify({ id: user.id, email: user.email, roleId: user.roleId, active: !user.active }) }).then(() => {
      setError(null);
      reportedOk(user.active ? "Pengguna dinonaktifkan." : "Pengguna diaktifkan.");
      load();
    }).catch((err: Error) => setError(reported(err, "Gagal mengubah pengguna.")));
  }

  return (
    <div className="grid g2">
      {error ? <div className="warnbox">{error}</div> : null}
      <div className="card">
        <h3>Pengguna</h3>
        <p className="small mut">Satu peran per pengguna. Menambah pengguna membuat akun login dan mengirim undangan supaya mereka mengatur sandi sendiri.</p>
        <div className="filters">
          <input placeholder="email" value={email} onChange={(event) => setEmail(event.target.value)} />
          <select value={roleId} onChange={(event) => setRoleId(event.target.value)}>{roles.map((role) => <option key={role.id} value={role.id}>{role.name}</option>)}</select>
          <ActionButton className="btn pri" onClick={addUser}>Tambah</ActionButton>
        </div>
        {manualLink ? (
          <div className="note mt">
            <div className="small">Link undangan untuk <b>{manualLink.email}</b>. Berlaku 24 jam, kirim hanya ke orangnya langsung.</div>
            <div className="actions mt">
              <input readOnly value={manualLink.link} aria-label={`Link undangan ${manualLink.email}`} style={{ flex: 1, minWidth: 240 }} onFocus={(event) => event.currentTarget.select()} />
              <button type="button" className="btn sm" onClick={() => setManualLink(null)}>Tutup</button>
            </div>
          </div>
        ) : null}
        <TableShell loading={loading}>
        <table className="cards mt"><thead><tr><th>Nama</th><th>Email</th><th>Peran</th><th>Status</th><th>Akun</th><th></th></tr></thead><tbody>
          {users.map((user) => (
            <tr key={user.id}>
              <td data-label="Nama">{user.displayName || "—"}</td>
              <td data-label="Email">{user.email}</td>
              <td data-label="Peran">
                {canManageUsers ? (
                  <select
                    aria-label={`Peran ${user.email}`}
                    value={user.roleId}
                    disabled={savingId === user.id}
                    onChange={(event) => { void changeRole(user, event.target.value); }}
                  >
                    {roles.some((role) => role.id === user.roleId) ? null : <option value={user.roleId}>—</option>}
                    {roles.map((role) => <option key={role.id} value={role.id}>{role.name}</option>)}
                  </select>
                ) : <span className="pill p-pur">{roles.find((role) => role.id === user.roleId)?.name}</span>}
              </td>
              <td data-label="Status">{user.active ? <span className="pill p-ok">Aktif</span> : <span className="pill p-gray">Nonaktif</span>}</td>
              <td data-label="Akun">{user.authStatus ? <span className={`pill ${akunClass(user.authStatus)}`}>{authStatusLabel(user.authStatus)}</span> : <span className="mut">—</span>}</td>
              <td>
                <div className="actions">
                  {canResendInvite(user.authStatus) ? <ActionButton className="btn sm" onClick={() => resendInvite(user)}>Kirim ulang undangan</ActionButton> : null}
                  {canManageUsers && canResendInvite(user.authStatus) ? <ActionButton className="btn sm" onClick={() => copyInviteLink(user)}>Salin link undangan</ActionButton> : null}
                  <ActionButton className="btn sm" onClick={() => setActive(user)}>{user.active ? "Nonaktifkan" : "Aktifkan"}</ActionButton>
                </div>
              </td>
            </tr>
          ))}
        </tbody></table>
        <Pager page={page} pageSize={pageSize} total={total} shown={users.length} onPage={(next) => { setPage(next); load(next); }} onPageSize={(next) => { setPageSize(next); setPage(0); load(0, next); }} />
        </TableShell>
      </div>
      {canManageRoles ? <div className="card">
        <h3>{editingRoleId ? "Ubah peran" : "Peran"}</h3>
        {editingRoleId ? <p className="small mut">Mengubah nama atau hak akses peran <b>{roles.find((role) => role.id === editingRoleId)?.name}</b>. Perubahan langsung berlaku untuk semua pengguna dengan peran ini.</p> : null}
        <input placeholder="Nama peran" value={roleName} onChange={(event) => setRoleName(event.target.value)} />
        <div className="mt" style={{ display: "grid", gap: 4 }}>
          {PERMISSIONS.map((permission) => (
            <label key={permission} className="small"><input type="checkbox" checked={perms.includes(permission)} onChange={() => setPerms((current) => current.includes(permission) ? current.filter((item) => item !== permission) : [...current, permission])} /> {permission}</label>
          ))}
        </div>
        <div className="actions mt">
          <ActionButton className="btn" onClick={saveRoleForm}>{editingRoleId ? "Simpan perubahan" : "Tambah peran"}</ActionButton>
          {editingRoleId ? <button type="button" className="btn ghost" onClick={cancelEditRole}>Batal</button> : null}
        </div>
      </div> : null}
      <div className="card" style={{ gridColumn: "1 / -1" }}>
        <h3>Hak akses per peran</h3>
        <div className="tscroll"><table className="small"><thead><tr><th>Akses</th>{roles.map((role) => <th key={role.id} className="c">{role.name}</th>)}</tr></thead>
          {canManageRoles ? <tbody><tr><td className="mut">Aksi</td>{roles.map((role) => <td key={role.id} className="c">{role.system ? <span className="mut small" title="Peran sistem tidak bisa diubah">Sistem</span> : <button type="button" className="btn sm" onClick={() => startEditRole(role)}>Ubah</button>}</td>)}</tr></tbody> : null}<tbody>
          {PERMISSIONS.map((permission) => <tr key={permission}><td>{permission}</td>{roles.map((role) => <td key={role.id} className="c">{role.permissions.includes(permission) ? <span className="up">✓</span> : <span className="mut">—</span>}</td>)}</tr>)}
        </tbody></table></div>
      </div>
    </div>
  );
}

export function AuditView() {
  const [entries, setEntries] = useState<Audit[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize, pageReady] = usePageSize("audit", 25);
  const [total, setTotal] = useState(0);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [actor, setActor] = useState("");
  function load(nextPage = page, nextSize = pageSize) {
    setLoading(true);
    const params = new URLSearchParams({ page: String(nextPage), pageSize: String(nextSize) });
    if (from) params.set("from", from);
    if (to) params.set("to", to);
    if (actor) params.set("actor", actor);
    api<{ entries: Audit[]; total: number; page: number }>(`/api/audit?${params}`).then((result) => {
      setEntries(result.entries);
      setTotal(result.total ?? result.entries.length);
      setPage(result.page ?? nextPage);
    }).catch((err: Error) => setError(reported(err, "Gagal memuat jejak audit."))).finally(() => setLoading(false));
  }
  useEffect(() => { if (pageReady) load(0, pageSize); }, [pageReady]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="card">
      <h3>Jejak audit</h3>
      {error ? <div className="warnbox">{error}</div> : null}
      <div className="filterbar">
        <div className="f"><label>Dari</label><input type="date" value={from} onChange={(event) => setFrom(event.target.value)} /></div>
        <div className="f"><label>Sampai</label><input type="date" value={to} onChange={(event) => setTo(event.target.value)} /></div>
        <div className="f"><label>Pelaku</label><input value={actor} placeholder="Email" onChange={(event) => setActor(event.target.value)} /></div>
        <div className="f"><label>&nbsp;</label><button type="button" className="btn" onClick={() => { setPage(0); load(0); }}>Cari</button></div>
      </div>
      <TableShell loading={loading} className="tbl"><table className="cards"><thead><tr><th>Waktu</th><th>Siapa</th><th>Aksi</th><th>Objek</th></tr></thead><tbody>
        {entries.map((entry) => <tr key={entry.id}><td data-label="Waktu">{entry.at.slice(0, 19).replace("T", " ")}</td><td data-label="Siapa">{entry.actorEmail}</td><td data-label="Aksi">{entry.action}</td><td data-label="Objek">{entry.entity} {entry.entityId ?? ""}</td></tr>)}
      </tbody></table>
      <Pager page={page} pageSize={pageSize} total={total} shown={entries.length} onPage={(next) => { setPage(next); load(next); }} onPageSize={(next) => { setPageSize(next); setPage(0); load(0, next); }} />
      </TableShell>
    </div>
  );
}
