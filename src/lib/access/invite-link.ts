import { createClient, type SupabaseClient, type User } from "@supabase/supabase-js";
import { AppError } from "@/lib/errors";
import { supabaseServiceKey, supabaseUrl } from "@/lib/env";
import { isExistingAuthUser, normalizeEmail } from "@/lib/access/invite-status";

export const INVITE_LINK_HAS_PASSWORD =
  "Pengguna ini sudah punya sandi. Jika lupa sandinya, minta dia memakai \"Lupa password\" di halaman Masuk.";
export const INVITE_LINK_FAILED = "Link undangan belum bisa dibuat. Coba lagi.";
export const INVITE_LINK_COPIED = "Link disalin. Berlaku 24 jam, kirim hanya ke orangnya langsung.";

export type InviteLinkType = "invite" | "recovery";
export type InviteLink = { link: string; type: InviteLinkType; createdAuthUser: boolean };

function serviceClient() {
  const url = supabaseUrl();
  const key = supabaseServiceKey();
  if (!url || !key) throw new AppError("Supabase Auth belum dikonfigurasi.");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

/**
 * The Supabase admin API does not expose whether a password is set. In this app a password is only
 * ever set through /atur-sandi, which first verifies the invite/recovery link and signs the person in,
 * so a recorded sign-in means a password was set (true for every account in production today).
 */
export function hasPasswordSet(user: Pick<User, "last_sign_in_at"> | null | undefined): boolean {
  return Boolean(user?.last_sign_in_at);
}

async function findAuthUser(client: SupabaseClient, email: string): Promise<User | null> {
  const perPage = 1000;
  for (let page = 1; page <= 100; page += 1) {
    const listed = await client.auth.admin.listUsers({ page, perPage });
    if (listed.error) throw new AppError(INVITE_LINK_FAILED, 502);
    const users = listed.data?.users ?? [];
    const match = users.find((user) => user.email?.trim().toLowerCase() === email);
    if (match) return match;
    const nextPage = "nextPage" in listed.data ? listed.data.nextPage : undefined;
    if (users.length === 0 || typeof nextPage !== "number" || nextPage <= page) return null;
  }
  return null;
}

/** App link that opens /atur-sandi directly. The token is only used when the password is submitted. */
export function appInviteLink(origin: string, hashedToken: string, type: InviteLinkType): string {
  const query = new URLSearchParams({ token_hash: hashedToken, type });
  return `${origin.replace(/\/$/, "")}/atur-sandi?${query.toString()}`;
}

async function generate(
  client: SupabaseClient,
  type: InviteLinkType,
  email: string,
  redirectTo: string,
): Promise<{ hashedToken: string; type: InviteLinkType } | { exists: true } | { failed: true }> {
  let result: Awaited<ReturnType<typeof client.auth.admin.generateLink>>;
  try {
    result = type === "invite"
      ? await client.auth.admin.generateLink({ type: "invite", email, options: { redirectTo } })
      : await client.auth.admin.generateLink({ type: "recovery", email, options: { redirectTo } });
  } catch {
    return { failed: true };
  }
  if (result.error) {
    if (type === "invite" && isExistingAuthUser(result.error)) return { exists: true };
    return { failed: true };
  }
  const hashedToken = result.data?.properties?.hashed_token;
  if (!hashedToken) return { failed: true };
  const verification = result.data?.properties?.verification_type;
  return { hashedToken, type: verification === "recovery" ? "recovery" : type };
}

/**
 * Create a one-time set-password link without sending any email.
 * - No Auth user yet: type invite, which creates the Auth user.
 * - Existing Auth user without a password: type invite, falling back to recovery if Supabase refuses.
 * - Existing Auth user with a password: refused.
 * Never logs or returns the Supabase action_link.
 */
export async function createInviteLink(email: string, origin: string): Promise<InviteLink> {
  const normalized = normalizeEmail(email);
  if (!normalized) throw new AppError("Email wajib diisi.");
  const client = serviceClient();
  const existing = await findAuthUser(client, normalized);
  if (hasPasswordSet(existing)) throw new AppError(INVITE_LINK_HAS_PASSWORD, 409);

  const redirectTo = `${origin.replace(/\/$/, "")}/masuk`;
  let generated = await generate(client, "invite", normalized, redirectTo);
  if ("exists" in generated) generated = await generate(client, "recovery", normalized, redirectTo);
  if (!("hashedToken" in generated)) throw new AppError(INVITE_LINK_FAILED, 502);
  return {
    link: appInviteLink(origin, generated.hashedToken, generated.type),
    type: generated.type,
    createdAuthUser: !existing,
  };
}
