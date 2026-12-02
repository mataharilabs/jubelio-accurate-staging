import * as XLSX from "xlsx";
import { WorkbookError, readWeightWorkbook } from "@/lib/cleanup/read-xlsx";
import { splitWeights, weightTotalError, type WeightPart } from "@/lib/domain/bundle-weight";

export const BUNDLE_IMPORT_EMPTY =
  "Berkas bobot kosong. Pakai format baru: lembar Bobot Bundle, kolom sku_bundle, sku_komponen, qty, dan bobot_persen. Unduh template: /api/weights/template";

export type BundleImportFailure = { bundleSku: string; error: string };

export type ComponentBundleFile = {
  format: "components";
  bundles: { bundleSku: string; components: WeightPart[] }[];
  failed: BundleImportFailure[];
};

export type LegacyBundleFile = {
  format: "legacy";
  rows: { bundleKey: string; bobot: number }[];
};

export type BundleWorkbook = ComponentBundleFile | LegacyBundleFile;

const HEADER_FIELDS: Record<string, "bundle" | "component" | "qty" | "weight"> = {
  sku_bundle: "bundle",
  sku_komponen: "component",
  qty: "qty",
  bobot_persen: "weight",
};

type Field = "bundle" | "component" | "qty" | "weight";

/** Header dikenali tanpa peduli huruf besar/kecil. Spasi dan garis bawah setara. */
export function bundleHeaderKey(value: string): string {
  return value.trim().toLowerCase().replace(/[\s]+/g, "_");
}

export function readBundleWeightWorkbook(buffer: Buffer): BundleWorkbook {
  const book = XLSX.read(buffer, { type: "buffer", cellDates: true, raw: true });
  const component = findComponentSheet(book);
  if (component) return parseComponentSheet(component.matrix, component.headerAt, component.columns);
  try {
    return { format: "legacy", rows: readWeightWorkbook(buffer) };
  } catch (error) {
    if (error instanceof WorkbookError) throw new WorkbookError(BUNDLE_IMPORT_EMPTY);
    throw error;
  }
}

/**
 * Format lama membagi rata lalu menimpa. Paket yang sudah punya komponen dilewati.
 * Kunci yang tidak terpecah (satu komponen = SKU paket itu sendiri) diabaikan, seperti impor lama.
 */
export function selectLegacyBundles<T extends { bundleSku: string; components: { sku: string }[] }>(
  bundles: readonly T[],
  existing: ReadonlySet<string>,
): { save: T[]; skipped: number; skippedSkus: string[] } {
  const save: T[] = [];
  const skippedSkus: string[] = [];
  for (const bundle of bundles) {
    if (bundle.components.length === 1 && bundle.components[0]?.sku === bundle.bundleSku) continue;
    if (existing.has(bundle.bundleSku)) {
      skippedSkus.push(bundle.bundleSku);
      continue;
    }
    save.push(bundle);
  }
  return { save, skipped: skippedSkus.length, skippedSkus };
}

const REQUIRED_FIELDS: Field[] = ["bundle", "component", "qty", "weight"];
const FIELD_LABEL: Record<Field, string> = {
  bundle: "sku_bundle",
  component: "sku_komponen",
  qty: "qty",
  weight: "bobot_persen",
};

function findComponentSheet(book: XLSX.WorkBook): { matrix: unknown[][]; headerAt: number; columns: Map<Field, number> } | null {
  const preferred = book.SheetNames.find((name) => name.trim().toLowerCase() === "bobot bundle");
  if (preferred) {
    const located = locateHeaders(book.Sheets[preferred]);
    if (located?.columns) return { matrix: located.matrix, headerAt: located.headerAt, columns: located.columns };
    throw new WorkbookError(incompleteSheetMessage(located?.present));
  }
  for (const name of book.SheetNames) {
    const located = locateHeaders(book.Sheets[name]);
    if (located?.columns) return { matrix: located.matrix, headerAt: located.headerAt, columns: located.columns };
    if (located?.present.has("component")) throw new WorkbookError(incompleteSheetMessage(located.present));
  }
  return null;
}

function locateHeaders(sheet: XLSX.WorkSheet | undefined): { matrix: unknown[][]; headerAt: number; columns: Map<Field, number> | null; present: Set<Field> } | null {
  if (!sheet) return null;
  const matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: null, raw: true, blankrows: false });
  const limit = Math.min(matrix.length, 20);
  let present = new Set<Field>();
  for (let index = 0; index < limit; index += 1) {
    const found = presentFields(matrix[index] ?? []);
    if (found.size > present.size) present = found;
    if (REQUIRED_FIELDS.every((field) => found.has(field))) {
      return { matrix, headerAt: index, columns: headerMap(matrix[index] ?? []), present: found };
    }
  }
  return present.size ? { matrix, headerAt: 0, columns: null, present } : null;
}

