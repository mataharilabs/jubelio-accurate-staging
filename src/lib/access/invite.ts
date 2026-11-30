import { createClient } from "@supabase/supabase-js";
import { AppError } from "@/lib/errors";
import { supabaseServiceKey, supabaseUrl } from "@/lib/env";
import {
  INVITE_SAVE_MAIL_FAILED,
  authStatusFor,
  isExistingAuthUser,
  normalizeEmail,
  type AuthStatus,
  type InviteResult,
} from "@/lib/access/invite-status";

export class InviteMailError extends AppError {
  constructor() {
    super(INVITE_SAVE_MAIL_FAILED, 502);
    this.name = "InviteMailError";
  }
}

function serviceClient() {
  const url = supabaseUrl();
  const key = supabaseServiceKey();
  if (!url || !key) throw new AppError("Supabase Auth belum dikonfigurasi.");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

/** Invite a new Auth user, or send the same recovery mail as /api/auth/recover when the account already exists. */
export async function inviteOrRecover(email: string, redirectTo: string): Promise<InviteResult> {
  const normalized = normalizeEmail(email);
  if (!normalized) throw new AppError("Email wajib diisi.");
  const client = serviceClient();
  let invited: { error: { message?: string; status?: number; code?: string } | null };
  try {
    invited = await client.auth.admin.inviteUserByEmail(normalized, { redirectTo });
  } catch {
    throw new InviteMailError();
  }
  if (!invited.error) return "sent";
  if (!isExistingAuthUser(invited.error)) throw new InviteMailError();
  try {
    const recovered = await client.auth.resetPasswordForEmail(normalized, { redirectTo });
    if (recovered.error) throw new InviteMailError();
  } catch (error) {
    if (error instanceof InviteMailError) throw error;
    throw new InviteMailError();
  }
  return "recovered";
}

export async function authStatusByEmail(): Promise<Map<string, { status: AuthStatus; lastSignInAt: string | null }>> {
  const client = serviceClient();
  const found = new Map<string, { status: AuthStatus; lastSignInAt: string | null }>();
  const perPage = 1000;
  for (let page = 1; page <= 20; page += 1) {
    const listed = await client.auth.admin.listUsers({ page, perPage });
    if (listed.error) throw new AppError("Status akun belum bisa dimuat.");
    const users = listed.data?.users ?? [];
    for (const user of users) {
      const email = user.email?.trim().toLowerCase();
      if (!email) continue;
      found.set(email, { status: authStatusFor(user), lastSignInAt: user.last_sign_in_at ?? null });
    }
    const nextPage = "nextPage" in listed.data ? listed.data.nextPage : undefined;
    // A host may cap the page below `perPage` and still send `nextPage`.
    if (users.length === 0 || nextPage === null || (nextPage == null && users.length < perPage)) break;
  }
  return found;
}
