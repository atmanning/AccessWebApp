/**
 * Live results under Query Design's grid: the first records the query makes, refreshed a moment
 * after each change to the design, so you see what adding a field, a criteria or a join does without
 * switching views. Action queries show the records they would change. Read-only.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ProjectDoc, QueryDef, QueryType, TableDef } from "../../../shared/model";
import { designSql, type QueryDesign } from "../engine/queryDesign";
import { runQuery, type ResultSet } from "../engine/engine";
import { previewAction } from "../engine/actions";
import { loadLinkedTables } from "../engine/linked";
import { useWorkspace } from "../workspace/context";
import { Datasheet } from "./Datasheet";
import { useFieldLookups } from "./lookups";
import { numericColumn } from "./totals";

/** Records shown in the preview. */
export const PREVIEW_ROWS = 50;
const STORE_KEY = "aw.queryPreview";
/** Wait this long after the last change before running (typing a criteria shouldn't run it on every key). */
const DEBOUNCE_MS = 400;

const remembered = (fallback: boolean): boolean => {
  try {
    const v = localStorage.getItem(STORE_KEY);
    return v === null ? fallback : v === "1";
  } catch {
    return fallback;
  }
};

const ACTION_VERB: Partial<Record<QueryType, string>> = { delete: "delete", update: "change", append: "add", makeTable: "put in the new table" };

const NUMERIC = new Set(["Number", "Currency", "AutoNumber"]);

/**
 * Why a select query with criteria makes no records: the columns whose criteria, on its own, leaves
 * out every record (found by running the query without each one), with a note when a criteria can't
 * match its field's type ("Boston" for a number).
 */
export async function emptyReasons(doc: ProjectDoc, design: QueryDesign, queryId: string, extraTables: TableDef[]): Promise<string[]> {
  const withCriteria = design.columns.map((c, i) => ({ c, i })).filter(({ c }) => c.criteria?.trim() || c.or?.some((x) => x?.trim()));
  if (!withCriteria.length || withCriteria.length > 8) return [];
  const out: string[] = [];
  for (const { c, i } of withCriteria) {
    const name = c.alias || c.field;
    const field = doc.tables.find((t) => t.name === c.table)?.fields.find((f) => f.name === c.field);
    const crit = [c.criteria, ...(c.or ?? [])].filter((x) => x?.trim()).join(" or ");
    if (field && NUMERIC.has(field.type) && /^\s*(=|<>|<|>|<=|>=)?\s*"[^"]*"\s*$/.test(crit) && !/^\s*\S*\s*"-?[\d.,]+"\s*$/.test(crit)) {
      out.push(`${name} holds numbers, so the text ${crit.trim()} never matches it.`);
      continue;
    }
    const without = structuredClone(design);
    without.columns[i] = { ...without.columns[i], criteria: "", or: undefined };
    try {
      const r = await runQuery(doc, designSql(doc, without), { excludeQueryId: queryId, extraTables, maxRows: 1, preview: true });
      if (r.rows.length) out.push(`${name}'s criteria ${crit.trim()} leaves out every record.`);
    } catch {
      /* not this one */
    }
  }
  return out;
}

