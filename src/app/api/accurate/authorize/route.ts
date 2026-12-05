import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { isAllowedDatabaseId } from "@/lib/accurate/allowlist";
import { readAllowedDatabaseIds } from "@/lib/accurate/allowed-databases";
import { ACCURATE_DATABASE_COOKIE, ACCURATE_DATABASE_MAX_AGE, validDatabaseId } from "@/lib/accurate/database-id";
import { authorizeUrl } from "@/lib/accurate/client";
import { sessionCookieOptions } from "@/lib/auth/session";
import { fail, requirePermission } from "@/lib/http";

export async function GET(request: Request) {
  try {
    await requirePermission("settings.manage");
    const databaseId = validDatabaseId(new URL(request.url).searchParams.get("databaseId"));
    const state = crypto.randomUUID();
    const jar = await cookies();
    jar.set("acn_oauth_state", state, { ...sessionCookieOptions(), maxAge: 60 * 10 });
    if (databaseId && isAllowedDatabaseId(databaseId, await readAllowedDatabaseIds())) {
      jar.set(ACCURATE_DATABASE_COOKIE, databaseId, { ...sessionCookieOptions(request), maxAge: ACCURATE_DATABASE_MAX_AGE });
    }
    return NextResponse.redirect(authorizeUrl(state));
  } catch (error) {
    return fail(error);
  }
}
