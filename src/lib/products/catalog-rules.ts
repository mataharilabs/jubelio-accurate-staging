import { AppError } from "@/lib/errors";

/**
 * Kategori and Brand master rules (AJ-33): unique names, and delete = soft delete after the
 * products that use the item were moved to a replacement. Pure logic over a small store interface,
 * so it can be tested without a database.
 */

export type CatalogKind = "categories" | "brands";

export function catalogLabel(kind: CatalogKind): string {
  return kind === "brands" ? "brand" : "kategori";
}

export type CatalogRef = { id: string; name: string; active: boolean };

/** A name must be unique, ignoring case and spaces. A name held by a deleted item points to Pulihkan. */
export function checkCatalogName(rows: readonly CatalogRef[], name: string, selfId?: string | null): string {
  const clean = name.trim().replace(/\s+/g, " ");
  if (!clean) throw new AppError("Nama tidak boleh kosong.");
  if (clean.length > 120) throw new AppError("Nama maksimal 120 karakter.");
  const other = rows.find((row) => row.id !== selfId && row.name.trim().replace(/\s+/g, " ").toLowerCase() === clean.toLowerCase());
  if (other) {
    throw new AppError(other.active
      ? "Nama \"" + clean + "\" sudah dipakai."
      : "Nama \"" + clean + "\" sudah dipakai oleh data yang dihapus. Pulihkan dari filter Status Dihapus.");
  }
  return clean;
}

export interface CatalogDeleteStore {
  getItem(kind: CatalogKind, id: string): Promise<CatalogRef | null>;
  /** Products that use the item, active or not. */
  countProducts(kind: CatalogKind, id: string): Promise<number>;
  /** Point every product of `from` at `to`. Returns how many were moved. */
  moveProducts(kind: CatalogKind, from: string, to: string): Promise<number>;
  setActive(kind: CatalogKind, id: string, active: boolean): Promise<void>;
}

export type CatalogDeleteResult = { moved: number; replacement: CatalogRef | null };

/**
 * Delete (soft) a category or brand.
 * Unused: just mark it deleted. Used by products: a replacement is required, it must be another
 * active item, every product is moved to it first, and only then the item is marked deleted.
 */
export async function deleteCatalogItem(store: CatalogDeleteStore, input: { kind: CatalogKind; id: string; replacementId?: string | null }): Promise<CatalogDeleteResult> {
  const label = catalogLabel(input.kind);
  const item = await store.getItem(input.kind, input.id);
  if (!item) throw new AppError("Data " + label + " tidak ditemukan.", 404);
  if (!item.active) throw new AppError("Data " + label + " ini sudah dihapus.");
  const used = await store.countProducts(input.kind, input.id);
  if (used === 0) {
    await store.setActive(input.kind, input.id, false);
    return { moved: 0, replacement: null };
  }
  const replacementId = (input.replacementId ?? "").trim();
  if (!replacementId) throw new AppError("Pilih " + label + " pengganti. " + used + " produk masih memakai \"" + item.name + "\".");
  if (replacementId === input.id) throw new AppError("Pengganti harus " + label + " yang lain.");
  const replacement = await store.getItem(input.kind, replacementId);
  if (!replacement || !replacement.active) throw new AppError("Pengganti tidak ditemukan atau sudah dihapus.");
  const moved = await store.moveProducts(input.kind, input.id, replacementId);
  await store.setActive(input.kind, input.id, false);
  return { moved, replacement };
}
