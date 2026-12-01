import type { BundleRecord } from "@/lib/jubelio/adapter";
import { autoBundleDraft, type AutoBundleDraft, type CatalogComponentInput } from "@/lib/domain/bundle-weight";

type OrderItem = {
  is_bundle?: boolean;
  item_id?: number | null;
  item_code?: string | null;
  item_name?: string | null;
  description?: string | null;
};

function finite(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function rowsOf(body: unknown): Record<string, unknown>[] {
  const record = asRecord(body);
  if (!record) return [];
  if (Array.isArray(record.data)) return record.data.map(asRecord).filter((row): row is Record<string, unknown> => Boolean(row));
  const nested = asRecord(record.data);
  return [nested ?? record];
}

function numericId(value: unknown): number | null {
  const id = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  return Number.isInteger(id) && id > 0 ? id : null;
}

/** Component list from a Jubelio `bundles` array. Price prefers sell_price, then price. */
export function componentsFromJubelio(raw: unknown): CatalogComponentInput[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    const row = asRecord(item);
    if (!row) return [];
    const sku = text(row.item_code);
    if (!sku) return [];
    const qtyRaw = finite(row.qty);
    const baseRaw = finite(row.qty_in_base);
    const qty = qtyRaw != null && qtyRaw > 0 ? qtyRaw : baseRaw != null && baseRaw > 0 ? baseRaw : 1;
    const sell = finite(row.sell_price);
    const price = finite(row.price);
    const chosen = sell != null && sell > 0 ? sell : price != null && price > 0 ? price : null;
    return [{ sku, qty, price: chosen }];
  });
}

function recordFromRow(row: Record<string, unknown>): BundleRecord | null {
  if (!componentsFromJubelio(row.bundles).length) return null;
  const id = numericId(row.item_id ?? row.id);
  if (id == null) return null;
  const code = text(row.item_code);
  const name = text(row.item_name) || text(row.description);
  return {
    item_id: id,
    item_code: code || null,
    item_name: name || null,
    bundles: Array.isArray(row.bundles) ? row.bundles as BundleRecord["bundles"] : [],
  };
}

function findBundle(row: Record<string, unknown>, sku: string | null): BundleRecord | null {
  const code = text(row.item_code);
  const self = recordFromRow(row);
  if (self && (sku == null || code === sku)) return self;
  for (const value of Object.values(row)) {
    if (!Array.isArray(value)) continue;
    for (const child of value) {
      const nested = asRecord(child);
      if (!nested) continue;
      const found = findBundle(nested, sku);
      if (found) return found;
    }
  }
  return null;
}

function looksLikeBundle(row: Record<string, unknown>, sku: string): boolean | null {
  if (text(row.item_code) === sku) return row.is_bundle === true || Array.isArray(row.bundles);
  for (const value of Object.values(row)) {
    if (!Array.isArray(value)) continue;
    for (const child of value) {
      const nested = asRecord(child);
      if (!nested) continue;
      const found = looksLikeBundle(nested, sku);
      if (found != null) return found;
    }
  }
  return null;
}

/** True when this SKU is marked as a bundle, even if the list payload has no component rows yet. */
export function itemLooksLikeBundle(body: unknown, sku: string): boolean {
  const wanted = sku.trim();
  if (!wanted) return false;
  for (const row of rowsOf(body)) {
    const found = looksLikeBundle(row, wanted);
    if (found != null) return found;
  }
  return false;
}

/**
 * Bundle identity from a Jubelio item list or item detail.
 * `sku` limits the match to that item_code, so a component lookup does not
 * adopt the parent paket. A detail payload (`sku` null) uses the first row
 * that itself has components.
 */
export function bundleRecordFromPayload(body: unknown, sku: string | null): BundleRecord | null {
  const wanted = sku?.trim() || null;
  for (const row of rowsOf(body)) {
    const found = findBundle(row, wanted);
    if (found) return found;
  }
  return null;
}

/** Copy the order's bundle SKU onto cached Jubelio rows that do not have it yet. */
export function stampBundleIdentity(
  orders: ReadonlyArray<{ items?: OrderItem[] | null }>,
  known: Map<number, BundleRecord>,
): BundleRecord[] {
  const dirty = new Set<number>();
  for (const order of orders) {
    for (const item of order.items ?? []) {
      if (!item.is_bundle || item.item_id == null) continue;
      const record = known.get(item.item_id);
      if (!record) continue;
      const code = text(item.item_code);
      if (code && record.item_code?.trim() !== code) {
        record.item_code = code;
        dirty.add(record.item_id);
      }
      const name = text(item.description) || text(item.item_name);
      if (name && !text(record.item_name)) {
        record.item_name = name;
        dirty.add(record.item_id);
      }
    }
  }
  return [...dirty].flatMap((id) => {
    const record = known.get(id);
    return record ? [record] : [];
  });
}

/** One draft per bundle SKU on these orders. Empty component lists are skipped. */
export function draftsForBundleOrders(
  orders: ReadonlyArray<{ items?: OrderItem[] | null }>,
  known: Map<number, BundleRecord>,
): AutoBundleDraft[] {
  const drafts: AutoBundleDraft[] = [];
  const seen = new Set<string>();
  for (const order of orders) {
    for (const item of order.items ?? []) {
      if (!item.is_bundle) continue;
      const code = text(item.item_code);
      if (!code || seen.has(code)) continue;
      const raw = item.item_id == null ? [] : known.get(item.item_id)?.bundles;
      const draft = autoBundleDraft(code, componentsFromJubelio(raw));
      if (!draft) continue;
      seen.add(code);
      drafts.push(draft);
    }
  }
  return drafts;
}

export function draftFromBundleRecord(record: BundleRecord, skuOverride?: string | null): AutoBundleDraft | null {
  const sku = text(skuOverride) || text(record.item_code);
  return autoBundleDraft(sku, componentsFromJubelio(record.bundles));
}
