import { defaultFieldProps, type CellValue, type Field, type FieldType, type Row } from "../../../shared/model";
import { parseAccessDate } from "../engine/accessSql";
import { formatValue, parseInput } from "../engine/values";
import { downloadBlob } from "../api";

/** RFC 4180 CSV parser (quoted fields, embedded commas/newlines, "" escapes). Also accepts tabs/semicolons. */
export function parseCsv(text: string, delimiter?: string): string[][] {
  const src = text.replace(/^﻿/, "");
  const firstLine = src.split(/\r?\n/, 1)[0] ?? "";
  const delim = delimiter ?? [",", "\t", ";"].map((d) => [d, firstLine.split(d).length] as const).sort((a, b) => b[1] - a[1])[0][0];
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
    } else if (c === '"' && field === "") quoted = true;
    else if (c === delim) {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((v) => v.trim() !== ""));
}

/** Guesses an Access type for a column of imported text, like the import wizard does. */
export function inferType(values: string[]): FieldType {
  const vals = values.map((v) => v.trim()).filter(Boolean);
  if (!vals.length) return "ShortText";
  if (vals.every((v) => /^(yes|no|true|false)$/i.test(v))) return "YesNo";
  if (vals.every((v) => /^-?\$\s?[\d,]*\.?\d+$/.test(v))) return "Currency";
  if (vals.every((v) => /^-?[\d,]*\.?\d+(e[-+]?\d+)?$/i.test(v) && !/^0\d/.test(v))) return "Number";
  if (vals.every((v) => parseAccessDate(v))) return "DateTime";
  if (vals.some((v) => v.length > 255)) return "LongText";
  return "ShortText";
}

export function exportCsv(name: string, columns: string[], rows: CellValue[][], fields?: (Field | undefined)[]) {
  const esc = (s: string) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  const cell = (v: CellValue, f?: Field) => {
    if (v === null || v === undefined) return "";
    if (f?.type === "Currency" && typeof v === "number") return String(v);
    if (f?.type === "DateTime") return String(v).replace("T", " ");
    return formatValue(f, v);
  };
  const lines = [columns.map(esc).join(","), ...rows.map((r) => r.map((v, i) => esc(cell(v, fields?.[i]))).join(","))];
  downloadBlob(new Blob(["﻿" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" }), `${name}.csv`);
}

/** Column names from a header row: Access-safe, never blank, never repeated. */
export function columnNames(header: string[]): string[] {
  return header.map((h, i) => {
    const clean = h.replace(/[.!`[\]]/g, "_").trim().slice(0, 64) || `Field${i + 1}`;
    return header.slice(0, i).some((x) => x.trim().toLowerCase() === h.trim().toLowerCase()) ? `${clean}_${i + 1}` : clean;
  });
}

/** Pads short rows so every row has the same number of cells. */
export function squareUp(rows: string[][]): string[][] {
  const width = Math.max(0, ...rows.map((r) => r.length));
  return rows.map((r) => (r.length < width ? [...r, ...Array(width - r.length).fill("")] : r));
}

export interface TextTable {
  fields: Field[];
  rows: Row[];
  /** Values that didn't fit their column's type and were left blank. */
  skipped: number;
}

/** True when a column of numbers needs Double: decimals, or too big for Long Integer. */
const needsDouble = (values: string[]) =>
  values.some((v) => {
    const n = Number(v.replace(/,/g, "").trim());
    return v.trim() !== "" && (!Number.isInteger(n) || Math.abs(n) > 2147483647);
  });

/**
 * Turns text rows into a table's fields and records: each column typed (as guessed, unless `types`
 * says), Short Text that's too long becomes Long Text, values that don't fit are left blank.
 */
export function textToTable(
  body: string[][],
  names: string[],
  opts: { types?: FieldType[]; fieldId: (i: number) => string; rowId: (i: number) => string; idField?: string },
): TextTable {
  const fields: Field[] = names.map((name, i) => {
    const values = body.map((r) => r[i] ?? "");
    let type = opts.types?.[i] ?? inferType(values);
    if (type === "ShortText" && values.some((v) => v.length > 255)) type = "LongText";
    const props = defaultFieldProps(type);
    if (type === "Number" && needsDouble(values)) props.numberSize = "Double";
    return { id: opts.fieldId(i), name, type, ...props } as Field;
  });
  let skipped = 0;
  const rows: Row[] = body.map((r, ri) => {
    const row: Row = { _id: opts.rowId(ri) };
    if (opts.idField) row[opts.idField] = ri + 1;
    fields.forEach((f, i) => {
      const p = parseInput(f, r[i] ?? "");
      if (!p.ok) skipped++;
      row[f.id] = p.ok ? p.value : null;
    });
    return row;
  });
  return { fields, rows, skipped };
}
