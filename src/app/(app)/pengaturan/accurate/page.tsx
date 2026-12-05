import { cookies } from "next/headers";
import { AccurateView } from "@/components/settings-views";
import { isAllowedDatabaseId } from "@/lib/accurate/allowlist";
import { readAllowedDatabaseIds } from "@/lib/accurate/allowed-databases";
import { ACCURATE_DATABASE_COOKIE, validDatabaseId } from "@/lib/accurate/database-id";

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ databaseId?: string | string[] }>;
}) {
  const params = await searchParams;
  const raw = Array.isArray(params.databaseId) ? params.databaseId[0] : params.databaseId;
  const fromQuery = validDatabaseId(raw);
  const jar = await cookies();
  const fromCookie = validDatabaseId(jar.get(ACCURATE_DATABASE_COOKIE)?.value);
  const allowed = await readAllowedDatabaseIds();
  const preferred = (fromQuery && isAllowedDatabaseId(fromQuery, allowed) ? fromQuery : "")
    || (fromCookie && isAllowedDatabaseId(fromCookie, allowed) ? fromCookie : "");
  return <AccurateView preferredDatabaseId={preferred} />;
}
