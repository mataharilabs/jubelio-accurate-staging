import { readFileSync } from "node:fs";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";
import type { DataStore } from "@/lib/db/store";
import { SupabaseStore } from "@/lib/db/supabase-store";
import { eachPage, mapInChunks } from "@/lib/db/supabase-paging";
import { prepareAutoBundles, type AutoBundleDraft } from "@/lib/domain/bundle-weight";
import { supabaseConfigured, supabaseServiceKey, supabaseUrl } from "@/lib/env";
import type { BundleRecord } from "@/lib/jubelio/adapter";
import { draftFromBundleRecord } from "@/lib/jubelio/bundle-catalog";
import { catalogSkusOnWebOrders, webOrderLinesFromVersions, type WebOrderLineRef } from "@/lib/jubelio/bundle-scope";
import { listBundleCatalog, saveBundles } from "@/lib/jubelio/jobs";

/**
 * Supabase calls go straight to the database, so a name sync does not run the
 * sample-data seed inside getStore. The local demo store is the cached one,
 * otherwise a second instance would miss rows it just wrote.
 */
async function openStore(): Promise<DataStore> {
  if (!supabaseConfigured()) {
    const { getStore } = await import("@/lib/db");
    return getStore();
  }
  return new SupabaseStore();
}

const PRODUCTS_FILE = path.join(process.cwd(), "data", "products.json");

async function skuByItemId(): Promise<Map<number, string>> {
  const map = new Map<number, string>();
  const put = (id: unknown, sku: unknown) => {
    const itemId = typeof id === "number" ? id : Number(id);
    const code = typeof sku === "string" ? sku.trim() : "";
    if (!Number.isInteger(itemId) || itemId <= 0 || !code || map.has(itemId)) return;
    map.set(itemId, code);
  };
  if (!supabaseConfigured()) {
    try {
      const parsed = JSON.parse(readFileSync(PRODUCTS_FILE, "utf8")) as { products?: Array<{ sku?: string; jubelioItemId?: number | null }> };
      for (const row of parsed.products ?? []) put(row.jubelioItemId, row.sku);
    } catch {
      // A missing local product file just means there is no item-id fallback.
    }
    return map;
  }
  try {
    const sb = createClient(supabaseUrl(), supabaseServiceKey(), { auth: { persistSession: false, autoRefreshToken: false } });
    const rows = await eachPage(async (from, to) => {
      const { data, error } = await sb.from("products").select("sku, jubelio_item_id").not("jubelio_item_id", "is", null).order("sku").range(from, to);
      if (error) return [];
      return data ?? [];
    });
    for (const row of rows) put(row.jubelio_item_id, row.sku);
  } catch {
    // The catalog item_code is enough when the product master cannot be read.
  }
  return map;
}

function draftsFromCatalog(records: readonly BundleRecord[], skuById: ReadonlyMap<number, string>): AutoBundleDraft[] {
  const drafts: AutoBundleDraft[] = [];
  for (const record of records) {
    const draft = draftFromBundleRecord(record, record.item_code?.trim() || skuById.get(record.item_id) || "");
    if (draft) drafts.push(draft);
  }
  return drafts;
}

async function webOrderBundleEvidence(): Promise<WebOrderLineRef[]> {
  if (!supabaseConfigured()) {
    try {
      const parsed = JSON.parse(readFileSync(path.join(process.cwd(), "data", "store-v2.json"), "utf8")) as {
        versions?: Array<{ isCurrent?: boolean; lines?: WebOrderLineRef[] }>;
      };
      return webOrderLinesFromVersions(parsed.versions ?? []);
    } catch {
      // A missing local demo file is an empty order list, not a failed read.
      return [];
    }
  }
  const sb = createClient(supabaseUrl(), supabaseServiceKey(), { auth: { persistSession: false, autoRefreshToken: false } });
  const versions = await eachPage(async (from, to) => {
    const { data, error } = await sb.from("order_versions").select("id").eq("is_current", true).order("id").range(from, to);
    if (error) throw new Error(error.message || "Gagal membaca versi pesanan.");
    return data ?? [];
  });
  const ids = versions.map((row) => String(row.id ?? "")).filter(Boolean);
  return mapInChunks(ids, async (slice) => eachPage(async (from, to) => {
    const { data, error } = await sb.from("order_lines").select("sku, bundle_key").in("version_id", slice).order("id").range(from, to);
    if (error) throw new Error(error.message || "Gagal membaca baris pesanan.");
    return (data ?? []).map((row) => ({ sku: String(row.sku ?? ""), bundleKey: row.bundle_key == null ? null : String(row.bundle_key) }));
  }));
}

/** Save the Jubelio component list, then insert bobot only when that paket has no rows yet. */
export async function rememberBundle(record: BundleRecord): Promise<string[]> {
  if (!record.item_id) return [];
  await saveBundles([record]);
  const draft = draftFromBundleRecord(record);
  if (!draft) return [];
  return (await openStore()).ensureAutoBundles([draft]);
}

/**
 * One-click fill for paket already stored from Jubelio that still have no bobot.
 * Does not update an existing paket and does not rewrite orders.
 */
export async function createMissingBundleWeights(): Promise<string[]> {
  const [records, skuById, lines] = await Promise.all([listBundleCatalog(), skuByItemId(), webOrderBundleEvidence()]);
  const catalogSkus = records.map((record) => record.item_code?.trim() || skuById.get(record.item_id) || "");
  const allowed = catalogSkusOnWebOrders({ catalogSkus, lines });
  const drafts = prepareAutoBundles(draftsFromCatalog(records, skuById).filter((draft) => allowed.has(draft.bundleSku)));
  if (!drafts.length) return [];
  return (await openStore()).ensureAutoBundles(drafts);
}
