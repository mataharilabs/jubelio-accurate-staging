import * as XLSX from "xlsx";

/** SheetJS trusts the stored range. TikTok's file declares A1:X19 while the sheet has thousands of rows. */
export function usedRange(sheet: XLSX.WorkSheet): string {
  let maxRow = 0;
  let maxCol = 0;
  let found = false;
  for (const key of Object.keys(sheet)) {
    if (key.startsWith("!")) continue;
    const cell = XLSX.utils.decode_cell(key);
    found = true;
    if (cell.r > maxRow) maxRow = cell.r;
    if (cell.c > maxCol) maxCol = cell.c;
  }
  if (!found) return sheet["!ref"] || "A1:A1";
  return XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: maxRow, c: maxCol } });
}

export function sheetMatrix(book: XLSX.WorkBook, name: string): unknown[][] {
  const sheet = book.Sheets[name];
  if (!sheet) return [];
  return XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: "", range: usedRange(sheet) }) as unknown[][];
}

export function normHeader(value: unknown): string {
  return String(value ?? "").replace(/\s+/g, " ").trim().toLowerCase();
}

export function headerIndex(row: unknown[]): Map<string, number> {
  const map = new Map<string, number>();
  row.forEach((cell, index) => {
    const key = normHeader(cell);
    if (key && !map.has(key)) map.set(key, index);
  });
  return map;
}

/** Exact header, or the same name plus a parenthetical note. The exact column wins. */
export function columnIndex(columns: Map<string, number>, name: string): number | undefined {
  const key = normHeader(name);
  if (!key) return undefined;
  const exact = columns.get(key);
  if (exact != null) return exact;
  const spaced = `${key} (`;
  const tight = `${key}(`;
  for (const [header, index] of columns) {
    if (header.startsWith(spaced) || header.startsWith(tight)) return index;
  }
  return undefined;
}

export function columnIndexAny(columns: Map<string, number>, names: readonly string[]): number | undefined {
  for (const name of names) {
    const index = columnIndex(columns, name);
    if (index != null) return index;
  }
  return undefined;
}

export function findHeader(rows: unknown[][], required: string[]): { index: number; columns: Map<string, number> } | null {
  for (let index = 0; index < Math.min(rows.length, 30); index += 1) {
    const columns = headerIndex(rows[index] ?? []);
    if (required.every((name) => columnIndex(columns, name) != null)) return { index, columns };
  }
  return null;
}

/** Required names still absent from the closest header among the first 30 rows. */
export function missingHeaders(rows: unknown[][], required: string[]): string[] {
  let best = required.slice();
  for (let index = 0; index < Math.min(rows.length, 30); index += 1) {
    const columns = headerIndex(rows[index] ?? []);
    const missing = required.filter((name) => columnIndex(columns, name) == null);
    if (missing.length < best.length) best = missing;
    if (missing.length === 0) return [];
  }
  return best;
}

export function cell(row: unknown[], columns: Map<string, number>, name: string): unknown {
  const index = columnIndex(columns, name);
  if (index == null) return "";
  return row[index] ?? "";
}

export function textCell(row: unknown[], columns: Map<string, number>, name: string): string {
  return String(cell(row, columns, name) ?? "").trim();
}
