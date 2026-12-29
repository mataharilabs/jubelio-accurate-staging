import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { AppError } from "@/lib/errors";
import { eachPage } from "@/lib/db/supabase-paging";
import { escapeIlike, pageSlice, rangeOf } from "@/lib/list-page";
import { supabaseConfigured, supabaseServiceKey, supabaseUrl } from "@/lib/env";
import {
  parseSkuSyncMapInput,
  SEEDED_SKU_SYNC_MAPS,
  skuMapIndex,
  upgradeLegacyBagusSeedUnit,
  type SkuSyncMap,
  type SkuSyncMapInput,
} from "@/lib/products/sku-sync-map";

const FILE = path.join(process.cwd(), "data", "sku-sync-maps.json");
export const SKU_SYNC_MAP_MIGRATION = "Jalankan supabase/migrations/0045_sku_sync_map.sql di SQL Editor.";

type FileDb = { maps: SkuSyncMap[] };

function client(): SupabaseClient {
  return createClient(supabaseUrl(), supabaseServiceKey(), { auth: { persistSession: false, autoRefreshToken: false } });
}

function tableMissing(error: { message?: string; code?: string } | null): boolean {
  const text = error?.message ?? "";
  return error?.code === "42P01" || error?.code === "PGRST205" || (/sku_sync_map/i.test(text) && /does not exist|schema cache/i.test(text));
}

function readFile(): FileDb {
  try {
    const parsed = JSON.parse(readFileSync(FILE, "utf8")) as FileDb;
    return { maps: Array.isArray(parsed.maps) ? parsed.maps : [] };
  } catch {
    return { maps: [] };
  }
}

function writeFile(db: FileDb) {
  mkdirSync(path.dirname(FILE), { recursive: true });
  writeFileSync(FILE, JSON.stringify(db));
}

function seedIfEmpty(maps: SkuSyncMap[]): SkuSyncMap[] {
  const source = maps.length ? maps : SEEDED_SKU_SYNC_MAPS.map((row) => ({ ...row }));
  return source.map(upgradeLegacyBagusSeedUnit);
}

function mapRow(row: Record<string, unknown>): SkuSyncMap {
  const type = String(row.accurate_item_type ?? "single") === "group" ? "group" : "single";
  return {
    sku: String(row.sku ?? ""),
    accurateSku: String(row.accurate_sku ?? row.sku ?? ""),
    accurateItemType: type,
    accurateUnitName: row.accurate_unit_name == null || row.accurate_unit_name === "" ? null : String(row.accurate_unit_name),
    accurateQty: Number(row.accurate_qty ?? 1),
    costSourceSku: row.cost_source_sku == null || row.cost_source_sku === "" ? null : String(row.cost_source_sku),
    hppUnitMultiplier: Number(row.hpp_unit_multiplier ?? 1),
    notes: String(row.notes ?? ""),
    deletedAt: row.deleted_at ? String(row.deleted_at) : null,
    createdAt: row.created_at ? String(row.created_at) : null,
    updatedAt: row.updated_at ? String(row.updated_at) : null,
    updatedBy: row.updated_by ? String(row.updated_by) : null,
  };
}

/** Active mappings. Missing table or empty demo file falls back to the confirmed seed. */
export async function listSkuSyncMaps(options: { includeDeleted?: boolean } = {}): Promise<SkuSyncMap[]> {
  if (!supabaseConfigured()) {
    const maps = seedIfEmpty(readFile().maps);
    return options.includeDeleted ? maps : maps.filter((row) => !row.deletedAt);
  }
  try {
    const data = await eachPage<Record<string, unknown>>(async (from, to) => {
      let request = client().from("sku_sync_map").select("*").order("sku").range(from, to);
      if (!options.includeDeleted) request = request.is("deleted_at", null);
      const result = await request;
      if (result.error) throw result.error;
      return (result.data ?? []) as Record<string, unknown>[];
    });
    return data.map((row) => upgradeLegacyBagusSeedUnit(mapRow(row)));
  } catch (error) {
    const failure = error as { message?: string; code?: string };
    if (tableMissing(failure)) return SEEDED_SKU_SYNC_MAPS.map((row) => ({ ...row }));
    throw new AppError(failure.message || "Gagal membaca mapping SKU.");
  }
}

