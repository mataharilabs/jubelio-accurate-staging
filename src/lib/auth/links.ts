import { appUrl } from "@/lib/env";

const OTP_TYPES = ["invite", "recovery", "signup", "magiclink", "email"] as const;
export type OtpType = (typeof OTP_TYPES)[number];

export type AuthLink =
  | { kind: "code"; code: string }
  | { kind: "otp"; tokenHash: string; type: OtpType }
  | { kind: "session"; accessToken: string; refreshToken: string };

function params(value: string): URLSearchParams {
  const trimmed = value.replace(/^[?#]/, "");
  return new URLSearchParams(trimmed);
}

function otpType(value: string | null): OtpType | null {
  const type = (value ?? "").toLowerCase();
  return (OTP_TYPES as readonly string[]).includes(type) ? (type as OtpType) : null;
}

/** Invite and recovery links arrive as a PKCE code, a token_hash, or a hash fragment. */
export function parseAuthLink(search: string, hash = ""): AuthLink | null {
  const query = params(search);
  const fragment = params(hash);
  const code = query.get("code")?.trim();
  if (code) return { kind: "code", code };
  const tokenHash = (query.get("token_hash") || fragment.get("token_hash"))?.trim();
  const type = otpType(query.get("type") || fragment.get("type"));
  if (tokenHash && type) return { kind: "otp", tokenHash, type };
  const accessToken = fragment.get("access_token")?.trim();
  const refreshToken = fragment.get("refresh_token")?.trim();
  if (accessToken && refreshToken) return { kind: "session", accessToken, refreshToken };
  return null;
}

export function authLinkError(search: string, hash = ""): string | null {
  const query = params(search);
  const fragment = params(hash);
  const code = (query.get("error_code") || fragment.get("error_code") || query.get("error") || fragment.get("error") || "").toLowerCase();
  if (!code) return null;
  if (code.includes("expired") || code === "otp_expired") {
    return "Tautan sudah kedaluwarsa. Minta undangan atau pemulihan sandi yang baru.";
  }
  return "Tautan tidak berlaku. Minta undangan atau pemulihan sandi yang baru.";
}

/** Path to open when /masuk receives an invite or recovery callback. Keeps the query and hash. */
export function setPasswordPath(search: string, hash = ""): string | null {
  if (!parseAuthLink(search, hash) && !authLinkError(search, hash)) return null;
  return `/atur-sandi${search}${hash}`;
}

type ParsedHost = { hostname: string; port: string | null };

/** Hostname plus an optional numeric port. Rejects userinfo, paths, and whitespace. */
function parseHost(raw: string | null | undefined): ParsedHost | null {
  const host = raw?.split(",")[0]?.trim() ?? "";
  if (!host || /[\s@/?#\\]/.test(host)) return null;
  let hostname = host;
  let port: string | null = null;
  if (host.startsWith("[")) {
    const end = host.indexOf("]");
    if (end <= 1) return null;
    hostname = host.slice(1, end);
    const rest = host.slice(end + 1);
    if (rest) {
      if (!rest.startsWith(":")) return null;
      port = rest.slice(1);
    }
  } else {
    const colon = host.lastIndexOf(":");
    if (colon >= 0) {
      hostname = host.slice(0, colon);
      port = host.slice(colon + 1);
    }
  }
  if (!hostname || /[\s@/?#\\:]/.test(hostname)) return null;
  if (port != null && !/^\d+$/.test(port)) return null;
  return { hostname: hostname.toLowerCase(), port };
}

function hostnameOf(value: string | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  if (!trimmed) return null;
  try {
    const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const url = new URL(withScheme);
    if (url.username || url.password) return null;
    return url.hostname.toLowerCase() || null;
  } catch {
    return null;
  }
}

function allowedHosts(): Set<string> {
  const hosts = new Set<string>(["localhost", "127.0.0.1"]);
  for (const value of [appUrl(), process.env.VERCEL_URL, process.env.VERCEL_BRANCH_URL, process.env.VERCEL_PROJECT_PRODUCTION_URL]) {
    const hostname = hostnameOf(value);
    if (hostname) hosts.add(hostname);
  }
  return hosts;
}

/**
 * Origin for invite and recovery redirects.
 * A request host is used only when it is a clean hostname on the allow-list:
 * NEXT_PUBLIC_APP_URL, localhost, or this deployment's VERCEL_URL / VERCEL_BRANCH_URL / VERCEL_PROJECT_PRODUCTION_URL.
 * Anything else, including a generic *.vercel.app host, falls back to NEXT_PUBLIC_APP_URL.
 */
export function requestOrigin(request: Request): string {
  const fallback = appUrl();
  const forwarded = request.headers.get("x-forwarded-host");
  const candidate = forwarded != null && forwarded.trim() !== "" ? forwarded : request.headers.get("host");
  const parsed = parseHost(candidate);
  if (!parsed || !allowedHosts().has(parsed.hostname)) return fallback;
  const local = parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
  const forwardedProto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  const proto = local && (forwardedProto === "http" || forwardedProto === "https")
    ? forwardedProto
    : local
      ? "http"
      : "https";
  const defaultPort = proto === "https" ? "443" : "80";
  const port = parsed.port && parsed.port !== defaultPort ? `:${parsed.port}` : "";
  return `${proto}://${parsed.hostname}${port}`;
}
