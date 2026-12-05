import { readFileSync } from "node:fs";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";
import { collectAllowedDatabaseIds } from "@/lib/accurate/allowlist";
import { supabaseConfigured, supabaseServiceKey, supabaseUrl } from "@/lib/env";

/**
 * Read configured database ids without writing.
 * accurate_tokens has no database id column, so the connected id is app_settings.accurateDatabaseId.
 * This function never selects tokens.
 */
export async function readAllowedDatabaseIds(): Promise<string[]> {
  return collectAllowedDatabaseIds({
    settingsDatabaseId: await readSettingsDatabaseId(),
    envDatabaseId: process.env.ACCURATE_DATABASE_ID,
    allowedDatabaseIds: process.env.ACCURATE_ALLOWED_DATABASE_IDS,
  });
}

async function readSettingsDatabaseId(): Promise<string> {
  try {
    if (supabaseConfigured()) {
      const client = createClient(supabaseUrl(), supabaseServiceKey(), {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const { data, error } = await client.from("app_settings").select("data").eq("id", 1).maybeSingle();
      if (error || !data) return "";
      const json = (data as { data?: unknown }).data;
      const record = json && typeof json === "object" ? json as { accurateDatabaseId?: unknown } : {};
      return typeof record.accurateDatabaseId === "string" ? record.accurateDatabaseId : "";
    }
    const parsed = JSON.parse(readFileSync(path.join(process.cwd(), "data", "store-v2.json"), "utf8")) as {
      settings?: { accurateDatabaseId?: unknown };
    };
    const id = parsed.settings?.accurateDatabaseId;
    return typeof id === "string" ? id : "";
  } catch {
    return "";
  }
}