export async function pageSkuSyncMaps(query: { q?: string; page: number; pageSize: number }): Promise<{ rows: SkuSyncMap[]; total: number; page: number; pageSize: number }> {
  const q = (query.q ?? "").trim();
  if (!supabaseConfigured()) {
    const maps = seedIfEmpty(readFile().maps).filter((row) => !row.deletedAt);
    const needle = q.toLowerCase();
    const filtered = needle ? maps.filter((row) => `${row.sku} ${row.accurateSku} ${row.costSourceSku ?? ""} ${row.notes}`.toLowerCase().includes(needle)) : maps;
    return pageSlice(filtered, query.page, query.pageSize);
  }
  try {
    const { from, to } = rangeOf(query.page, query.pageSize);
    let request = client().from("sku_sync_map").select("*", { count: "exact" }).is("deleted_at", null).order("sku");
    if (q) {
      const safe = escapeIlike(q).replace(/,/g, "");
      request = request.or(`sku.ilike.%${safe}%,accurate_sku.ilike.%${safe}%,cost_source_sku.ilike.%${safe}%,notes.ilike.%${safe}%`);
    }
    const { data, error, count } = await request.range(from, to);
    if (error) throw error;
    return { rows: ((data ?? []) as Record<string, unknown>[]).map((row) => upgradeLegacyBagusSeedUnit(mapRow(row))), total: count ?? 0, page: query.page, pageSize: query.pageSize };
  } catch (error) {
    const failure = error as { message?: string; code?: string };
    if (tableMissing(failure)) return pageSlice(SEEDED_SKU_SYNC_MAPS.map((row) => ({ ...row })), query.page, query.pageSize);
    throw new AppError(failure.message || "Gagal membaca mapping SKU.");
  }
}

export async function loadSkuSyncMapIndex(): Promise<Map<string, SkuSyncMap>> {
  return skuMapIndex(await listSkuSyncMaps());
}

export async function saveSkuSyncMap(input: SkuSyncMapInput, by: string | null): Promise<SkuSyncMap> {
  const parsed = parseSkuSyncMapInput(input);
  const now = new Date().toISOString();
  if (!supabaseConfigured()) {
    const db = readFile();
    const maps = seedIfEmpty(db.maps);
    const existing = maps.find((row) => row.sku === parsed.sku);
    const next: SkuSyncMap = {
      ...parsed,
      deletedAt: null,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      updatedBy: by,
    };
    db.maps = existing ? maps.map((row) => row.sku === parsed.sku ? next : row) : [...maps, next];
    writeFile(db);
    return next;
  }
  const payload = {
    sku: parsed.sku,
    accurate_sku: parsed.accurateSku,
    accurate_item_type: parsed.accurateItemType,
    accurate_unit_name: parsed.accurateUnitName,
    accurate_qty: parsed.accurateQty,
    cost_source_sku: parsed.costSourceSku,
    hpp_unit_multiplier: parsed.hppUnitMultiplier,
    notes: parsed.notes,
    deleted_at: null,
    updated_at: now,
    updated_by: by,
  };
  const { data, error } = await client().from("sku_sync_map").upsert(payload).select("*").maybeSingle();
  if (error) {
    if (tableMissing(error)) throw new AppError(SKU_SYNC_MAP_MIGRATION);
    throw new AppError(error.message || "Gagal menyimpan mapping SKU.");
  }
  return data ? mapRow(data as Record<string, unknown>) : { ...parsed, deletedAt: null, createdAt: now, updatedAt: now, updatedBy: by };
}

export async function softDeleteSkuSyncMap(sku: string, by: string | null): Promise<void> {
  const trimmed = sku.trim();
  if (!trimmed) throw new AppError("SKU Web wajib diisi.");
  const now = new Date().toISOString();
  if (!supabaseConfigured()) {
    const db = readFile();
    const maps = seedIfEmpty(db.maps);
    const existing = maps.find((row) => row.sku === trimmed && !row.deletedAt);
    if (!existing) throw new AppError("Mapping SKU tidak ditemukan.", 404);
    db.maps = maps.map((row) => row.sku === trimmed ? { ...row, deletedAt: now, updatedAt: now, updatedBy: by } : row);
    writeFile(db);
    return;
  }
  const { data, error } = await client()
    .from("sku_sync_map")
    .update({ deleted_at: now, updated_at: now, updated_by: by })
    .eq("sku", trimmed)
    .is("deleted_at", null)
    .select("sku")
    .maybeSingle();
  if (error) {
    if (tableMissing(error)) throw new AppError(SKU_SYNC_MAP_MIGRATION);
    throw new AppError(error.message || "Gagal menghapus mapping SKU.");
  }
  if (!data) throw new AppError("Mapping SKU tidak ditemukan.", 404);
}
