import { createClient } from "@supabase/supabase-js";
import { AppError } from "@/lib/errors";
import { supabaseServiceKey, supabaseUrl } from "@/lib/env";
import {
  INVITE_RATE_LIMITED,
  INVITE_SAVE_MAIL_FAILED,
  isEmailRateLimited,
  authStatusFor,
  isExistingAuthUser,
  normalizeEmail,
  type AuthStatus,
  type InviteResult,
} from "@/lib/access/invite-status";

/** Supabase email rate limit (429). The route passes this message through instead of the generic one. */
export class InviteRateLimitError extends AppError {
  constructor() {
    super(INVITE_RATE_LIMITED, 429);
    this.name = "InviteRateLimitError";
  }
}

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
  } catch (error) {
    if (isEmailRateLimited(error as { message?: string; status?: number; code?: string })) throw new InviteRateLimitError();
    throw new InviteMailError();
  }
  if (!invited.error) return "sent";
  if (isEmailRateLimited(invited.error)) throw new InviteRateLimitError();
  if (!isExistingAuthUser(invited.error)) throw new InviteMailError();
  try {
    const recovered = await client.auth.resetPasswordForEmail(normalized, { redirectTo });
    if (recovered.error) {
      if (isEmailRateLimited(recovered.error)) throw new InviteRateLimitError();
      throw new InviteMailError();
    }
  } catch (error) {
    if (error instanceof InviteRateLimitError || error instanceof InviteMailError) throw error;
    if (isEmailRateLimited(error as { message?: string; status?: number; code?: string })) throw new InviteRateLimitError();
    throw new InviteMailError();
  }
  return "recovered";
}

export type AuthStatusLookup = {
  statuses: Map<string, { status: AuthStatus; lastSignInAt: string | null }>;
  /** False when a later page was not read. Missing emails are then unknown, not "no account". */
  complete: boolean;
};

export async function authStatusByEmail(): Promise<AuthStatusLookup> {
  const client = serviceClient();
  const statuses = new Map<string, { status: AuthStatus; lastSignInAt: string | null }>();
  const perPage = 1000;
  let page = 1;
  for (;;) {
    let listed: Awaited<ReturnType<typeof client.auth.admin.listUsers>>;
    try {
      listed = await client.auth.admin.listUsers({ page, perPage });
    } catch {
      return { statuses, complete: false };
    }
    if (listed.error) return { statuses, complete: false };
    const users = listed.data?.users ?? [];
    for (const user of users) {
      const email = user.email?.trim().toLowerCase();
      if (!email) continue;
      statuses.set(email, { status: authStatusFor(user), lastSignInAt: user.last_sign_in_at ?? null });
    }
    const nextPage = "nextPage" in listed.data ? listed.data.nextPage : undefined;
    if (users.length === 0 || nextPage === null || (nextPage == null && users.length < perPage)) {
      return { statuses, complete: true };
    }
    if (typeof nextPage !== "number" || nextPage <= page || nextPage > 100) return { statuses, complete: false };
    page = nextPage;
  }
}
