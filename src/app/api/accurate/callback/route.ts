import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { isAllowedDatabaseId } from "@/lib/accurate/allowlist";
import { readAllowedDatabaseIds } from "@/lib/accurate/allowed-databases";
import { ACCURATE_DATABASE_COOKIE, validDatabaseId } from "@/lib/accurate/database-id";
import { exchangeCode } from "@/lib/accurate/client";
import { getStore } from "@/lib/db";
import { appUrl } from "@/lib/env";
import { fail, requirePermission } from "@/lib/http";

export async function GET(request: Request) {
  try {
    await requirePermission("settings.manage");
    const url = new URL(request.url);
    const code = url.searchParams.get("code");
    const state = url.searchParams.get("state");
    const jar = await cookies();
    const expected = jar.get("acn_oauth_state")?.value;
    const candidate = validDatabaseId(jar.get(ACCURATE_DATABASE_COOKIE)?.value);
    const preferred = candidate && isAllowedDatabaseId(candidate, await readAllowedDatabaseIds()) ? candidate : null;
    jar.set("acn_oauth_state", "", { path: "/", maxAge: 0 });
    if (candidate && !preferred) jar.set(ACCURATE_DATABASE_COOKIE, "", { path: "/", maxAge: 0 });
    const back = new URL("/pengaturan", appUrl());
    if (preferred) back.searchParams.set("databaseId", preferred);
    if (!code || !state || state !== expected) {
      back.searchParams.set("accurate", "gagal");
      return NextResponse.redirect(back);
    }
    const tokens = await exchangeCode(code);
    await (await getStore()).saveTokens(tokens);
    back.searchParams.set("accurate", "terhubung");
    return NextResponse.redirect(back);
  } catch (error) {
    return fail(error);
  }
}
