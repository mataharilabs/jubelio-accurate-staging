import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { categoryFeeSet, orphanCategoryFees, STANDARD_FEE_CHANNELS } from "@/lib/calculator/category-fees";
import { listFeeChannels } from "@/lib/price-lists/service";
import { readCategoryFees, writeCategoryFeeSet } from "@/lib/calculator/category-fee-service";
import type { ChannelFeeRow } from "@/lib/calculator/channel-fees";
import { eachPage } from "@/lib/db/supabase-paging";
import { AppError } from "@/lib/errors";
import { supabaseConfigured, supabaseServiceKey, supabaseUrl } from "@/lib/env";
import {
  catalogLabel,
  checkCatalogName,
  deleteCatalogItem,
  type CatalogDeleteResult,
  type CatalogDeleteStore,
  type CatalogKind,
  type CatalogRef,
} from "@/lib/products/catalog-rules";
import { listCatalog, type CatalogItem } from "@/lib/products/service";
import { pageSlice } from "@/lib/list-page";

const MIGRATION = "supabase/migrations/0037_aj33_catalog_fees.sql";

function client(): SupabaseClient {
  if (!supabaseConfigured()) throw new AppError("Supabase belum dikonfigurasi.");
  return createClient(supabaseUrl(), supabaseServiceKey(), { auth: { persistSession: false, autoRefreshToken: false } });
}

function productColumn(kind: CatalogKind): "category_id" | "brand_id" {
  return kind === "brands" ? "brand_id" : "category_id";
}

export type CatalogOverviewRow = CatalogItem & {
  /** Products that use it, active or not. These move when the item is deleted. */
  productCount: number;
  /** Of those, the products that are not deleted. */
  activeProductCount: number;
  /** Categories only: the saved rows of the fee channels. A channel with no row is not here (it is in feesMissingChannels). */
  fees?: ChannelFeeRow[];
  /** Categories only: fee channels with no saved row ("Belum diisi"). */
  feesMissingChannels?: string[];
  /** Categories only: saved fees of channels that were deleted in Master Channel Penjualan. Kept, never dropped. */
  archivedFees?: ChannelFeeRow[];
};

export type CatalogOverview = {
  rows: CatalogOverviewRow[];
  /** True when category_channel_fees does not exist (0036 not applied). */
  feesTableMissing: boolean;
  /** Channels whose platform fee a category needs (master channel penjualan, AJ-34), in order. */
  feeChannels: string[];
};

async function productUsage(kind: CatalogKind): Promise<Map<string, { all: number; active: number }>> {
  const column = productColumn(kind);
  const rows = await eachPage(async (from, to) => {
    const { data, error } = await client().from("products").select("sku, " + column + ", active").order("sku").range(from, to);
    if (error) throw new AppError(error.message || "Gagal menghitung produk.");
    return (data ?? []) as unknown as Record<string, unknown>[];
  });
  const usage = new Map<string, { all: number; active: number }>();
  for (const row of rows) {
    const id = row[column];
    if (typeof id !== "string" || !id) continue;
    const entry = usage.get(id) ?? { all: 0, active: 0 };
    entry.all += 1;
    if (row.active !== false) entry.active += 1;
    usage.set(id, entry);
  }
  return usage;
}

