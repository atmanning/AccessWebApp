/** Pure helpers that change a project document (used inside immer recipes). */
import {
  defaultFieldProps,
  isMultiValued,
  LOOKUP_TYPES,
  splitMulti,
  type FieldLookup,
  NAME_PATTERN,
  type Field,
  type FieldType,
  type ObjectKind,
  type ProjectDoc,
  type TableDef,
} from "../../../shared/model";
import { convertValue, parseInput } from "../engine/values";
import { outputNamesOf, renameColumnInExpr, renameColumnInSql, renameSourceInExpr, renameSourceInSql, sourcesOf } from "../engine/renameRefs";

export const newId = (prefix: string) => `${prefix}_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`;

export const KIND_LABEL: Record<ObjectKind, string> = { table: "Table", query: "Query", form: "Form", report: "Report", linked: "Linked Table", macro: "Macro" };
export const KIND_PLURAL: Record<ObjectKind, string> = { table: "Tables", query: "Queries", form: "Forms", report: "Reports", linked: "Linked Tables", macro: "Macros" };

export function objectsOf(doc: ProjectDoc, kind: ObjectKind): { id: string; name: string }[] {
  return { table: doc.tables, query: doc.queries, form: doc.forms, report: doc.reports, linked: doc.linkedTables ?? [], macro: doc.macros ?? [] }[kind];
}

export function findObject(doc: ProjectDoc, kind: ObjectKind, id: string) {
  return objectsOf(doc, kind).find((o) => o.id === id);
}

/** Tables and queries share one namespace in Access; forms and reports each have their own. */
function nameTaken(doc: ProjectDoc, kind: ObjectKind, name: string, exceptId?: string) {
  const lower = name.toLowerCase();
  // Tables, linked tables and queries share one namespace in Access; forms and reports each have their own.
  const pool = kind === "table" || kind === "query" || kind === "linked" ? [...doc.tables, ...doc.queries, ...(doc.linkedTables ?? [])] : objectsOf(doc, kind);
  return pool.some((o) => o.id !== exceptId && o.name.toLowerCase() === lower);
}

export function validateObjectName(doc: ProjectDoc, kind: ObjectKind, name: string, exceptId?: string): string | null {
  const n = name.trim();
  if (!n) return "Enter a name.";
  if (n.length > 64) return "Names can be up to 64 characters. Please shorten it.";
  if (!NAME_PATTERN.test(n)) return "Names can't contain a period (.), exclamation point (!), accent grave (`) or brackets ([ ]). Please remove them.";
  if (nameTaken(doc, kind, n, exceptId)) {
    return kind === "table" || kind === "query"
      ? `There's already a table or query called ${n}. Please choose a different name.`
      : `There's already a ${KIND_LABEL[kind].toLowerCase()} called ${n}. Please choose a different name.`;
  }
  return null;
}

export function uniqueObjectName(doc: ProjectDoc, kind: ObjectKind, base: string) {
  if (!nameTaken(doc, kind, base)) return base;
  const m = /^(.*?)(\d+)$/.exec(base);
  const stem = m ? m[1] : base;
  for (let i = m ? Number(m[2]) + 1 : 1; ; i++) {
    const n = `${stem}${i}`;
    if (!nameTaken(doc, kind, n)) return n;
  }
}

export function validateFieldName(table: TableDef, name: string, exceptId?: string): string | null {
  const n = name.trim();
  if (!n) return "Enter a field name.";
  if (!NAME_PATTERN.test(n)) return "Field names can be up to 64 characters and can't contain a period (.), exclamation point (!), accent grave (`) or brackets ([ ]).";
  if (table.fields.some((f) => f.id !== exceptId && f.name.toLowerCase() === n.toLowerCase())) {
    return `This table already has a field called ${n}. Please choose a different name.`;
  }
  return null;
}

export function uniqueFieldName(table: TableDef, base = "Field") {
  for (let i = 1; ; i++) {
    const n = `${base}${i}`;
    if (!table.fields.some((f) => f.name.toLowerCase() === n.toLowerCase())) return n;
  }
}

export function newTable(doc: ProjectDoc, name?: string): TableDef {
  const t: TableDef = {
    id: newId("t"),
    name: name ?? uniqueObjectName(doc, "table", "Table1"),
    fields: [{ id: newId("f"), name: "ID", type: "AutoNumber", primaryKey: true }],
    rows: [],
    nextAutoNumber: 1,
  };
  doc.tables.push(t);
  return t;
}

