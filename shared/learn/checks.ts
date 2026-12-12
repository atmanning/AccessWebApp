import { FIELD_TYPE_LABELS, type CellValue, type ProjectDoc, type QueryDef, type TableDef } from "../model.js";
import type { Check, UiEvent } from "./types.js";

export interface CheckResult {
  ok: boolean;
  /** When not ok: what's still missing, in words a student can act on. */
  message?: string;
}

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
const same = (a: string, b: string) => norm(a) === norm(b);
/** "Start Date" and "StartDate" are both fine for a field the lesson calls StartDate. */
const sameLoose = (a: string, b: string) => norm(a).replace(/[\s_]/g, "") === norm(b).replace(/[\s_]/g, "");

const ok: CheckResult = { ok: true };
const no = (message: string): CheckResult => ({ ok: false, message });

export function findTable(doc: ProjectDoc, name: string): TableDef | undefined {
  return doc.tables.find((t) => same(t.name, name)) ?? doc.tables.find((t) => sameLoose(t.name, name));
}

function valueMatches(cell: CellValue | undefined, want: string | number | boolean): boolean {
  if (cell === null || cell === undefined) return false;
  if (typeof want === "boolean") {
    if (typeof cell === "boolean") return cell === want;
    if (typeof cell === "number") return (cell !== 0) === want;
    return ["true", "yes", "-1", "1", "on"].includes(cell.trim().toLowerCase()) === want;
  }
  if (typeof want === "number") return Number(cell) === want;
  const s = String(cell);
  // Dates are stored as ISO text; "2026-03-01" matches "2026-03-01T00:00:00".
  return same(s, want) || (/^\d{4}-\d{2}-\d{2}/.test(want) && s.startsWith(want));
}

function matchesUi(e: UiEvent, want: Record<string, unknown>): boolean {
  const ev = e as unknown as Record<string, unknown>;
  for (const [k, v] of Object.entries(want)) {
    const got = ev[k];
    if (typeof v === "string" && typeof got === "string") {
      if (!same(got, v)) return false;
    } else if (got !== v) return false;
  }
  return true;
}

/** The query's columns as a design grid, from Design View or (roughly) from its SQL. */
function queryColumns(q: QueryDef) {
  return q.design?.columns ?? [];
}

function queryUsesTable(q: QueryDef, table: string): boolean {
  if (q.design?.tables.some((t) => sameLoose(t, table))) return true;
  const sql = q.sql.toLowerCase();
  const t = norm(table);
  return sql.includes(`[${t}]`) || new RegExp(`\\b(from|join)\\s+${t.replace(/[^a-z0-9]/g, "\\$&")}\\b`).test(sql);
}

function queryShowsField(q: QueryDef, field: string): boolean {
  const cols = queryColumns(q);
  if (cols.length) return cols.some((c) => c.show && (sameLoose(c.field, field) || (c.alias && sameLoose(c.alias, field)) || c.field === "*"));
  const select = q.sql.split(/\bfrom\b/i)[0].toLowerCase();
  return select.includes(norm(field)) || select.includes("*");
}

function queryCriteria(q: QueryDef, field: string, pattern: RegExp): boolean {
  const cols = queryColumns(q);
  if (cols.some((c) => sameLoose(c.field, field) && [c.criteria, ...(c.or ?? [])].some((cr) => cr && pattern.test(cr.trim())))) return true;
  // SQL View: look in the WHERE clause for the field followed by something matching.
  const where = /\bwhere\b([\s\S]*?)(\bgroup\s+by\b|\border\s+by\b|\bhaving\b|;|$)/i.exec(q.sql)?.[1];
  if (!where) return false;
  const f = field.replace(/[^A-Za-z0-9]/g, "\\$&");
  const re = new RegExp(`\\[?${f}\\]?\\s*([^\\n]*?)(\\band\\b|\\bor\\b|\\)|$)`, "gi");
  for (const m of where.matchAll(re)) if (pattern.test(m[1].trim())) return true;
  return false;
}

function querySorted(q: QueryDef, field: string, dir: "ASC" | "DESC"): boolean {
  const cols = queryColumns(q);
  if (cols.length) return cols.some((c) => sameLoose(c.field, field) && c.sort === dir);
  const order = /\border\s+by\b([\s\S]*?)(;|$)/i.exec(q.sql)?.[1] ?? "";
  const f = field.replace(/[^A-Za-z0-9]/g, "\\$&");
  const m = new RegExp(`\\[?${f}\\]?\\s*(asc|desc)?`, "i").exec(order);
  return !!m && (dir === "DESC" ? m[1]?.toLowerCase() === "desc" : m[1]?.toLowerCase() !== "desc");
}

