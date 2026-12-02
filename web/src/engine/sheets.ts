/** Linked Google Sheets: read (as CSV, through the server) into a read-only table. */
import type { LinkedTable, TableDef } from "../../../shared/model";
import { parseSheetUrl, type SheetCsv } from "../../../shared/sheets";
import { api } from "../api";
import { columnNames, parseCsv, squareUp, textToTable } from "../workspace/csv";

/** Several queries in a row (a form and its combo boxes, say) read a sheet once. */
const RECENT_MS = 30_000;
const recent = new Map<string, { at: number; data: Promise<SheetCsv> }>();

export function fetchSheet(url: string, fresh = false): Promise<SheetCsv> {
  const hit = recent.get(url);
  if (!fresh && hit && Date.now() - hit.at < RECENT_MS) return hit.data;
  const data = api.sheetCsv(url, fresh);
  recent.set(url, { at: Date.now(), data });
  data.catch(() => recent.delete(url));
  return data;
}

export interface SheetData {
  table: TableDef;
  title: string | null;
  /** e.g. "3 values didn't fit their column's type and are shown blank". */
  notes: string[];
}

/** Rows of CSV → a table, typed by guessing from the values (as importing does). */
export function sheetTable(csv: string, hasHeader: boolean, id: string, name: string): { table: TableDef; skipped: number } {
  const rows = squareUp(parseCsv(csv, ","));
  const header = hasHeader && rows.length ? rows[0] : (rows[0] ?? []).map((_, i) => `Field${i + 1}`);
  const body = hasHeader ? rows.slice(1) : rows;
  const t = textToTable(body, columnNames(header), { fieldId: (i) => `c${i}`, rowId: (i) => `${id}:${i}` });
  return { table: { id, name, fields: t.fields, rows: t.rows, nextAutoNumber: 1 }, skipped: t.skipped };
}

export async function loadSheetLink(link: LinkedTable, fresh = false): Promise<SheetData> {
  if (!link.sheetUrl || !parseSheetUrl(link.sheetUrl)) throw new Error("This link's Google Sheets address isn't valid. Delete the link and link the sheet again.");
  const r = await fetchSheet(link.sheetUrl, fresh);
  const { table, skipped } = sheetTable(r.csv, link.sheetHeader !== false, link.id, link.name);
  const notes = skipped ? [`${link.name}: ${skipped} value(s) didn't fit their column's type and are blank.`] : [];
  return { table, title: r.title, notes };
}
