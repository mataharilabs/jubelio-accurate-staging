/** Short-lived cookie that carries the Accurate Store database id through OAuth. */
export const ACCURATE_DATABASE_COOKIE = "acn_accurate_db";

/** Thirty minutes: enough to finish login and OAuth, then the preference expires. */
export const ACCURATE_DATABASE_MAX_AGE = 60 * 30;

const DIGITS = /^\d{1,32}$/;

/** Accurate database ids are numeric. Anything else is ignored. */
export function validDatabaseId(value: string | null | undefined): string | null {
  const text = (value ?? "").trim();
  if (!DIGITS.test(text)) return null;
  return text;
}

/** Query string for /integrasi/accurate. Keeps one digits-only databaseId and drops every other parameter. */
export function canonicalIntegrationSearch(params: URLSearchParams): string {
  if ([...params.keys()].length === 0) return "";
  const values = params.getAll("databaseId");
  const id = values.length === 1 ? validDatabaseId(values[0]) : null;
  return id ? `databaseId=${id}` : "";
}