export function renameObject(doc: ProjectDoc, kind: ObjectKind, id: string, name: string) {
  const obj = findObject(doc, kind, id);
  if (!obj) return;
  const old = obj.name;
  obj.name = name;
  // Tables, linked tables and saved queries can all be sources in a query (Name AutoCorrect).
  if (kind === "table" || kind === "query" || kind === "linked") {
    for (const q of doc.queries) {
      q.sql = renameSourceInSql(q.sql, old, name);
      if (!q.design) continue;
      if (q.design.target === old) q.design.target = name;
      for (const c of q.design.columns) {
        if (c.expr || !c.table) c.field = renameSourceInExpr(c.field, old, name);
        if (c.criteria) c.criteria = renameSourceInExpr(c.criteria, old, name);
        if (c.or) c.or = c.or.map((x) => renameSourceInExpr(x, old, name));
        if (c.updateTo) c.updateTo = renameSourceInExpr(c.updateTo, old, name);
      }
      for (const j of q.design.joins ?? []) {
        if (j.t1 === old) j.t1 = name;
        if (j.t2 === old) j.t2 = name;
      }
      q.design.tables = q.design.tables.map((t) => (t === old ? name : t));
      for (const c of q.design.columns) if (c.table === old) c.table = name;
      if (q.design.boxes?.[old]) {
        q.design.boxes[name] = q.design.boxes[old];
        delete q.design.boxes[old];
      }
    }
  }
}

/** Removes an object and everything that only makes sense with it. */
export function deleteObject(doc: ProjectDoc, kind: ObjectKind, id: string) {
  if (kind === "table") {
    doc.tables = doc.tables.filter((t) => t.id !== id);
    doc.relationships = doc.relationships.filter((r) => r.fromTable !== id && r.toTable !== id);
  } else if (kind === "query") doc.queries = doc.queries.filter((q) => q.id !== id);
  else if (kind === "linked") doc.linkedTables = (doc.linkedTables ?? []).filter((t) => t.id !== id);
  else if (kind === "form") doc.forms = doc.forms.filter((f) => f.id !== id);
  else if (kind === "macro") doc.macros = (doc.macros ?? []).filter((m) => m.id !== id);
  else doc.reports = doc.reports.filter((r) => r.id !== id);
  if (doc.relationshipLayout?.[id]) delete doc.relationshipLayout[id];
  // Lookup fields that listed this table or query go back to plain text boxes.
  if (kind === "table" || kind === "query") {
    for (const t of doc.tables) for (const f of t.fields) if (f.lookup && f.lookup.rowSourceType === kind && f.lookup.rowSource === id) delete f.lookup;
  }
}

/** Objects whose record source is this table or query. */
export function dependents(doc: ProjectDoc, kind: ObjectKind, id: string): string[] {
  if (kind !== "table" && kind !== "query") return [];
  return [...doc.forms, ...doc.reports].filter((o) => o.source?.kind === kind && o.source?.id === id).map((o) => o.name);
}

export function renameField(doc: ProjectDoc, table: TableDef, fieldId: string, name: string) {
  const f = table.fields.find((x) => x.id === fieldId);
  if (!f || f.name === name) return;
  const old = f.name;
  f.name = name;
  renameColumnEverywhere(doc, { kind: "table", id: table.id, name: table.name }, old, name);
}

/** The fields a table or query (by lower-case name) is known to have, for telling whether an unqualified name could be theirs. */
function columnsOf(doc: ProjectDoc, lower: string): string[] {
  const t = doc.tables.find((x) => x.name.toLowerCase() === lower);
  if (t) return t.fields.map((x) => x.name);
  const q = doc.queries.find((x) => x.name.toLowerCase() === lower);
  if (q) return outputNamesOf(q.sql).filter((n): n is string => !!n);
  return [];
}

/**
 * Name AutoCorrect: a field of a table (or an output column of a query) was renamed from `old` to
 * `name`. Updates everything that refers to it: queries' SQL, design grids, expressions and
 * criteria; forms and reports based on it (bound controls, calculated controls, grouping, sorting,
 * charts, label templates); combo boxes, list boxes and lookup fields that list it; subform links.
 * A query that shows the field under its own name passes the rename on to whatever is based on it.
 */
