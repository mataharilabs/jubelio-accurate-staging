import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { isAllowedDatabaseId } from "@/lib/accurate/allowlist";
import { readAllowedDatabaseIds } from "@/lib/accurate/allowed-databases";
import { ACCURATE_DATABASE_COOKIE, ACCURATE_DATABASE_MAX_AGE, validDatabaseId } from "@/lib/accurate/database-id";
import { canManageAccurateSettings } from "@/lib/accurate/integration-access";
import { sessionCookieOptions } from "@/lib/auth/session";

function clearDatabaseCookie(jar: Awaited<ReturnType<typeof cookies>>, request: Request) {
  jar.set(ACCURATE_DATABASE_COOKIE, "", { ...sessionCookieOptions(request), maxAge: 0 });
}

/** Remembers an allowlisted database id, then opens Koneksi Accurate. Does not call Accurate or write the database. */
export async function GET(request: Request) {
  const back = new URL("/integrasi/accurate", request.url);
  if (!(await canManageAccurateSettings())) {
    return NextResponse.redirect(back);
  }
  const databaseId = validDatabaseId(new URL(request.url).searchParams.get("databaseId"));
  const allowed = databaseId ? isAllowedDatabaseId(databaseId, await readAllowedDatabaseIds()) : false;
  const jar = await cookies();
  if (!databaseId || !allowed) {
    clearDatabaseCookie(jar, request);
    return NextResponse.redirect(back);
  }
  jar.set(ACCURATE_DATABASE_COOKIE, databaseId, { ...sessionCookieOptions(request), maxAge: ACCURATE_DATABASE_MAX_AGE });
  const dest = new URL("/pengaturan/accurate", request.url);
  dest.searchParams.set("databaseId", databaseId);
  return NextResponse.redirect(dest);
}