function presentFields(row: unknown[]): Set<Field> {
  const found = new Set<Field>();
  for (const cell of row) {
    const field = HEADER_FIELDS[bundleHeaderKey(cellText(cell))];
    if (field) found.add(field);
  }
  return found;
}

function incompleteSheetMessage(present: Set<Field> | undefined): string {
  const missing = REQUIRED_FIELDS.filter((field) => !present?.has(field)).map((field) => FIELD_LABEL[field]);
  return `Lembar Bobot Bundle tidak lengkap. Kolom yang belum ada: ${missing.join(", ")}. Unduh template: /api/weights/template`;
}

function headerMap(row: unknown[]): Map<Field, number> | null {
  const map = new Map<Field, number>();
  row.forEach((cell, index) => {
    const field = HEADER_FIELDS[bundleHeaderKey(cellText(cell))];
    if (field && !map.has(field)) map.set(field, index);
  });
  if (!map.has("bundle") || !map.has("component") || !map.has("qty") || !map.has("weight")) return null;
  return map;
}

type DraftCell = { sku: string; qty: number | null; weight: number | null; problem: string | null };

function parseComponentSheet(matrix: unknown[][], headerAt: number, columns: Map<Field, number>): ComponentBundleFile {
  const groups = new Map<string, DraftCell[]>();
  const order: string[] = [];
  let data = 0;
  for (const row of matrix.slice(headerAt + 1)) {
    const bundleSku = cellText(row[columns.get("bundle")!]).trim();
    const componentSku = cellText(row[columns.get("component")!]).trim();
    const qty = parseNumber(row[columns.get("qty")!]);
    const weight = parseNumber(row[columns.get("weight")!]);
    if (!bundleSku && !componentSku && qty.blank && weight.blank) continue;
    data += 1;
    const key = bundleSku || "(tanpa sku)";
    if (!groups.has(key)) {
      groups.set(key, []);
      order.push(key);
    }
    const problem = !bundleSku
      ? "SKU paket wajib diisi."
      : qty.bad
        ? "Qty komponen tidak valid."
        : weight.bad
          ? "Bobot tidak valid."
          : null;
    groups.get(key)!.push({ sku: componentSku, qty: qty.value, weight: weight.value, problem });
  }
  if (!data) throw new WorkbookError(BUNDLE_IMPORT_EMPTY);
  const bundles: ComponentBundleFile["bundles"] = [];
  const failed: BundleImportFailure[] = [];
  for (const bundleSku of order) {
    const built = finishBundle(bundleSku, groups.get(bundleSku) ?? []);
    if ("error" in built) failed.push({ bundleSku, error: built.error });
    else bundles.push({ bundleSku, components: built.components });
  }
  return { format: "components", bundles, failed };
}

function finishBundle(bundleSku: string, rows: DraftCell[]): { components: WeightPart[] } | { error: string } {
  if (bundleSku === "(tanpa sku)") return { error: "SKU paket wajib diisi." };
  const problem = rows.find((row) => row.problem)?.problem;
  if (problem) return { error: problem };
  if (rows.some((row) => !row.sku)) return { error: "SKU komponen wajib diisi." };
  if (rows.some((row) => row.qty == null)) return { error: "Qty komponen wajib diisi." };
  const allBlank = rows.every((row) => row.weight == null);
  const someBlank = rows.some((row) => row.weight == null);
  if (someBlank && !allBlank) return { error: "Kosongkan bobot untuk semua komponen, atau isi semuanya." };
  const parts = rows.map((row) => ({ sku: row.sku, qty: row.qty ?? 0 }));
  const weights = allBlank ? splitWeights(parts, "qty") : rows.map((row) => row.weight ?? 0);
  const components = parts.map((part, index) => ({ ...part, weightPct: weights[index] ?? 0 }));
  const error = weightTotalError(components);
  if (error) return { error };
  return { components };
}

function parseNumber(value: unknown): { value: number | null; blank: boolean; bad: boolean } {
  if (value == null) return { value: null, blank: true, bad: false };
  if (typeof value === "number") return Number.isFinite(value) ? { value, blank: false, bad: false } : { value: null, blank: false, bad: true };
  const text = String(value).trim().replace(/%$/, "").trim();
  if (!text) return { value: null, blank: true, bad: false };
  const parsed = Number(text.replace(",", "."));
  if (!Number.isFinite(parsed)) return { value: null, blank: false, bad: true };
  return { value: parsed, blank: false, bad: false };
}

function cellText(value: unknown): string {
  if (value == null) return "";
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return String(value).trim();
}