export function renameColumnEverywhere(doc: ProjectDoc, source: { kind: "table" | "query"; id: string; name: string }, old: string, name: string, seen = new Set<string>()) {
  if (seen.has(source.id) || seen.size > 50) return;
  seen.add(source.id);
  const isSource = (s?: { kind: string; id: string }) => s?.kind === source.kind && s?.id === source.id;
  const otherHas = (lower: string, col: string) => columnsOf(doc, lower).some((c) => c.toLowerCase() === col.toLowerCase());

  for (const o of [...doc.forms, ...doc.reports]) {
    const bound = isSource(o.source);
    const expr = (e: string | undefined) => (e && bound ? renameColumnInExpr(e, old, name, { qualifiers: [source.name], unqualified: true }) : e);
    if (bound) {
      o.columns = o.columns.map((c) => (c === old ? name : c));
      if ("groupBy" in o && o.groupBy === old) o.groupBy = name;
      if ("sortBy" in o && o.sortBy === old) o.sortBy = name;
      if ("layout" in o && o.layout && "groups" in o.layout) {
        for (const g of o.layout.groups) g.field = g.field === old ? name : renameColumnInExpr(g.field, old, name, { unqualified: true });
        for (const x of o.layout.sorts) x.field = x.field === old ? name : renameColumnInExpr(x.field, old, name, { unqualified: true });
      }
      if ("labels" in o && o.labels) for (const line of o.labels.lines) line.text = renameColumnInExpr(line.text, old, name, { unqualified: true, bracketsOnly: true });
      if ("layout" in o && o.layout && "chart" in o.layout && o.layout.chart) {
        const ch = o.layout.chart;
        if (ch.category === old) ch.category = name;
        for (const se of ch.series) {
          if (se.field === old) se.field = name;
          if (se.label === old) se.label = name;
        }
      }
    }
    for (const c of ("layout" in o && o.layout?.controls) || []) {
      if (bound && c.field) {
        if (c.field === old) {
          if (c.label === old) c.label = name;
          if (c.type === "checkbox" && c.caption === old) c.caption = name;
          c.field = name;
        } else if (c.field.startsWith("=")) c.field = expr(c.field);
      }
      if (bound && c.defaultValue) c.defaultValue = expr(c.defaultValue);
      if (c.type === "subform") {
        const childSource = c.sourceForm ? doc.forms.find((x) => x.id === c.sourceForm)?.source : c.sourceObject ? { kind: "table", id: c.sourceObject } : undefined;
        if (isSource(childSource) && c.linkChild === old) c.linkChild = name;
        if (bound && c.linkMaster === old) c.linkMaster = name;
      }
      if (c.rowSourceType === source.kind && c.rowSource === source.id) {
        if (c.boundColumn === old) c.boundColumn = name;
        if (c.displayColumn === old) c.displayColumn = name;
      }
    }
  }
  // Lookup fields that list its values.
  for (const t of doc.tables) {
    for (const lf of t.fields) {
      if (lf.lookup?.rowSourceType === source.kind && lf.lookup.rowSource === source.id) {
        if (lf.lookup.boundColumn === old) lf.lookup.boundColumn = name;
        if (lf.lookup.displayColumn === old) lf.lookup.displayColumn = name;
      }
    }
  }
  // Queries, and what's based on them.
  const lower = source.name.toLowerCase();
  for (const q of doc.queries) {
    if (q.id === source.id) continue;
    const design = q.design;
    const inDesign = !!design && design.tables.some((t) => t.toLowerCase() === lower);
    const reads = sourcesOf(q.sql).has(lower);
    if (!reads && !inDesign && !(design?.target && design.target.toLowerCase() === lower)) continue;
    const r = renameColumnInSql(q.sql, source.name, old, name, otherHas);
    q.sql = r.sql;
    if (design) {
      const unqualified = inDesign && !design.tables.some((t) => t.toLowerCase() !== lower && otherHas(t.toLowerCase(), old));
      const ex = (e: string) => renameColumnInExpr(e, old, name, { qualifiers: [source.name], unqualified });
      for (const c of design.columns) {
        if (!c.expr && c.table.toLowerCase() === lower && c.field === old) c.field = name;
        else if (c.expr || !c.table) c.field = ex(c.field);
        if (c.criteria) c.criteria = ex(c.criteria);
        if (c.or) c.or = c.or.map(ex);
        if (c.updateTo) c.updateTo = ex(c.updateTo);
        if (c.appendTo === old && design.target?.toLowerCase() === lower) c.appendTo = name;
      }
      for (const j of design.joins ?? []) {
        if (j.t1.toLowerCase() === lower && j.f1 === old) j.f1 = name;
        if (j.t2.toLowerCase() === lower && j.f2 === old) j.f2 = name;
      }
    }
    if (r.outputRenamed) {
      if (q.columnWidths?.[old] !== undefined) {
        q.columnWidths[name] = q.columnWidths[old];
        delete q.columnWidths[old];
      }
      if (q.totalsRow?.kinds[old]) {
        q.totalsRow.kinds[name] = q.totalsRow.kinds[old];
        delete q.totalsRow.kinds[old];
      }
      renameColumnEverywhere(doc, { kind: "query", id: q.id, name: q.name }, old, name, seen);
    }
  }
}

