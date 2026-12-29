import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { STANDARD_FEE_CHANNELS, type CategoryFeeRow, type FeeChannel } from "@/lib/calculator/category-fees";
import { readCategoryFees } from "@/lib/calculator/category-fee-service";
import { eachPage, mapInChunks } from "@/lib/db/supabase-paging";
import { hppInclusive } from "@/lib/domain/phase3";
import { AppError } from "@/lib/errors";
import { supabaseConfigured, supabaseServiceKey, supabaseUrl } from "@/lib/env";
import { checkChannelName, moveChannel, nextSortOrder, orderChannels } from "@/lib/price-lists/channels";
import type {
  PriceListChannelRow,
  PriceListComponent,
  PriceListEntry,
  PriceListInput,
  PriceListSummary,
  PriceListType,
  SalesChannel,
} from "@/lib/price-lists/model";
import { listCatalog, listProducts, productsBySkus, searchProducts as searchMasterProducts } from "@/lib/products/service";
import { escapeIlike, rangeOf } from "@/lib/list-page";
import type { PriceListFilter } from "@/lib/price-lists/model";

export const PRICE_LIST_MIGRATION = "supabase/migrations/0038_aj34_price_list_channels.sql";
export const CHANNEL_OVERRIDE_MIGRATION = "supabase/migrations/0044_channel_acos_qty_voucher.sql";

function client(): SupabaseClient {
  if (!supabaseConfigured()) throw new AppError("Supabase belum dikonfigurasi.");
  return createClient(supabaseUrl(), supabaseServiceKey(), { auth: { persistSession: false, autoRefreshToken: false } });
}

function isMissingTable(error: { message?: string; code?: string } | null | undefined): boolean {
  if (!error) return false;
  const text = error.message ?? "";
  if (error.code === "42P01" || error.code === "PGRST205") return true;
  return /(sales_channels|price_lists|price_list_components|price_list_channels)/i.test(text) && /does not exist|could not find|schema cache/i.test(text);
}

function isMissingChannelOverride(error: { message?: string; code?: string } | null | undefined): boolean {
  if (!error) return false;
  const text = error.message ?? "";
  return /(acos_mode|acos_value|use_voucher)/i.test(text) && /does not exist|could not find|schema cache|column/i.test(text);
}

function fail(error: { message?: string; code?: string }, action: string): never {
  if (isMissingTable(error)) throw new AppError("Tabel Price List belum dibuat. Jalankan " + PRICE_LIST_MIGRATION + " di SQL Editor.");
  throw new AppError(error.message || "Gagal " + action + ".");
}

