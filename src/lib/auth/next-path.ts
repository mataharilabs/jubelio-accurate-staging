/**
 * Same-origin path for the `next` query on /masuk.
 * Accepts a relative path that starts with a single slash.
 * Rejects protocol-relative URLs (`//host`), schemes, backslashes, and /masuk itself.
 */
export function safeNextPath(value: string | null | undefined): string | null {
  if (value == null) return null;
  const raw = value.trim();
  if (!raw.startsWith("/") || raw.startsWith("//")) return null;
  if (raw.includes("\\") || /[\u0000-\u001F\u007F\s]/.test(raw)) return null;
  let url: URL;
  try {
    url = new URL(raw, "https://app.local");
  } catch {
    return null;
  }
  if (url.origin !== "https://app.local") return null;
  if (url.username || url.password) return null;
  let decodedPath = url.pathname;
  try {
    decodedPath = decodeURIComponent(url.pathname);
  } catch {
    return null;
  }
  if (!decodedPath.startsWith("/") || decodedPath.startsWith("//") || decodedPath.includes("\\") || decodedPath.includes("//")) return null;
  let decodedSearch = url.search;
  let decodedHash = url.hash;
  try {
    decodedSearch = decodeURIComponent(url.search);
    decodedHash = decodeURIComponent(url.hash);
  } catch {
    return null;
  }
  if (/[\u0000-\u001F\u007F]/.test(decodedPath) || /[\u0000-\u001F\u007F]/.test(decodedSearch) || /[\u0000-\u001F\u007F]/.test(decodedHash)) return null;
  if (url.pathname === "/masuk" || url.pathname.startsWith("/masuk/")) return null;
  return `${url.pathname}${url.search}${url.hash}`;
}

/** Login URL that returns to a safe relative path. Falls back to /masuk when the path is rejected. */
export function loginHref(nextPath: string): string {
  const safe = safeNextPath(nextPath);
  return safe ? `/masuk?next=${encodeURIComponent(safe)}` : "/masuk";
}