/** Changes a field's type, converting existing data. Returns how many values were lost. */
/** Records of a multivalued field holding more than one value (lost if it stops allowing multiple values). */
export function countMultiValueRecords(table: TableDef, fieldId: string): number {
  return table.rows.filter((r) => splitMulti(r[fieldId]).length > 1).length;
}

/**
 * Sets a field's lookup, converting its data when Allow Multiple Values changes: single values
 * become one-value lists ("3"); turning it off keeps each record's first value. Relationships on a
 * multivalued field can't enforce referential integrity (as in Access), so that's turned off.
 * Returns what changed, for the status bar.
 */
export function setFieldLookup(doc: ProjectDoc, table: TableDef, fieldId: string, lookup: FieldLookup | undefined): { trimmed: number; unenforced: number } {
  const f = table.fields.find((x) => x.id === fieldId);
  if (!f) return { trimmed: 0, unenforced: 0 };
  const was = isMultiValued(f);
  if (lookup) f.lookup = lookup;
  else delete f.lookup;
  const now = isMultiValued(f);
  let trimmed = 0;
  let unenforced = 0;
  if (!was && now) {
    for (const r of table.rows) {
      const v = r[f.id];
      r[f.id] = v === null || v === undefined || v === "" ? null : String(v);
    }
    for (const rel of doc.relationships) {
      if (rel.enforce && ((rel.toTable === table.id && rel.toField === f.id) || (rel.fromTable === table.id && rel.fromField === f.id))) {
        rel.enforce = false;
        delete rel.cascadeUpdate;
        delete rel.cascadeDelete;
        unenforced++;
      }
    }
  } else if (was && !now) {
    for (const r of table.rows) {
      const parts = splitMulti(r[f.id]);
      if (parts.length > 1) trimmed++;
      const p = parts.length ? parseInput(f, parts[0]) : null;
      r[f.id] = p && p.ok ? p.value : null;
    }
  }
  return { trimmed, unenforced };
}

export function changeFieldType(table: TableDef, fieldId: string, type: FieldType): number {
  const f = table.fields.find((x) => x.id === fieldId);
  if (!f || f.type === type) return 0;
  const next: Field = {
    id: f.id,
    name: f.name,
    description: f.description,
    required: f.required,
    primaryKey: f.primaryKey,
    indexed: f.indexed,
    type,
    ...defaultFieldProps(type),
    // A lookup stays when the new type can have one (Short Text, Number).
    ...(f.lookup && LOOKUP_TYPES.includes(type) ? { lookup: f.lookup } : {}),
  };
  let lost = 0;
  if (type === "AutoNumber") {
    let n = 1;
    for (const r of table.rows) r[f.id] = n++;
    table.nextAutoNumber = n;
  } else {
    for (const r of table.rows) {
      const { value, lost: l } = convertValue(next, r[f.id]);
      if (l) lost++;
      r[f.id] = value;
    }
  }
  Object.keys(f).forEach((k) => delete (f as Record<string, unknown>)[k]);
  Object.assign(f, next);
  return lost;
}

export function countLostOnTypeChange(table: TableDef, fieldId: string, type: FieldType): number {
  const f = table.fields.find((x) => x.id === fieldId);
  if (!f || type === "AutoNumber") return 0;
  const next = { ...f, type, ...defaultFieldProps(type) } as Field;
  return table.rows.filter((r) => convertValue(next, r[f.id]).lost).length;
}

export function deleteField(doc: ProjectDoc, table: TableDef, fieldId: string) {
  const name = table.fields.find((f) => f.id === fieldId)?.name;
  table.fields = table.fields.filter((f) => f.id !== fieldId);
  // Indexes lose the field; one with no fields left goes.
  if (table.indexes) {
    for (const ix of table.indexes) ix.fields = ix.fields.filter((id) => id !== fieldId);
    table.indexes = table.indexes.filter((ix) => ix.fields.length > 0);
    if (!table.indexes.length) delete table.indexes;
  }
  // Lookups that stored or showed this field fall back to their defaults.
  for (const t of doc.tables) {
    for (const lf of t.fields) {
      if (lf.lookup?.rowSourceType === "table" && lf.lookup.rowSource === table.id) {
        if (lf.lookup.boundColumn === name) delete lf.lookup.boundColumn;
        if (lf.lookup.displayColumn === name) delete lf.lookup.displayColumn;
      }
    }
  }
  for (const r of table.rows) delete r[fieldId];
  doc.relationships = doc.relationships.filter(
    (r) => !(r.fromTable === table.id && r.fromField === fieldId) && !(r.toTable === table.id && r.toField === fieldId),
  );
}