export async function catalogPage(kind: CatalogKind, query: { q?: string; status?: "active" | "deleted" | "all"; page: number; pageSize: number }): Promise<CatalogOverview & { total: number; page: number; pageSize: number }> {
  const status = query.status ?? "active";
  const q = (query.q ?? "").trim();
  if (supabaseConfigured()) {
    const { data, error } = await client().rpc("catalog_page", { p: { kind, q, status, page: query.page, pageSize: query.pageSize } });
    if (!error && data && typeof data === "object" && (data as { contract?: string }).contract === "0049") {
      const raw = data as { rows?: CatalogOverviewRow[]; total?: number; page?: number; pageSize?: number };
      const fees = kind === "categories" ? await readCategoryFees() : null;
      const feeChannels = kind === "categories" ? (await listFeeChannels()).channels : [];
      const rows = (raw.rows ?? []).map((item) => {
        const base: CatalogOverviewRow = {
          id: String(item.id),
          name: String(item.name ?? ""),
          active: item.active !== false,
          code: item.code,
          note: item.note,
          updatedAt: item.updatedAt ?? null,
          updatedBy: item.updatedBy ?? null,
          productCount: Number(item.productCount ?? 0),
          activeProductCount: Number(item.activeProductCount ?? 0),
        };
        if (!fees) return base;
        const set = categoryFeeSet(fees.rows.get(base.id), feeChannels);
        return { ...base, fees: set.fees, feesMissingChannels: set.missing, archivedFees: orphanCategoryFees(fees.rows.get(base.id), feeChannels) };
      });
      return {
        rows,
        total: Number(raw.total ?? 0),
        page: Number(raw.page ?? query.page),
        pageSize: Number(raw.pageSize ?? query.pageSize),
        feesTableMissing: fees?.missing ?? false,
        feeChannels: feeChannels.map((channel) => channel.name),
      };
    }
  }
  const overview = await catalogOverview(kind);
  const needle = q.toLowerCase();
  const filtered = overview.rows
    .filter((row) => (status === "all" ? true : status === "deleted" ? !row.active : row.active))
    .filter((row) => !needle || row.name.toLowerCase().includes(needle));
  const sliced = pageSlice(filtered, query.page, query.pageSize);
  return { ...overview, rows: sliced.rows, total: sliced.total, page: sliced.page, pageSize: sliced.pageSize };
}

/** The master list with product counts (and, for categories, the platform fees). */
export async function catalogOverview(kind: CatalogKind): Promise<CatalogOverview> {
  // Local file mode (no Supabase, development only): the list, without counts or fees.
  if (!supabaseConfigured()) return { rows: (await listCatalog(kind)).map((item) => ({ ...item, productCount: 0, activeProductCount: 0 })), feesTableMissing: false, feeChannels: STANDARD_FEE_CHANNELS.map((channel) => channel.name) };
  const [items, usage, fees] = await Promise.all([
    listCatalog(kind),
    productUsage(kind),
    kind === "categories" ? readCategoryFees() : Promise.resolve(null),
  ]);
  const feeChannels = kind === "categories" ? (await listFeeChannels()).channels : [];
  const rows = items.map((item): CatalogOverviewRow => {
    const used = usage.get(item.id);
    const base: CatalogOverviewRow = { ...item, productCount: used?.all ?? 0, activeProductCount: used?.active ?? 0 };
    if (!fees) return base;
    const set = categoryFeeSet(fees.rows.get(item.id), feeChannels);
    return { ...base, fees: set.fees, feesMissingChannels: set.missing, archivedFees: orphanCategoryFees(fees.rows.get(item.id), feeChannels) };
  });
  return { rows, feesTableMissing: fees?.missing ?? false, feeChannels: feeChannels.map((channel) => channel.name) };
}

async function refs(kind: CatalogKind): Promise<CatalogRef[]> {
  const { data, error } = await client().from(kind).select("id, name, active");
  if (error) throw new AppError(error.message || "Gagal membaca data.");
  return (data ?? []).map((row) => ({ id: String(row.id), name: String(row.name ?? ""), active: row.active !== false }));
}

export type CatalogEntryInput = {
  id?: string | null;
  name: string;
  /** Brands only. */
  code?: string;
  note?: string;
  /** Categories only: the channels the form filled, already validated. Empty channels are not in it (AJ-39). */
  fees?: ChannelFeeRow[];
};

function brandNoteMissing(error: { message?: string; code?: string }): boolean {
  return /note/i.test(error.message ?? "") && /column|schema cache/i.test(error.message ?? "");
}