function sourceName(doc: ProjectDoc, src: { kind: "table" | "query"; id: string } | undefined) {
  if (!src) return "";
  return (src.kind === "table" ? doc.tables : doc.queries).find((o) => o.id === src.id)?.name ?? "";
}

/**
 * Checks one step against the database (and, for "ui" checks, the interface events the student
 * produced during this lesson).
 */
export function evaluateCheck(check: Check, doc: ProjectDoc, events: UiEvent[] = []): CheckResult {
  switch (check.kind) {
    case "all": {
      for (const c of check.checks) {
        const r = evaluateCheck(c, doc, events);
        if (!r.ok) return r;
      }
      return ok;
    }
    case "ui": {
      return events.some((e) => matchesUi(e, check.event)) ? ok : no(check.label ? `Not yet: ${check.label}.` : "Not done yet. Try it in the app.");
    }
    case "table": {
      return findTable(doc, check.table) ? ok : no(`There's no table named "${check.table}" yet. (Rename a table in the Navigation Pane: right-click it, then Rename, or select it and press F2.)`);
    }
    case "field": {
      const t = findTable(doc, check.table);
      if (!t) return no(`There's no table named "${check.table}" yet.`);
      const f = t.fields.find((x) => same(x.name, check.field)) ?? t.fields.find((x) => sameLoose(x.name, check.field));
      if (!f) return no(`The ${t.name} table doesn't have a field named "${check.field}" yet.`);
      if (check.type && f.type !== check.type) return no(`${f.name} is ${FIELD_TYPE_LABELS[f.type]}; it should be ${FIELD_TYPE_LABELS[check.type]}.`);
      if (check.primaryKey !== undefined && !!f.primaryKey !== check.primaryKey)
        return no(check.primaryKey ? `${f.name} isn't the primary key yet (the key symbol in Table Design).` : `${f.name} shouldn't be the primary key.`);
      if (check.required !== undefined && !!f.required !== check.required) return no(`${f.name}'s Required property should be ${check.required ? "Yes" : "No"}.`);
      if (check.size !== undefined && f.size !== check.size) return no(`${f.name}'s Field Size is ${f.size ?? 255}; it should be ${check.size}.`);
      if (check.defaultValue !== undefined && !valueMatches(f.defaultValue ?? null, check.defaultValue) && norm(f.defaultValue ?? "").replace(/"/g, "") !== norm(check.defaultValue))
        return no(`${f.name}'s Default Value should be ${check.defaultValue}.`);
      return ok;
    }
    case "rows": {
      const t = findTable(doc, check.table);
      if (!t) return no(`There's no table named "${check.table}".`);
      let rows = t.rows;
      const desc: string[] = [];
      if (check.where) {
        for (const [name, want] of Object.entries(check.where)) {
          const f = t.fields.find((x) => sameLoose(x.name, name));
          if (!f) return no(`The ${t.name} table doesn't have a field named "${name}".`);
          rows = rows.filter((r) => valueMatches(r[f.id], want));
          desc.push(`${f.name} = ${typeof want === "boolean" ? (want ? "Yes" : "No") : want}`);
        }
      }
      for (const name of check.filled ?? []) {
        const f = t.fields.find((x) => sameLoose(x.name, name));
        if (!f) return no(`The ${t.name} table doesn't have a field named "${name}".`);
        rows = rows.filter((r) => r[f.id] !== null && r[f.id] !== undefined && r[f.id] !== "");
        desc.push(`${f.name} filled in`);
      }
      const n = rows.length;
      const what = desc.length ? `records in ${t.name} with ${desc.join(" and ")}` : `records in ${t.name}`;
      if (check.min !== undefined && n < check.min)
        return no(check.min === 1 && desc.length ? `No ${what} yet.` : desc.length ? `Needs at least ${check.min} ${what} (found ${n}).` : `${t.name} needs at least ${check.min} records (it has ${n}).`);
      if (check.max !== undefined && n > check.max) return no(check.max === 0 ? `There ${n === 1 ? "is still a record" : `are still ${n} records`} in ${t.name} with ${desc.join(" and ")}.` : `Too many ${what}: ${n} (at most ${check.max}).`);
      return ok;
    }
    case "relationship": {
      const from = findTable(doc, check.from);
      const to = findTable(doc, check.to);
      if (!from || !to) return no(`Both ${check.from} and ${check.to} tables are needed.`);
      const ff = from.fields.find((f) => sameLoose(f.name, check.fromField));
      const tf = to.fields.find((f) => sameLoose(f.name, check.toField));
      const rel = doc.relationships.find(
        (r) =>
          (r.fromTable === from.id && r.toTable === to.id && r.fromField === ff?.id && r.toField === tf?.id) ||
          (r.fromTable === to.id && r.toTable === from.id && r.fromField === tf?.id && r.toField === ff?.id),
      );
      if (!rel) return no(`There's no relationship yet between ${from.name}.${check.fromField} and ${to.name}.${check.toField}. (Database Tools → Relationships, then drag one field onto the other.)`);
      if (check.enforce && !rel.enforce) return no(`The ${from.name}–${to.name} relationship exists, but Enforce Referential Integrity isn't ticked. (Double-click the line to edit it.)`);
      if (check.cascadeUpdate && !rel.cascadeUpdate) return no(`Cascade Update Related Fields isn't ticked on the ${from.name}–${to.name} relationship yet.`);
      return ok;
    }
    case "query": {
      const candidates = check.name ? doc.queries.filter((q) => sameLoose(q.name, check.name!)) : doc.queries;
      if (!candidates.length) return no(check.name ? `There's no query named "${check.name}" yet. (Rename it in the Navigation Pane: right-click → Rename.)` : "There's no query yet.");
      let best: CheckResult = no("Not yet.");
      for (const q of candidates) {
        const r = checkQuery(q, check);
        if (r.ok) return ok;
        best = r;
      }
      return best;
    }
    case "form": {
      const forms = doc.forms.filter((f) => !check.source || same(sourceName(doc, f.source), check.source));
      if (!forms.length) return no(check.source ? `There's no form based on ${check.source} yet.` : "There's no form yet.");
      if (check.titleIncludes) {
        const want = norm(check.titleIncludes);
        const titled = forms.some(
          (f) => norm(f.title).includes(want) || (f.layout?.controls ?? []).some((c) => c.section === "header" && c.type === "label" && norm(String((c as { caption?: string }).caption ?? "")).includes(want)),
        );
        if (!titled) return no(`The form's title doesn't say "${check.titleIncludes}" yet. (Design View: click the title label and type, or change Caption in the Property Sheet.)`);
      }
      return ok;
    }
    case "report": {
      const reports = doc.reports.filter((r) => !check.source || same(sourceName(doc, r.source), check.source));
      if (!reports.length) return no(check.source ? `There's no report based on ${check.source} yet.` : "There's no report yet.");
      if (check.groupBy) {
        const g = check.groupBy;
        const grouped = reports.some((r) => (r.groupBy && sameLoose(r.groupBy, g)) || (r.layout?.groups ?? []).some((x) => sameLoose(x.field, g)));
        if (!grouped) return no(`The report isn't grouped by ${g} yet. (Design View → Group & Sort → Add a group.)`);
      }
      return ok;
    }
  }
}

function checkQuery(q: QueryDef, check: Extract<Check, { kind: "query" }>): CheckResult {
  for (const t of check.tables ?? []) if (!queryUsesTable(q, t)) return no(`The query "${q.name}" doesn't use the ${t} table yet. (Query Design → Show Table.)`);
  for (const f of check.fields ?? []) if (!queryShowsField(q, f)) return no(`The query "${q.name}" doesn't show the ${f} field yet. (Double-click it in the table's field list.)`);
  for (const c of check.criteria ?? []) {
    if (!queryCriteria(q, c.field, new RegExp(c.pattern, "i"))) return no(`The query "${q.name}" needs criteria on ${c.field}: ${c.label}.`);
  }
  if (check.sort && !querySorted(q, check.sort.field, check.sort.dir))
    return no(`The query "${q.name}" should sort ${check.sort.field} ${check.sort.dir === "ASC" ? "Ascending" : "Descending"}.`);
  return ok;
}

/** True when the check depends only on the database (the server can verify it from the saved copy). */
export function isDocCheck(check: Check): boolean {
  if (check.kind === "ui") return false;
  if (check.kind === "all") return check.checks.every(isDocCheck);
  return true;
}

/** The database parts of a check (ui parts dropped), for server-side verification of mixed checks. */
export function docPart(check: Check): Check | null {
  if (check.kind === "ui") return null;
  if (check.kind === "all") {
    const parts = check.checks.map(docPart).filter((c): c is Check => !!c);
    return parts.length ? { kind: "all", checks: parts } : null;
  }
  return check;
}