function numberOrNull(value: unknown): number | null {
  if (value == null || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function numberOr(value: unknown, fallback: number): number {
  return numberOrNull(value) ?? fallback;
}

// ---------- channels ----------

function mapChannel(row: Record<string, unknown>): SalesChannel {
  return {
    id: String(row.id),
    name: String(row.name ?? ""),
    note: String(row.note ?? ""),
    sortOrder: numberOr(row.sort_order, 0),
    hasPlatformFee: row.has_platform_fee === true,
    active: row.deleted_at == null,
    updatedAt: row.updated_at ? String(row.updated_at) : null,
  };
}

/** Every channel (deleted ones too), in order. */
export async function listChannels(): Promise<SalesChannel[]> {
  const { data, error } = await client().from("sales_channels").select("id, name, note, sort_order, has_platform_fee, updated_at, deleted_at");
  if (error) fail(error, "membaca channel");
  return orderChannels((data ?? []).map((row) => mapChannel(row as Record<string, unknown>)));
}

/** Channels with a platform fee, for the category fee form. The 7 standard channels before 0038. */
export async function listFeeChannels(): Promise<{ channels: FeeChannel[]; fromMaster: boolean }> {
  if (!supabaseConfigured()) return { channels: [...STANDARD_FEE_CHANNELS], fromMaster: false };
  try {
    const rows = await listChannels();
    return { channels: rows.filter((row) => row.active && row.hasPlatformFee).map((row) => ({ id: row.id, name: row.name })), fromMaster: true };
  } catch (error) {
    if (error instanceof AppError && error.message.includes(PRICE_LIST_MIGRATION)) return { channels: [...STANDARD_FEE_CHANNELS], fromMaster: false };
    throw error;
  }
}

/** Active price lists (and calculator entries) that tick each channel as Dijual. */
export async function channelUsage(): Promise<Map<string, number>> {
  const db = client();
  const headers = await eachPage(async (from, to) => {
    const { data, error } = await db.from("price_lists").select("id").is("deleted_at", null).order("id").range(from, to);
    if (error) fail(error, "membaca price list");
    return (data ?? []) as { id: string }[];
  });
  const live = new Set(headers.map((row) => row.id));
  const rows = await eachPage(async (from, to) => {
    const { data, error } = await db.from("price_list_channels").select("price_list_id, channel_id").eq("sold", true).order("price_list_id").order("channel_id").range(from, to);
    if (error) fail(error, "membaca channel price list");
    return (data ?? []) as { price_list_id: string; channel_id: string }[];
  });
  const usage = new Map<string, number>();
  for (const row of rows) {
    if (!live.has(row.price_list_id)) continue;
    usage.set(row.channel_id, (usage.get(row.channel_id) ?? 0) + 1);
  }
  return usage;
}

export type ChannelSave = { id?: string | null; name: string; note?: string; hasPlatformFee: boolean };

export async function saveChannel(input: ChannelSave, by: string): Promise<{ id: string; created: boolean }> {
  const db = client();
  const rows = await listChannels();
  const id = input.id?.trim() || null;
  const current = id ? rows.find((row) => row.id === id) : null;
  if (id && !current) throw new AppError("Channel tidak ditemukan.", 404);
  if (current && !current.active) throw new AppError("Channel ini sudah dihapus. Pulihkan dulu sebelum diubah.");
  const name = checkChannelName(rows, input.name, id);
  const note = (input.note ?? "").trim().slice(0, 500);
  const stamp = new Date().toISOString();
  if (!current) {
    const newId = crypto.randomUUID();
    const { error } = await db.from("sales_channels").insert({
      id: newId, name, note, has_platform_fee: input.hasPlatformFee, sort_order: nextSortOrder(rows),
      created_by: by, updated_by: by, created_at: stamp, updated_at: stamp,
    });
    if (error) {
      if (/duplicate key|unique/i.test(error.message ?? "")) throw new AppError("Nama channel sudah ada.");
      fail(error, "menyimpan channel");
    }
    return { id: newId, created: true };
  }
  const { error } = await db.from("sales_channels").update({ name, note, has_platform_fee: input.hasPlatformFee, updated_by: by, updated_at: stamp }).eq("id", current.id);
  if (error) {
    if (/duplicate key|unique/i.test(error.message ?? "")) throw new AppError("Nama channel sudah ada.");
    fail(error, "menyimpan channel");
  }
  if (name !== current.name) {
    // Category fee rows keep the channel name as their key: follow the rename.
    const renamed = await db.from("category_channel_fees").update({ channel: name, updated_by: by, updated_at: stamp }).eq("channel_id", current.id);
    if (renamed.error) throw new AppError("Channel diganti nama, tetapi biaya kategori gagal ikut diganti: " + (renamed.error.message || "") + " Ulangi simpan.");
  }
  return { id: current.id, created: false };
}

export async function setChannelDeleted(id: string, deleted: boolean, by: string): Promise<SalesChannel> {
  const rows = await listChannels();
  const current = rows.find((row) => row.id === id);
  if (!current) throw new AppError("Channel tidak ditemukan.", 404);
  if (deleted && !current.active) throw new AppError("Channel ini sudah dihapus.");
  if (!deleted && current.active) return current;
  const stamp = new Date().toISOString();
  const patch = deleted
    ? { deleted_at: stamp, deleted_by: by, updated_at: stamp, updated_by: by }
    : { deleted_at: null, deleted_by: null, updated_at: stamp, updated_by: by, sort_order: nextSortOrder(rows.filter((row) => row.active)) };
  const { error } = await client().from("sales_channels").update(patch).eq("id", id);
  if (error) fail(error, deleted ? "menghapus channel" : "memulihkan channel");
  return current;
}

export async function moveChannelOrder(id: string, direction: "up" | "down", by: string): Promise<number> {
  const changes = moveChannel(await listChannels(), id, direction);
  const stamp = new Date().toISOString();
  for (const change of changes) {
    const { error } = await client().from("sales_channels").update({ sort_order: change.sortOrder, updated_at: stamp, updated_by: by }).eq("id", change.id);
    if (error) fail(error, "mengubah urutan channel");
  }
  return changes.length;
}

// ---------- price lists ----------

export type ProductInfo = { sku: string; name: string; hpp: number | null; categoryId: string | null; active: boolean };

/** Products with HPP inkl. PPN (latest month), for Komponen. */
export async function productInfo(): Promise<Map<string, ProductInfo>> {
  const rows = await listProducts({});
  return new Map(rows.map((row) => [row.sku, {
    sku: row.sku,
    name: row.name,
    hpp: row.hpp == null ? null : hppInclusive(row.hpp),
    categoryId: row.categoryId,
    active: row.active,
  }]));
}

async function productInfoFor(skus: string[]): Promise<Map<string, ProductInfo>> {
  const unique = [...new Set(skus.filter(Boolean))];
  if (!unique.length) return new Map();
  const rows = await productsBySkus(unique);
  return new Map(rows.map((row) => [row.sku, {
    sku: row.sku,
    name: row.name,
    hpp: row.hpp == null ? null : hppInclusive(row.hpp),
    categoryId: row.categoryId,
    active: row.active,
  }]));
}

export async function searchProducts(query: string): Promise<ProductInfo[]> {
  const q = query.trim().slice(0, 80);
  if (!q) return [];
  const hits = await searchMasterProducts(q, 20);
  if (!hits.length) return [];
  const info = await productInfoFor(hits.map((hit) => hit.sku));
  return hits.map((hit) => info.get(hit.sku) ?? { sku: hit.sku, name: hit.name, hpp: null, categoryId: null, active: true }).filter((row) => row.active);
}

const HEADER_COLUMNS = "id, type, name, component_type, sku, category_id, hpp, hpp_includes_ppn, srp, target_margin_pct, note, store_discount_mode, store_discount_value, acos_mode, acos_value, affiliate_pct, packing_per_order, voucher_discount_pct, voucher_max_discount, voucher_min_spend, voucher_platform_pct, voucher_seller_pct, ignore_voucher, qty_mode, quantity, exclude_ppn, created_at, created_by, updated_at, updated_by, deleted_at";

function mapHeader(row: Record<string, unknown>, categories: Map<string, string>): Omit<PriceListEntry, "components" | "channels"> {
  const categoryId = typeof row.category_id === "string" ? row.category_id : null;
  return {
    id: String(row.id),
    type: row.type === "calculator" ? "calculator" : "price_list",
    name: String(row.name ?? ""),
    componentType: row.component_type === "bundle" ? "bundle" : row.component_type === "single" ? "single" : null,
    sku: String(row.sku ?? ""),
    categoryId,
    categoryName: categoryId ? categories.get(categoryId) ?? null : null,
    hpp: numberOrNull(row.hpp),
    hppIncludesPpn: row.hpp_includes_ppn !== false,
    srp: numberOrNull(row.srp),
    targetMarginPct: numberOr(row.target_margin_pct, 10),
    note: String(row.note ?? ""),
    storeDiscount: { mode: row.store_discount_mode === "nominal" ? "nominal" : "percent", value: numberOr(row.store_discount_value, 0) },
    acos: { mode: row.acos_mode === "nominal" ? "nominal" : "percent", value: numberOr(row.acos_value, 0) },
    affiliatePct: numberOr(row.affiliate_pct, 0),
    packingPerOrder: numberOr(row.packing_per_order, 0),
    voucher: {
      discountPct: numberOr(row.voucher_discount_pct, 0),
      maxDiscount: numberOrNull(row.voucher_max_discount),
      minSpend: numberOrNull(row.voucher_min_spend),
      platformPct: numberOr(row.voucher_platform_pct, 0),
      sellerPct: numberOr(row.voucher_seller_pct, 100),
    },
    ignoreVoucher: row.ignore_voucher === true,
    qtyMode: row.qty_mode === "moq" ? "moq" : "manual",
    quantity: Math.max(1, numberOr(row.quantity, 1)),
    excludePpn: row.exclude_ppn === true,
    active: row.deleted_at == null,
    createdAt: row.created_at ? String(row.created_at) : null,
    createdBy: String(row.created_by ?? ""),
    updatedAt: row.updated_at ? String(row.updated_at) : null,
    updatedBy: String(row.updated_by ?? ""),
  };
}

async function categoryNames(): Promise<Map<string, string>> {
  return new Map((await listCatalog("categories")).map((item) => [item.id, item.name]));
}

export async function pagePriceLists(type: PriceListType, filter: PriceListFilter & { page: number; pageSize: number; idsOnly?: boolean }): Promise<{ rows: PriceListSummary[]; ids: string[]; total: number; page: number; pageSize: number }> {
  const names = await categoryNames();
  const { from, to } = rangeOf(filter.page, filter.pageSize);
  let request = client().from("price_lists").select(HEADER_COLUMNS, { count: "exact" }).eq("type", type).order("updated_at", { ascending: false }).order("id");
  if (filter.status === "active") request = request.is("deleted_at", null);
  if (filter.status === "deleted") request = request.not("deleted_at", "is", null);
  if (filter.categoryId === "none") request = request.is("category_id", null);
  else if (filter.categoryId) request = request.eq("category_id", filter.categoryId);
  const needle = filter.q.trim();
  if (needle) {
    const safe = escapeIlike(needle).replace(/,/g, "");
    request = request.or(`name.ilike.%${safe}%,note.ilike.%${safe}%,sku.ilike.%${safe}%`);
  }
  if (filter.idsOnly) {
    const { data, error } = await request;
    if (error) fail(error, "membaca price list");
    const ids = ((data ?? []) as Record<string, unknown>[]).map((row) => String(row.id));
    return { rows: [], ids, total: ids.length, page: 0, pageSize: ids.length || filter.pageSize };
  }
  const { data, error, count } = await request.range(from, to);
  if (error) fail(error, "membaca price list");
  const rows = ((data ?? []) as Record<string, unknown>[]).map((row) => {
    const header = mapHeader(row, names);
    return {
      id: header.id, type: header.type, name: header.name, note: header.note, sku: header.sku, componentType: header.componentType,
      categoryId: header.categoryId, categoryName: header.categoryName, active: header.active,
      updatedAt: header.updatedAt, updatedBy: header.updatedBy, createdBy: header.createdBy,
    };
  });
  return { rows, ids: rows.map((row) => row.id), total: count ?? rows.length, page: filter.page, pageSize: filter.pageSize };
}

export async function listPriceLists(type: PriceListType): Promise<PriceListSummary[]> {
  const [names, rows] = await Promise.all([
    categoryNames(),
    eachPage(async (from, to) => {
      const { data, error } = await client().from("price_lists").select(HEADER_COLUMNS).eq("type", type).order("updated_at", { ascending: false }).order("id").range(from, to);
      if (error) fail(error, "membaca price list");
      return (data ?? []) as Record<string, unknown>[];
    }),
  ]);
  return rows.map((row) => {
    const header = mapHeader(row, names);
    return {
      id: header.id, type: header.type, name: header.name, note: header.note, sku: header.sku, componentType: header.componentType,
      categoryId: header.categoryId, categoryName: header.categoryName, active: header.active,
      updatedAt: header.updatedAt, updatedBy: header.updatedBy, createdBy: header.createdBy,
    };
  });
}

/** Full entries (components with name and current HPP, channel rows). Missing ids are skipped. */
export async function loadPriceLists(type: PriceListType, ids: readonly string[]): Promise<PriceListEntry[]> {
  const unique = [...new Set(ids.filter(Boolean))];
  if (!unique.length) return [];
  const db = client();
  const [names, products] = await Promise.all([categoryNames(), productInfo()]);
  const headers = await mapInChunks(unique, async (slice) => {
    const { data, error } = await db.from("price_lists").select(HEADER_COLUMNS).eq("type", type).in("id", slice);
    if (error) fail(error, "membaca price list");
    return (data ?? []) as Record<string, unknown>[];
  });
  const found = headers.map((row) => String(row.id));
  const components = await mapInChunks(found, async (slice) => {
    const { data, error } = await db.from("price_list_components").select("price_list_id, sku, qty, sort_order").eq("active", true).in("price_list_id", slice).order("sort_order");
    if (error) fail(error, "membaca komponen");
    return (data ?? []) as Record<string, unknown>[];
  });
  const channels = await mapInChunks(found, async (slice) => {
    const full = await db.from("price_list_channels").select("price_list_id, channel_id, sold, discount_pct, moq, acos_mode, acos_value, quantity, use_voucher").in("price_list_id", slice);
    if (!full.error) return (full.data ?? []) as Record<string, unknown>[];
    if (!isMissingChannelOverride(full.error) && !/quantity/i.test(full.error.message ?? "")) fail(full.error, "membaca channel price list");
    const { data, error } = await db.from("price_list_channels").select("price_list_id, channel_id, sold, discount_pct, moq").in("price_list_id", slice);
    if (error) fail(error, "membaca channel price list");
    return (data ?? []) as Record<string, unknown>[];
  });
  const byOrder = new Map(unique.map((id, index) => [id, index]));
  return headers
    .map((row): PriceListEntry => {
      const header = mapHeader(row, names);
      const parts: PriceListComponent[] = components
        .filter((part) => part.price_list_id === header.id)
        .map((part) => {
          const sku = String(part.sku);
          const info = products.get(sku);
          return { sku, qty: numberOr(part.qty, 1), name: info?.name ?? "", hpp: info?.hpp ?? null };
        });
      const rows: PriceListChannelRow[] = channels
        .filter((item) => item.price_list_id === header.id)
        .map((item) => {
          const acosMode = item.acos_mode === "nominal" ? "nominal" as const : item.acos_mode === "percent" ? "percent" as const : null;
          const acosValue = numberOrNull(item.acos_value);
          const quantity = numberOrNull(item.quantity);
          return {
            channelId: String(item.channel_id),
            sold: item.sold !== false,
            discountPct: numberOr(item.discount_pct, 0),
            moq: Math.max(1, numberOr(item.moq, 1)),
            ...(acosMode && acosValue != null ? { acos: { mode: acosMode, value: Math.max(0, acosValue) } } : {}),
            ...(quantity != null && quantity >= 1 ? { quantity: Math.round(quantity) } : {}),
            ...(item.use_voucher === true ? { useVoucher: true } : item.use_voucher === false ? { useVoucher: false } : {}),
          };
        });
      return { ...header, components: parts, channels: rows };
    })
    .sort((a, b) => (byOrder.get(a.id) ?? 0) - (byOrder.get(b.id) ?? 0));
}

export async function getPriceList(type: PriceListType, id: string): Promise<PriceListEntry> {
  const [entry] = await loadPriceLists(type, [id]);
  if (!entry) throw new AppError("Data tidak ditemukan.", 404);
  return entry;
}

export type CategoryWithFees = { id: string; name: string; active: boolean; fees: CategoryFeeRow[] };

/** What the form needs: channels in order, categories with their fee rows. */
export async function priceListContext(): Promise<{ channels: SalesChannel[]; categories: CategoryWithFees[]; feesTableMissing: boolean }> {
  const [channels, categories, fees] = await Promise.all([listChannels(), listCatalog("categories"), readCategoryFees().catch(() => ({ rows: new Map(), missing: true }))]);
  return {
    channels,
    categories: categories.map((item) => ({ id: item.id, name: item.name, active: item.active, fees: (fees.rows.get(item.id) ?? []) as CategoryFeeRow[] })),
    feesTableMissing: fees.missing,
  };
}

function headerPayload(input: PriceListInput, by: string, stamp: string): Record<string, unknown> {
  return {
    type: input.type,
    name: input.name,
    component_type: input.componentType,
    sku: input.sku,
    category_id: input.categoryId,
    hpp: input.hpp,
    hpp_includes_ppn: input.hppIncludesPpn,
    srp: input.srp,
    target_margin_pct: input.targetMarginPct,
    note: input.note,
    store_discount_mode: input.storeDiscount.mode,
    store_discount_value: input.storeDiscount.value,
    acos_mode: input.acos.mode,
    acos_value: input.acos.value,
    affiliate_pct: input.affiliatePct,
    packing_per_order: input.packingPerOrder,
    voucher_discount_pct: input.voucher.discountPct,
    voucher_max_discount: input.voucher.maxDiscount,
    voucher_min_spend: input.voucher.minSpend,
    voucher_platform_pct: input.voucher.platformPct,
    voucher_seller_pct: input.voucher.sellerPct,
    ignore_voucher: input.ignoreVoucher,
    qty_mode: input.qtyMode,
    quantity: input.quantity,
    exclude_ppn: input.excludePpn,
    updated_at: stamp,
    updated_by: by,
  };
}

/** Header plus the existing entry (for an update). Checks category, products and channels. */
export async function savePriceList(input: PriceListInput, by: string, existing: PriceListEntry | null): Promise<{ id: string; created: boolean }> {
  const db = client();
  if (existing && !existing.active) throw new AppError("Data ini sudah dihapus. Pulihkan dulu sebelum diubah.");
  if (input.categoryId) {
    const category = (await listCatalog("categories")).find((item) => item.id === input.categoryId);
    if (!category || !category.active) throw new AppError("Kategori tidak ditemukan atau sudah dihapus.");
  }
  if (input.components.length) {
    const products = await productInfo();
    const unknown = input.components.filter((part) => !products.has(part.sku)).map((part) => part.sku);
    if (unknown.length) throw new AppError("Produk tidak ada di Master Produk: " + unknown.join(", ") + ".");
  }
  const channels = await listChannels();
  const known = new Set(channels.map((channel) => channel.id));
  const channelRows = input.channels.filter((row) => known.has(row.channelId));
  const stamp = new Date().toISOString();
  const id = existing?.id ?? crypto.randomUUID();
  const header = headerPayload(input, by, stamp);
  const saved = existing
    ? await db.from("price_lists").update(header).eq("id", id)
    : await db.from("price_lists").insert({ ...header, id, created_at: stamp, created_by: by });
  if (saved.error) fail(saved.error, "menyimpan");
  // Komponen: upsert the current list, mark the others inactive (no delete).
  if (input.type === "price_list") {
    if (input.components.length) {
      const { error } = await db.from("price_list_components").upsert(
        input.components.map((part, index) => ({ price_list_id: id, sku: part.sku, qty: part.qty, sort_order: index, active: true, updated_at: stamp })),
        { onConflict: "price_list_id,sku" },
      );
      if (error) fail(error, "menyimpan komponen");
    }
    const keep = new Set(input.components.map((part) => part.sku));
    const removed = (existing?.components ?? []).filter((part) => !keep.has(part.sku)).map((part) => part.sku);
    if (removed.length) {
      const { error } = await db.from("price_list_components").update({ active: false, updated_at: stamp }).eq("price_list_id", id).in("sku", removed);
      if (error) fail(error, "menyimpan komponen");
    }
  }
  if (channelRows.length) {
    const payload = channelRows.map((row) => ({
      price_list_id: id,
      channel_id: row.channelId,
      sold: row.sold,
      discount_pct: row.discountPct,
      moq: row.moq,
      acos_mode: row.acos?.mode === "nominal" ? "nominal" : "percent",
      acos_value: row.acos?.value ?? input.acos.value,
      quantity: row.quantity ?? input.quantity,
      use_voucher: row.useVoucher ?? input.ignoreVoucher !== true,
      updated_at: stamp,
    }));
    const savedChannels = await db.from("price_list_channels").upsert(payload, { onConflict: "price_list_id,channel_id" });
    if (savedChannels.error) {
      if (isMissingChannelOverride(savedChannels.error)) {
        throw new AppError("Kolom ACOS, Qty, dan voucher per channel belum ada. Jalankan " + CHANNEL_OVERRIDE_MIGRATION + " di SQL Editor.");
      }
      fail(savedChannels.error, "menyimpan channel");
    }
  }
  return { id, created: !existing };
}

export async function setPriceListDeleted(entry: PriceListEntry, deleted: boolean, by: string): Promise<void> {
  if (deleted && !entry.active) throw new AppError("Data ini sudah dihapus.");
  if (!deleted && entry.active) return;
  const stamp = new Date().toISOString();
  const { error } = await client()
    .from("price_lists")
    .update(deleted ? { deleted_at: stamp, deleted_by: by, updated_at: stamp, updated_by: by } : { deleted_at: null, deleted_by: null, updated_at: stamp, updated_by: by })
    .eq("id", entry.id);
  if (error) fail(error, deleted ? "menghapus" : "memulihkan");
}