export function QueryPreview(props: { query: QueryDef; type: QueryType; problem: string | null; hasColumns: boolean; touch: boolean }) {
  const ws = useWorkspace();
  const [open, setOpen] = useState(() => remembered(!props.touch));
  const [result, setResult] = useState<ResultSet | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [tick, setTick] = useState(0);
  const [reasons, setReasons] = useState<string[]>([]);
  const runId = useRef(0);
  const action = !!ACTION_VERB[props.type];
  const ready = props.hasColumns && !props.problem && !!props.query.sql.trim();

  const toggle = () => {
    setOpen((o) => {
      try {
        localStorage.setItem(STORE_KEY, o ? "0" : "1");
      } catch {
        /* private window */
      }
      return !o;
    });
  };

  useEffect(() => {
    if (!open || !ready) return;
    const id = ++runId.current;
    setRunning(true);
    const timer = setTimeout(() => {
      let linked: TableDef[] = [];
      loadLinkedTables(ws.doc, ws.projectId, props.query.sql)
        .then(({ tables }) => {
          linked = tables;
          return action
            ? previewAction(ws.doc, props.query.sql, props.query.id, tables)
            : runQuery(ws.doc, props.query.sql, { excludeQueryId: props.query.id, extraTables: tables, maxRows: PREVIEW_ROWS, preview: true });
        })
        .then(async (r) => {
          if (id !== runId.current) return;
          setResult(r.rows.length > PREVIEW_ROWS ? { ...r, rows: r.rows.slice(0, PREVIEW_ROWS), total: r.total ?? r.rows.length } : r);
          setError(null);
          setReasons([]);
          // Nothing came back: say which criteria is responsible.
          if (!r.rows.length && !action && props.query.design && props.query.mode === "design") {
            const why = await emptyReasons(ws.doc, props.query.design, props.query.id, linked);
            if (id === runId.current) setReasons(why);
          }
        })
        .catch((e: Error) => id === runId.current && setError(e.message))
        .finally(() => id === runId.current && setRunning(false));
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
    // The tables' data matters too: a record typed in another tab shows up on the next change or Refresh.
  }, [props.query.sql, open, ready, tick]); // eslint-disable-line react-hooks/exhaustive-deps

  const fields = result?.fields ?? [];
  const lookups = useFieldLookups(ws.doc, fields);
  const columns = useMemo(
    () =>
      (result?.columns ?? []).map((c, i) => {
        const f = result!.fields[i];
        const calc = !f ? numericColumn(result!.rows.map((r) => r[i])) : null;
        return {
          key: `${i}:${c}`,
          label: c,
          field: f,
          lookup: f ? lookups[f.id] : undefined,
          ...(calc ? { numeric: true } : {}),
          readOnly: true,
          readOnlyReason: "This is a preview. Switch to Datasheet View to edit the results.",
          image: f?.type === "Image" ? { url: (id: string) => ws.imageUrl(id) } : undefined,
        };
      }),
    [result, lookups], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const getValue = useCallback((r: number, c: number) => result?.rows[r]?.[c] ?? null, [result]);

  const shown = result?.rows.length ?? 0;
  const total = result?.total;
  let summary = "";
  if (!ready) summary = "";
  else if (error) summary = "Can't show results yet";
  else if (result && action) summary = `${total ?? shown} record${(total ?? shown) === 1 ? "" : "s"} this query would ${ACTION_VERB[props.type]}`;
  else if (result?.crossJoin) summary = `First ${shown} records · about ${result.crossJoin.estimate.toLocaleString()} in all`;
  else if (result && total !== undefined && total > shown) summary = `First ${shown} of ${total.toLocaleString()} records`;
  else if (result) summary = shown === 0 ? "No records" : `${shown} record${shown === 1 ? "" : "s"}`;

  let body: React.ReactNode;
  if (!props.hasColumns) body = <div className="qd-preview-msg">Add fields to the grid and their results appear here as you work.</div>;
  else if (props.problem) body = <div className="qd-preview-msg warn">{props.problem}</div>;
  else if (error) body = <div className="qd-preview-msg warn">{error}</div>;
  else if (!result) body = <div className="qd-preview-msg">Running…</div>;
  else if (!shown)
    body = (
      <div className="qd-preview-msg">
        No records match.{" "}
        {reasons.length
          ? reasons.join(" ")
          : props.query.design?.columns.some((c) => c.criteria || c.or?.some(Boolean))
            ? "Check the Criteria rows: records must fit every criteria on the same row."
            : "The tables may be empty, or the joins may not match any records."}
      </div>
    );
  else
    body = (
      <Datasheet
        columns={columns}
        rowCount={shown}
        getValue={getValue}
        rowKey={(r) => String(r)}
        editable={false}
        emptyMessage="No records."
        onStatus={() => {}}
      />
    );

  return (
    <div className={`qd-preview ${open ? "open" : ""}`}>
      <div className="qd-preview-bar">
        <button className="qd-preview-toggle" onClick={toggle} aria-expanded={open} title={open ? "Hide the live preview" : "Show the query's results as you design it"}>
          <span aria-hidden="true">{open ? "▾" : "▸"}</span> Preview
        </button>
        {open && <span className="qd-preview-summary">{summary}</span>}
        {open && running && <span className="qd-preview-spin" aria-label="Updating" />}
        <span className="spacer" />
        {open && ready && (
          <button className="link" onClick={() => setTick((n) => n + 1)} title="Run the preview again (for example after changing the tables' data)">
            Refresh
          </button>
        )}
      </div>
      {open && <div className="qd-preview-body">{body}</div>}
    </div>
  );
}
