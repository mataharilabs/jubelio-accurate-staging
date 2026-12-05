import { validDatabaseId } from "@/lib/accurate/database-id";

export type DatabaseAllowlistSources = {
  /** app_settings.accurateDatabaseId. accurate_tokens does not store a database id. */
  settingsDatabaseId?: string | null;
  /** ACCURATE_DATABASE_ID. Non-digits are ignored. */
  envDatabaseId?: string | null;
  /** ACCURATE_ALLOWED_DATABASE_IDS, comma-separated. */
  allowedDatabaseIds?: string | null;
};

/** Digits-only ids from settings and env. Empty means the integration URL must deny every database. */
export function collectAllowedDatabaseIds(sources: DatabaseAllowlistSources): string[] {
  const ids: string[] = [];
  const push = (value: string | null | undefined) => {
    const id = validDatabaseId(value);
    if (id && !ids.includes(id)) ids.push(id);
  };
  push(sources.settingsDatabaseId);
  push(sources.envDatabaseId);
  for (const part of (sources.allowedDatabaseIds ?? "").split(",")) push(part);
  return ids;
}

/** True only when the candidate is digits and the allowlist is non-empty and contains it. */
export function isAllowedDatabaseId(value: string | null | undefined, allowed: readonly string[]): boolean {
  const id = validDatabaseId(value);
  if (!id || allowed.length === 0) return false;
  return allowed.includes(id);
}