/** Create or update one category or brand. Categories save their fee set with it. */
export async function saveCatalogEntry(kind: CatalogKind, input: CatalogEntryInput, by: string): Promise<{ id: string; created: boolean }> {
  const label = catalogLabel(kind);
  if (kind === "categories" && !input.fees) throw new AppError("Data biaya platform kategori tidak lengkap.");
  const db = client();
  const all = await refs(kind);
  const id = input.id?.trim() || null;
  if (id) {
    const current = all.find((row) => row.id === id);
    if (!current) throw new AppError("Data " + label + " tidak ditemukan.", 404);
    if (!current.active) throw new AppError("Data " + label + " ini sudah dihapus. Pulihkan dulu sebelum diubah.");
  }
  const name = checkCatalogName(all, input.name, id);
  const note = (input.note ?? "").trim().slice(0, 500);
  const stamp = new Date().toISOString();
  const payload: Record<string, unknown> = { name, note, updated_at: stamp, updated_by: by };
  if (kind === "brands") payload.code = (input.code ?? "").trim().slice(0, 60);
  const savedId = id ?? crypto.randomUUID();
  const write = (body: Record<string, unknown>) => id
    ? db.from(kind).update(body).eq("id", id)
    : db.from(kind).insert({ ...body, id: savedId, active: true, created_by: by });
  let { error } = await write(payload);
  if (error && kind === "brands" && brandNoteMissing(error)) {
    // brands.note comes with 0037. Without it only an empty keterangan can be saved.
    if (note) throw new AppError("Kolom keterangan brand belum ada di database. Jalankan " + MIGRATION + " di SQL Editor.");
    const { note: _unused, ...rest } = payload;
    void _unused;
    ({ error } = await write(rest));
  }
  if (error) {
    if (/duplicate key|unique/i.test(error.message ?? "")) throw new AppError("Nama sudah dipakai.");
    throw new AppError(error.message || "Gagal menyimpan " + label + ".");
  }
  if (kind === "categories" && input.fees) {
    try {
      await writeCategoryFeeSet(savedId, input.fees, by);
    } catch (feeError) {
      const reason = feeError instanceof Error ? feeError.message : "Gagal menyimpan biaya platform.";
      throw new AppError("Kategori tersimpan, tetapi biaya platform gagal disimpan: " + reason + " Buka Ubah untuk mengisinya lagi.");
    }
  }
  return { id: savedId, created: !id };
}

function deleteStore(by: string): CatalogDeleteStore {
  return {
    async getItem(kind, id) {
      const { data, error } = await client().from(kind).select("id, name, active").eq("id", id).maybeSingle();
      if (error) throw new AppError(error.message || "Gagal membaca data.");
      return data ? { id: String(data.id), name: String(data.name ?? ""), active: data.active !== false } : null;
    },
    async countProducts(kind, id) {
      const { count, error } = await client().from("products").select("sku", { count: "exact", head: true }).eq(productColumn(kind), id);
      if (error) throw new AppError(error.message || "Gagal menghitung produk.");
      return count ?? 0;
    },
    async moveProducts(kind, from, to) {
      const column = productColumn(kind);
      const { count, error } = await client()
        .from("products")
        .update({ [column]: to, updated_at: new Date().toISOString(), updated_by: by }, { count: "exact" })
        .eq(column, from);
      if (error) throw new AppError(error.message || "Gagal memindahkan produk.");
      return count ?? 0;
    },
    async setActive(kind, id, active) {
      const { error } = await client().from(kind).update({ active, updated_at: new Date().toISOString(), updated_by: by }).eq("id", id);
      if (error) throw new AppError(error.message || "Gagal mengubah status.");
    },
  };
}

/** Soft delete. Products that use the item move to the replacement first. */
export async function deleteCatalogEntry(kind: CatalogKind, id: string, replacementId: string | null, by: string): Promise<CatalogDeleteResult> {
  return deleteCatalogItem(deleteStore(by), { kind, id, replacementId });
}

/** Bring a deleted item back. Its products are not touched, its fees were kept. */
export async function restoreCatalogEntry(kind: CatalogKind, id: string, by: string): Promise<void> {
  const store = deleteStore(by);
  const item = await store.getItem(kind, id);
  if (!item) throw new AppError("Data " + catalogLabel(kind) + " tidak ditemukan.", 404);
  if (item.active) return;
  await store.setActive(kind, id, true);
}
