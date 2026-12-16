export type InviteResult = "sent" | "recovered";

/** Auth account state for a row on Pengguna. Derived server-side; never a raw Auth payload. */
export type AuthStatus = "none" | "invited" | "signed_in" | "account";

export const INVITE_SAVE_MAIL_FAILED = "Pengguna disimpan, tetapi undangan belum terkirim. Coba kirim ulang.";
export const INVITE_RESEND_MAIL_FAILED = "Undangan belum terkirim. Coba kirim ulang.";

/** Supabase refused to send because the hourly email limit was reached (HTTP 429). */
export const INVITE_RATE_LIMITED =
  "Batas kirim email per jam dari Supabase tercapai. Pengguna sudah tersimpan; coba Kirim ulang undangan sekitar 1 jam lagi.";

/**
 * Auth refused to send mail because of the email rate limit.
 * Match the code, the HTTP status, or the message.
 */
export function isEmailRateLimited(error: { message?: string; status?: number; code?: string } | null | undefined): boolean {
  if (!error) return false;
  const code = String(error.code ?? "").toLowerCase();
  if (code === "over_email_send_rate_limit" || code === "over_request_rate_limit") return true;
  if (error.status === 429) return true;
  return /rate limit/i.test(error.message ?? "");
}

export type AuthPresence = {
  last_sign_in_at?: string | null;
  invited_at?: string | null;
  confirmation_sent_at?: string | null;
  recovery_sent_at?: string | null;
};

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * Auth admin says this email is already registered.
 * Match the code and the message; a bare HTTP 422 is not enough.
 */
export function isExistingAuthUser(error: { message?: string; status?: number; code?: string } | null | undefined): boolean {
  if (!error) return false;
  const code = String(error.code ?? "").toLowerCase();
  if (code === "email_exists" || code === "user_already_exists") return true;
  const message = error.message ?? "";
  return /already been registered|user already registered|already registered|email_exists|user already exists/i.test(message);
}

/** No Auth user → none. Signed in wins over an earlier invite. Confirmed-but-never-invited → account. */
export function authStatusFor(user: AuthPresence | null | undefined): AuthStatus {
  if (!user) return "none";
  if (user.last_sign_in_at) return "signed_in";
  if (user.invited_at || user.confirmation_sent_at || user.recovery_sent_at) return "invited";
  return "account";
}

/** Resend only when Auth status is known and the person has not signed in yet. */
export function canResendInvite(status: AuthStatus | undefined): boolean {
  return status === "none" || status === "invited" || status === "account";
}

export function authStatusLabel(status: AuthStatus): string {
  switch (status) {
    case "signed_in":
      return "Sudah login";
    case "invited":
      return "Undangan terkirim";
    case "account":
      return "Punya akun";
    default:
      return "Belum punya akun";
  }
}

export function inviteToast(kind: InviteResult, email: string, source: "save" | "resend"): string {
  if (kind === "recovered") return `Pengguna sudah punya akun. Tautan atur sandi dikirim ke ${email}.`;
  if (source === "resend") return `Undangan dikirim ulang ke ${email}.`;
  return `Pengguna disimpan. Undangan masuk dikirim ke ${email}.`;
}
