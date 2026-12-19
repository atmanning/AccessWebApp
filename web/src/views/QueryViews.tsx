import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useLayout } from "../ui/layout";
import { NAME_PATTERN, QUERY_TYPE_LABELS, TOTAL_OPTIONS, type CellValue, type QueryColumn, type QueryDef, type QueryType, type TableDef } from "../../../shared/model";
import { runQuery, type ResultSet } from "../engine/engine";
import { previewAction } from "../engine/actions";
import { loadLinkedTables } from "../engine/linked";
import { isActionType } from "../engine/statements";
import { designJoins, designProblem, designSql, relationshipJoins, type DesignJoin, type JoinKind, type QueryDesign } from "../engine/queryDesign";
import { ComboBox, type ComboOption } from "../ui/ComboBox";
import { Modal, useDialogs } from "../ui/dialogs";
import { KeyIcon, LinkedTableIcon, QueryIcon, TableIcon } from "../ui/icons";
import { useCommands, useWorkspace } from "../workspace/context";
import { useRecordEditing } from "../workspace/useTableEditing";
import { useRunAction } from "../workspace/useRunAction";
import { QUERY_TYPE_ICONS, typeOfQuery } from "../workspace/queryKinds";
import { parseInput } from "../engine/values";
import { exportCsv } from "../workspace/csv";
import { numericColumn } from "./totals";
import { Datasheet, type DatasheetHandle } from "./Datasheet";
import { readSqlDesign, sourceFieldNames, type SqlReadState } from "./sqlDesignReader";
import { useFieldLookups } from "./lookups";
import { useRowHeight } from "./useRowHeight";
import { QueryPreview } from "./QueryPreview";

/** Runs a query and shows the results read-only. */
export function QueryDatasheet({ query, tabKey }: { query: QueryDef; tabKey: string }) {
  const ws = useWorkspace();
  const { commitTo, deleteFrom } = useRecordEditing();
  const [result, setResult] = useState<ResultSet | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(true);
  /** "Show all records" for a query that pairs up big unjoined tables. */
  const [allowCrossJoin, setAllowCrossJoin] = useState(false);
  const grid = useRef<DatasheetHandle>(null);
  // Linked tables fetched for this run, reused when recalculating after an edit.
  const linkedRef = useRef<TableDef[]>([]);
  const recalc = useRef(false);

  // Like Access, results are fetched when the query opens (or on Refresh All) and edits update
  // them in place, so a record you change doesn't vanish just because it no longer matches.
  useEffect(() => {
    let cancelled = false;
    setRunning(true);
    const action = isActionType(typeOfQuery(query));
    let linkedNotes: string[] = [];
    // Linked tables (MySQL or other databases) the query uses are fetched first (see engine/linked.ts).
    loadLinkedTables(ws.doc, ws.projectId, query.sql)
      .then(({ tables, notes }) => {
        linkedNotes = notes;
        linkedRef.current = tables;
        return action
          ? previewAction(ws.doc, query.sql, query.id, tables)
          : runQuery(ws.doc, query.sql, { excludeQueryId: query.id, editable: true, extraTables: tables, allowCrossJoin });
      })
      .then((r) => {
        if (cancelled) return;
        setResult(r);
        setError(null);
        if (linkedNotes.length) return ws.setStatus(linkedNotes.join(" "));
        ws.setStatus(
          action
            ? `Preview: the ${r.rows.length} record(s) this ${QUERY_TYPE_LABELS[typeOfQuery(query)].toLowerCase()} query will ${typeOfQuery(query) === "delete" ? "delete" : typeOfQuery(query) === "update" ? "change" : "add"}. Click Run to apply it.`
            : r.rows.length >= 50_000
              ? "Showing the first 50,000 records."
              : "",
        );
      })
      .catch((e: Error) => !cancelled && (setError(e.message), setResult(null)))
      .finally(() => !cancelled && setRunning(false));
    return () => {
      cancelled = true;
    };
  }, [query.sql, query.id, allowCrossJoin]); // eslint-disable-line react-hooks/exhaustive-deps

  // View-only users see results read-only.
  const edit = result?.edit?.ok && !ws.readOnly ? result.edit : null;
  // Columns that come straight from a table field: their real field, so lookups show names with a drop-down.
  const info = result?.edit?.ok ? result.edit : null;
  const sourceFields = useMemo(
    () =>
      (result?.columns ?? []).map((_, i) => {
        const m = info?.columns[i];
        return m ? ws.doc.tables.find((t) => t.id === info!.tables[m.source].id)?.fields.find((f) => f.id === m.fieldId) : undefined;
      }),
    [result, ws.doc.tables], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const lookups = useFieldLookups(ws.doc, sourceFields);
  const columns = useMemo(
    () =>
      (result?.columns ?? []).map((c, i) => {
        const editable = !!edit?.columns[i];
        const sf = sourceFields[i];
        // A calculated column of numbers: right-aligned, and two decimals unless they're all whole.
        const calc = !sf && !result?.fields[i] ? numericColumn(result!.rows.map((r) => r[i])) : null;
        return {
          ...(calc ? { numeric: true } : {}),
          ...(calc === "decimal" ? { format: twoDecimals } : {}),
          key: `${i}:${c}`,
          label: c,
          field: sf ?? result?.fields[i],
          lookup: sf ? lookups[sf.id] : undefined,
          image:
            (sf ?? result?.fields[i])?.type === "Image"
              ? { url: (id: string) => ws.imageUrl(id), ...(editable ? { upload: ws.uploadImage } : {}) }
              : undefined,
          readOnly: !editable,
          readOnlyReason: edit
            ? `'${c}' is calculated by the query, so it can't be edited.`
            : result?.edit && !result.edit.ok
              ? result.edit.reason
              : undefined,
        };
      }),
    [result, edit, sourceFields, lookups],
  );
  const getValue = useCallback((r: number, c: number) => result?.rows[r]?.[c] ?? null, [result]);
  const savedWidths = useMemo(
    () => Object.fromEntries(columns.flatMap((c) => (query.columnWidths?.[c.label] ? [[c.key, query.columnWidths[c.label]]] : []))),
    [columns], // eslint-disable-line react-hooks/exhaustive-deps
  );

  /** Writes one cell back to its table, then updates every result cell showing that same value. */
  const onCommit = (row: number | "new", col: number, input: string | boolean): string | null => {
    if (!edit || !result || row === "new") return "This record can't be edited.";
    const map = edit.columns[col];
    if (!map) return columns[col].readOnlyReason ?? "This field can't be edited.";
    const table = ws.doc.tables.find((t) => t.id === edit.tables[map.source].id);
    const rowId = edit.rowIds[row][map.source];
    const rowIdx = table && rowId ? table.rows.findIndex((r) => r._id === rowId) : -1;
    if (!table || rowIdx < 0) return "This record was deleted. Click Refresh All to update the results.";
    const err = commitTo(table, rowIdx, map.fieldId, input);
    if (err) return err;
    const field = table.fields.find((f) => f.id === map.fieldId)!;
    const parsed = parseInput(field, input);
    const value = parsed.ok ? parsed.value : null;
    setResult((prev) => {
      if (!prev?.edit?.ok) return prev;
      const e = prev.edit;
      const rows = prev.rows.map((r, ri) => {
        let copy: typeof r | null = null;
        e.columns.forEach((m, ci) => {
          if (m && e.tables[m.source].id === table.id && m.fieldId === map.fieldId && e.rowIds[ri][m.source] === rowId) {
            copy ??= [...r];
            copy[ci] = value;
          }
        });
        return copy ?? r;
      });
      return { ...prev, rows };
    });
    // Calculated columns (e.g. [FirstName] & " " & [LastName]) are refreshed once the edit is saved.
    if (edit.columns.some((m) => !m)) recalc.current = true;
    return null;
  };

  // After an edit, rerun the query and refresh the calculated cells of the records already shown,
  // keeping them in place (Access recalculates a record when it's saved, without requerying).
  useEffect(() => {
    if (!recalc.current || !result?.edit?.ok) return;
    recalc.current = false;
    let cancelled = false;
    runQuery(ws.doc, query.sql, { excludeQueryId: query.id, editable: true, extraTables: linkedRef.current, allowCrossJoin })
      .then((fresh) => {
        if (cancelled || !fresh.edit?.ok || fresh.columns.length !== result.columns.length) return;
        const freshIds = (fresh.edit as Extract<NonNullable<ResultSet["edit"]>, { ok: true }>).rowIds;
        const byKey = new Map(fresh.rows.map((r, i) => [freshIds[i].join("|"), r]));
        setResult((prev) => {
          if (!prev?.edit?.ok) return prev;
          const e = prev.edit;
          const rows = prev.rows.map((r, i) => {
            const f = byKey.get(e.rowIds[i].join("|"));
            if (!f) return r;
            let copy: typeof r | null = null;
            e.columns.forEach((m, ci) => {
              if (!m && f[ci] !== r[ci]) (copy ??= [...r])[ci] = f[ci];
            });
            return copy ?? r;
          });
          return { ...prev, rows };
        });
      })
      .catch(() => {
        /* the results keep their old values; Refresh All recalculates */
      });
    return () => {
      cancelled = true;
    };
  }, [ws.doc]); // eslint-disable-line react-hooks/exhaustive-deps

  const onDeleteRows = async (rows: number[]) => {
    if (!edit || !result) return;
    if (edit.tables.length !== 1) {
      ws.setStatus("Records can only be deleted from a query that uses a single table. Delete them from the table instead.", "error");
      return;
    }
    const table = ws.doc.tables.find((t) => t.id === edit.tables[0].id);
    if (!table) return;
    const ids = new Set(rows.map((r) => edit.rowIds[r][0]));
    const indexes = table.rows.flatMap((r, i) => (ids.has(r._id as string) ? [i] : []));
    if (await deleteFrom(table, indexes)) {
      setResult((prev) => {
        if (!prev?.edit?.ok) return prev;
        const e = prev.edit;
        const keep = prev.rows.map((_, i) => !ids.has(e.rowIds[i][0]));
        return { ...prev, rows: prev.rows.filter((_, i) => keep[i]), edit: { ...e, rowIds: e.rowIds.filter((_, i) => keep[i]) } };
      });
    }
  };

  // Row height is saved with the query.
  const { rowHeight, saveRowHeight, askRowHeight } = useRowHeight(query.rowHeight, (h) =>
    ws.update((d) => {
      const q = d.queries.find((x) => x.id === query.id);
      if (!q) return;
      if (h === undefined) delete q.rowHeight;
      else q.rowHeight = h;
    }),
  );

  const runAction = useRunAction();
  // Home > Totals: the Total row, saved with the query (each column's total by its name).
  const totalsRow = query.totalsRow;
  const setTotals = (fn: (t: NonNullable<QueryDef["totalsRow"]>) => void) =>
    ws.update((d) => {
      const q = d.queries.find((x) => x.id === query.id);
      if (!q) return;
      q.totalsRow ??= { show: false, kinds: {} };
      fn(q.totalsRow);
    });
  const totalsByKey = useMemo(
    () => (totalsRow ? { show: totalsRow.show, kinds: Object.fromEntries(columns.flatMap((c) => (totalsRow.kinds[c.label] ? [[c.key, totalsRow.kinds[c.label]]] : []))) } : undefined),
    [totalsRow, columns],
  );

  useCommands(tabKey, {
    run: () => void runAction(query),
    rowHeight: () => void askRowHeight(),
    toggleDatasheetTotals: ws.readOnly ? undefined : () => setTotals((t) => void (t.show = !t.show)),
    datasheetTotals: !!totalsRow?.show,
    sortAsc: () => grid.current?.sort("ASC"),
    sortDesc: () => grid.current?.sort("DESC"),
    removeSort: () => grid.current?.sort(null),
    find: () => grid.current?.focusFind(),
    deleteRecord: edit ? () => grid.current?.deleteSelected() : undefined,
    exportText: () => result && exportCsv(query.name, result.columns, result.rows, result.fields),
  });

  if (error) {
    return (
      <div className="query-error">
        <strong>The query couldn't run.</strong>
        <p>{error}</p>
        <p className="muted">Switch to SQL View or Design View to fix it.</p>
      </div>
    );
  }
  if (!result) return <div className="empty-view">{running ? "Running query…" : ""}</div>;
  const cross = result.crossJoin;
  return (
    <div className="linked-view">
      {cross && (
        <div className="cross-join-bar" role="alert">
          <span className="cross-join-icon" aria-hidden>⚠</span>
          <span>
            <strong>{cross.limited ? `Showing only the first ${result.rows.length.toLocaleString()} records.` : "This query may make a very large number of records."}</strong> {cross.message}
          </span>
          {cross.limited ? (
            <button disabled={running} onClick={() => setAllowCrossJoin(true)} title="Run the query in full (up to 50,000 records). This can take a while.">
              Show all
            </button>
          ) : allowCrossJoin ? (
            <button disabled={running} onClick={() => setAllowCrossJoin(false)}>Show first 100</button>
          ) : null}
        </div>
      )}
    <Datasheet
      ref={grid}
      columns={columns}
      rowCount={result.rows.length}
      getValue={getValue}
      rowKey={(r) => String(r)}
      editable={!!edit}
      allowNew={false}
      onCommit={onCommit}
      onDeleteRows={(rows) => void onDeleteRows(rows)}
      emptyMessage="The query returned no records."
      onStatus={ws.setStatus}
      savedWidths={savedWidths}
      rowHeight={rowHeight}
      onRowHeightChange={saveRowHeight}
      totals={totalsByKey}
      onTotalKind={
        ws.readOnly
          ? undefined
          : (key, kind) => {
              const label = columns.find((c) => c.key === key)?.label;
              if (!label) return;
              setTotals((t) => {
                if (kind) t.kinds[label] = kind;
                else delete t.kinds[label];
              });
            }
      }
      onWidthsChange={(w) => {
        if (ws.readOnly) return;
        // Stored by column name so they survive changes to the query's SQL.
        const byName = Object.fromEntries(columns.filter((c) => w[c.key]).map((c) => [c.label, w[c.key]]));
        ws.update((d) => {
          const q = d.queries.find((x) => x.id === query.id);
          if (q) q.columnWidths = byName;
        });
      }}
    />
    </div>
  );
}

export function QuerySqlView({ query, tabKey }: { query: QueryDef; tabKey: string }) {
  const ws = useWorkspace();
  const [text, setText] = useState(query.sql);
  const latest = useRef(text);
  latest.current = text;

  useEffect(() => setText(query.sql), [query.sql]);

  const commit = useCallback(() => {
    if (latest.current === query.sql) return;
    const sql = latest.current;
    ws.update((d) => {
      const q = d.queries.find((x) => x.id === query.id)!;
      q.sql = sql;
      q.mode = "sql";
    });
  }, [query.sql, query.id, ws]);

  // Save edits when the tab closes or switches view.
  useEffect(() => () => commit(), []); // eslint-disable-line react-hooks/exhaustive-deps

  const runAction = useRunAction();
  const run = async () => {
    commit();
    if (!(await runAction(query, latest.current))) ws.setTabView(tabKey, "datasheet");
  };
  useCommands(tabKey, { run });

  return (
    <div className="sql-view">
      <textarea
        className="sql-editor"
        value={text}
        spellCheck={false}
        aria-label="SQL"
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key === "Enter") void run();
        }}
      />
      <div className="sql-hint">
        Access SQL: use [Brackets] for names, "text" or 'text', #12/31/2026# for dates, &amp; to join text, Like "A*" wildcards.
        Functions such as IIf, Nz, Left, Mid, Len, UCase, Year and Now work. UPDATE, DELETE, INSERT INTO, SELECT … INTO and
        TRANSFORM … PIVOT queries run too. Ctrl+Enter runs the query.
      </div>
    </div>
  );
}

const TOTAL_COMBO = TOTAL_OPTIONS.map((t) => ({ value: t, label: t }));
const CROSSTAB_OPTIONS: ComboOption<NonNullable<QueryColumn["crosstab"]>>[] = [
  { value: "", label: "(not shown)" },
  { value: "row", label: "Row Heading" },
  { value: "column", label: "Column Heading" },
  { value: "value", label: "Value" },
];

function QueryTypeIcon({ type }: { type: QueryType }) {
  const Icon = QUERY_TYPE_ICONS[type];
  return <Icon size={16} />;
}

function AppendTargetDialog(props: { current?: string; onClose: () => void; onPick: (table: string) => void }) {
  const ws = useWorkspace();
  const tables = ws.doc.tables.map((t) => t.name);
  const [picked, setPicked] = useState(props.current ?? tables[0] ?? "");
  return (
    <Modal
      title="Append"
      onClose={props.onClose}
      width={380}
      footer={
        <>
          <button className="primary" disabled={!picked} onClick={() => props.onPick(picked)}>OK</button>
          <button onClick={props.onClose}>Cancel</button>
        </>
      }
    >
      <p>Append to table:</p>
      <ComboBox className="text-input" value={picked} ariaLabel="Table Name" options={tables.map((t) => ({ value: t, label: t }))} onChange={setPicked} />
      <p className="small muted" style={{ marginTop: 10 }}>Then pick each column's target field in the Append To row. Fields with matching names are filled in for you.</p>
    </Modal>
  );
}

const SORT_OPTIONS: ComboOption<QueryColumn["sort"]>[] = [
  { value: "", label: "(not sorted)" },
  { value: "ASC", label: "Ascending" },
  { value: "DESC", label: "Descending" },
];

const EMPTY_COL: QueryColumn = { table: "", field: "", show: true, sort: "", criteria: "" };

export function QueryDesignView({ query, tabKey }: { query: QueryDef; tabKey: string }) {
  const { touch } = useLayout();
  const ws = useWorkspace();
  const dialogs = useDialogs();
  const runAction = useRunAction();
  const [showTables, setShowTables] = useState(false);
  const [appendPicker, setAppendPicker] = useState(false);
  // Column selection/move/resize state (kept above the early return: hooks must always run).
  const [selectedCol, setSelectedCol] = useState<number | null>(null);
  const [dropAt, setDropAt] = useState<number | null>(null);
  const [liveWidths, setLiveWidths] = useState<Record<number, number>>({});
  const dragFrom = useRef<number | null>(null);
  const gridRef = useRef<HTMLDivElement>(null);

  // A query last changed in SQL View: read its SQL into the grid (checked against its results).
  const savedGenerated = useMemo(() => (query.design ? designSql(ws.doc, query.design) : ""), [ws.doc, query.design]);
  const needsRead = query.mode === "sql" && query.sql.trim() !== savedGenerated.trim();
  const [read, setRead] = useState<SqlReadState | null>(null);
  useEffect(() => {
    if (!needsRead) return setRead(null);
    let cancelled = false;
    setRead({ status: "reading" });
    readSqlDesign(ws.doc, ws.projectId, query).then((r) => !cancelled && setRead(r));
    return () => {
      cancelled = true;
    };
  }, [needsRead, query.sql]); // eslint-disable-line react-hooks/exhaustive-deps
  const fromSql = needsRead && read?.status === "ok" ? read.design : null;

  const design: QueryDesign = fromSql ?? query.design ?? { tables: [], columns: [] };
  const type: QueryType = design.type ?? "select";
  const totalsOn = type === "crosstab" || (!!design.totals && (type === "select" || type === "makeTable" || type === "append"));
  const sqlDiverged = needsRead && !fromSql;
  const problem = designProblem(ws.doc, design);
  const appendTable = type === "append" ? ws.doc.tables.find((t) => t.name === design.target) : undefined;

  const setDesign = (fn: (dz: QueryDesign) => void) =>
    ws.update((d) => {
      const q = d.queries.find((x) => x.id === query.id)!;
      // The first change to a design read from SQL starts from that design.
      if (fromSql) q.design = structuredClone(fromSql);
      q.design ??= { tables: [], columns: [] };
      fn(q.design);
      q.design.columns = q.design.columns.filter((c) => c.field);
      q.sql = designSql(d, q.design);
      q.mode = "design";
    });

  /** Append To defaults to the target field with the same name, like Access. */
  const autoAppendTo = (dz: QueryDesign, target?: string) => {
    const t = ws.doc.tables.find((x) => x.name === (target ?? dz.target));
    for (const c of dz.columns) {
      if (c.field === "*" || !t) continue;
      c.appendTo = t.fields.find((f) => f.name.toLowerCase() === c.field.toLowerCase() && f.type !== "AutoNumber")?.name ?? c.appendTo;
    }
  };

  const setQueryType = async (next: QueryType) => {
    if (next === "makeTable") {
      const name = await dialogs.prompt(
        "Make Table",
        "Table Name (an existing table with this name is replaced when the query runs):",
        design.target ?? `${query.name} Table`.slice(0, 64),
        (v) => (!v.trim() ? "Enter a table name." : !NAME_PATTERN.test(v.trim()) ? "Names can't contain . ! ` [ or ]." : ws.doc.queries.some((q) => q.name.toLowerCase() === v.trim().toLowerCase()) ? "A query has that name." : null),
      );
      if (!name) return;
      setDesign((dz) => {
        dz.type = "makeTable";
        dz.target = name;
      });
    } else if (next === "append") {
      setAppendPicker(true);
      return;
    } else {
      setDesign((dz) => {
        dz.type = next;
        delete dz.target; // only Make Table and Append have a target table
        if (next === "crosstab") for (const c of dz.columns) c.total ??= "Group By";
      });
    }
    ws.setStatus(`${QUERY_TYPE_LABELS[next]} query.${next === "select" || next === "crosstab" ? "" : " Datasheet View previews the records it changes; click Run to apply it."}`);
  };

  const run = async () => {
    if (problem) return ws.setStatus(problem, "error");
    if (!(await runAction(query))) ws.setTabView(tabKey, "datasheet");
  };

  useCommands(tabKey, {
    run,
    showTable: () => setShowTables(true),
    setQueryType,
    queryType: type,
    totals: totalsOn,
    toggleTotals:
      type === "select" || type === "makeTable" || type === "append"
        ? () =>
            setDesign((dz) => {
              dz.totals = !dz.totals;
            })
        : undefined,
  });

  useEffect(() => {
    if (!sqlDiverged && design.tables.length === 0 && ws.doc.tables.length) setShowTables(true);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- Join lines between the field lists, like Access draws them ----
  const lastPointer = useRef("mouse");
  // The join line that's selected (Delete removes it) and the one open in Join Properties.
  const [selectedJoin, setSelectedJoin] = useState<string | null>(null);
  const [joinProps, setJoinProps] = useState<DesignJoin | null>(null);
  // The field being dragged onto another table's field to join them.
  const dragField = useRef<{ table: string; field: string } | null>(null);
  const tablesRef = useRef<HTMLDivElement>(null);
  const joins = useMemo(() => designJoins(ws.doc, design.tables, design.joins).joins, [ws.doc, design.tables, design.joins]);
  // Field names of linked tables (MySQL or another database), read from their source.
  const linkedFields = useLinkedFields(design.tables);
  const fieldsOf = (t: string): { id: string; name: string; primaryKey?: boolean }[] | undefined => {
    const local = ws.doc.tables.find((x) => x.name === t);
    if (local) return local.fields;
    const l = linkedFields[t.toLowerCase()];
    return l && "fields" in l ? l.fields : undefined;
  };
  const [lines, setLines] = useState<JoinLine[]>([]);
  const [lineBox, setLineBox] = useState({ w: 0, h: 0 });
  // A field list being moved or resized (shown live, saved on release as one undo step).
  const [boxDrag, setBoxDrag] = useState<{ table: string; box: QdBox } | null>(null);
  // Design grid height while its splitter is dragged.
  const [gridLive, setGridLive] = useState<number | null>(null);
  useLayoutEffect(() => {
    const box = tablesRef.current;
    if (!box) return;
    const measure = () => {
      // The canvas reaches past the furthest field list (not from scrollWidth, which includes
      // the lines' own drawing and would never shrink).
      let w = 0;
      let h = 0;
      box.querySelectorAll<HTMLElement>(".field-list").forEach((el) => {
        w = Math.max(w, el.offsetLeft + el.offsetWidth);
        h = Math.max(h, el.offsetTop + el.offsetHeight);
      });
      setLineBox({ w: Math.max(box.clientWidth, w + 40), h: Math.max(box.clientHeight, h + 24) });
      setLines(measureJoinLines(box, joins));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(box);
    box.querySelectorAll(".field-list").forEach((el) => ro.observe(el));
    // Scrolling the pane or a field list moves the fields; scroll events don't bubble, so capture.
    box.addEventListener("scroll", measure, true);
    return () => {
      ro.disconnect();
      box.removeEventListener("scroll", measure, true);
    };
  }, [joins, sqlDiverged, boxDrag, design.boxes, design.tables]);

  if (sqlDiverged) {
    if (!read || read.status === "reading") return <div className="empty-view">Reading the SQL into Design View…</div>;
    return (
      <div className="query-error">
        <strong>Design View can't show this query's SQL yet.</strong>
        <p>{read.status === "failed" ? read.reason : ""}</p>
        <p>You can keep working in SQL View, or start again in the design grid (your SQL will be replaced).</p>
        <div className="button-row">
          <button className="primary" onClick={() => ws.setTabView(tabKey, "sql")}>Go to SQL View</button>
          <button
            onClick={async () => {
              if (await dialogs.confirm("Microsoft Access Web", "Replace the SQL with the query from the design grid?", { okLabel: "Replace" })) {
                setDesign(() => {});
              }
            }}
          >
            Use the design grid
          </button>
        </div>
      </div>
    );
  }

  /** The Criteria box's example, for the column's kind of field. */
  const criteriaExample = (c: QueryColumn): string => {
    if (!c.field || c.field === "*" || c.total === "Count") return c.total === "Count" ? "e.g. >10" : "";
    if (c.expr) return "";
    const type = (fieldsOf(c.table)?.find((f) => f.name.toLowerCase() === c.field.toLowerCase()) as { type?: string } | undefined)?.type;
    if (c.total === "Sum" || c.total === "Avg") return "e.g. >10";
    switch (type) {
      case "Number":
      case "AutoNumber":
      case "Currency":
        return "e.g. >10";
      case "DateTime":
        return "e.g. > #11/18/26#";
      case "YesNo":
        return "e.g. True";
      case "ShortText":
      case "LongText":
        return 'e.g. Like "B*"';
      default:
        return "";
    }
  };

  const fieldOptions = design.tables.flatMap((t) => {
    const fields = fieldsOf(t);
    return fields ? [{ table: t, field: "*" }, ...fields.map((f) => ({ table: t, field: f.name }))] : [];
  });
  /** Count(*): a * column that's a total, which can be sorted and given criteria. */
  const isStarTotal = (c: QueryColumn) => totalsOn && !!c.total && c.total !== "Group By" && c.total !== "Where";
  // "or:" criteria rows: the ones in use plus one empty row to type in.
  const orRows = Array.from({ length: Math.min(20, 1 + Math.max(0, ...design.columns.map((c) => c.or?.length ?? 0))) }, (_, r) => r);
  const cols = [...design.columns];
  while (cols.length < Math.max(8, design.columns.length + 2)) cols.push(EMPTY_COL);

  const addField = (table: string, field: string) =>
    setDesign((dz) => {
      const firstEmpty = dz.columns.findIndex((c) => !c.field);
      const col: QueryColumn = { ...EMPTY_COL, table, field, ...(dz.type === "crosstab" ? { total: "Group By" as const } : {}) };
      if (firstEmpty >= 0) dz.columns[firstEmpty] = col;
      else dz.columns.push(col);
      if (dz.type === "append") autoAppendTo(dz);
    });

  const setCol = (i: number, patch: Partial<QueryColumn>) =>
    setDesign((dz) => {
      while (dz.columns.length <= i) dz.columns.push({ ...EMPTY_COL });
      Object.assign(dz.columns[i], patch);
      if (!dz.columns[i].field) dz.columns.splice(i, 1);
    });

  // ---- Selecting, moving and resizing grid columns (the grey bar above each column) ----
  const used = design.columns.length;
  const widthOf = (i: number) => liveWidths[i] ?? cols[i]?.width ?? 130;

  const moveColumn = (from: number, to: number) => {
    const target = Math.max(0, Math.min(used - 1, to > from ? to - 1 : to));
    if (from >= used || target === from) return;
    setDesign((dz) => {
      const [c] = dz.columns.splice(from, 1);
      dz.columns.splice(target, 0, c);
    });
    setSelectedCol(target);
  };

  const startColResize = (e: React.PointerEvent, i: number) => {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startW = widthOf(i);
    let w = startW;
    const move = (ev: PointerEvent) => {
      w = Math.round(Math.max(60, Math.min(600, startW + ev.clientX - startX)));
      setLiveWidths((lw) => ({ ...lw, [i]: w }));
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      setLiveWidths((lw) => {
        const { [i]: _, ...rest } = lw;
        return i < used ? rest : lw; // empty columns keep the width for this session only
      });
      if (i < used && w !== startW) setCol(i, { width: w });
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };

  const colClass = (i: number) => (i === selectedCol ? "qd-col-selected" : "");

  // ---- Arranging the field lists: drag a title bar to move, an edge or corner to resize ----
  const boxOf = (t: string, i: number): QdBox => {
    if (boxDrag?.table === t) return boxDrag.box;
    return design.boxes?.[t] ?? { x: QD_PAD + i * (QD_BOX_W + QD_GAP), y: QD_PAD };
  };
  const rightEdge = () => Math.max(0, ...design.tables.map((t, i) => boxOf(t, i).x + (boxOf(t, i).w ?? QD_BOX_W)));
  /** Saves every table's position, so lists that were never moved don't shift when another is removed. */
  const saveBoxes = (dz: QueryDesign, changed?: { table: string; box: QdBox }) => {
    const next: NonNullable<QueryDesign["boxes"]> = {};
    dz.tables.forEach((t, i) => {
      const b = changed?.table === t ? changed.box : (dz.boxes?.[t] ?? { x: QD_PAD + i * (QD_BOX_W + QD_GAP), y: QD_PAD });
      next[t] = { x: Math.round(b.x), y: Math.round(b.y), ...(b.w ? { w: Math.round(b.w) } : {}), ...(b.h ? { h: Math.round(b.h) } : {}) };
    });
    dz.boxes = next;
  };
  const startBoxDrag = (e: React.PointerEvent, t: string, i: number, mode: "move" | "e" | "s" | "se") => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("button")) return;
    e.preventDefault();
    e.stopPropagation();
    const start = boxOf(t, i);
    const list = (e.currentTarget as HTMLElement).closest(".field-list");
    const startH = start.h ?? list?.querySelector("ul")?.clientHeight ?? 120;
    const startW = start.w ?? QD_BOX_W;
    const sx = e.clientX;
    const sy = e.clientY;
    let box = start;
    let moved = false;
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - sx;
      const dy = ev.clientY - sy;
      if (!moved && Math.abs(dx) + Math.abs(dy) < 3) return;
      moved = true;
      box =
        mode === "move"
          ? { ...start, x: Math.max(0, start.x + dx), y: Math.max(0, start.y + dy) }
          : {
              ...start,
              ...(mode !== "s" ? { w: Math.max(100, Math.min(800, startW + dx)) } : {}),
              ...(mode !== "e" ? { h: Math.max(40, Math.min(1200, startH + dy)) } : {}),
            };
      setBoxDrag({ table: t, box });
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      if (moved) setDesign((dz) => saveBoxes(dz, { table: t, box }));
      setBoxDrag(null);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };

  /** The splitter above the grid: drag to share the space between the tables and the grid. */
  const startGridResize = (e: React.PointerEvent) => {
    e.preventDefault();
    const grid = gridRef.current;
    const pane = tablesRef.current;
    if (!grid || !pane) return;
    const startH = grid.offsetHeight;
    const max = startH + pane.offsetHeight - 60;
    const sy = e.clientY;
    let h = startH;
    const move = (ev: PointerEvent) => {
      h = Math.round(Math.max(80, Math.min(max, startH - (ev.clientY - sy))));
      setGridLive(h);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      if (h !== startH)
        setDesign((dz) => {
          dz.gridHeight = h;
        });
      setGridLive(null);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };
  const gridHeight = gridLive ?? design.gridHeight;

  // ---- Joins: drag a field onto a field in another table; click a line, then Delete; double-click for Join Properties ----
  /** A design that relies on relationships gets its joins written out the first time one is changed. */
  const ownJoins = (dz: QueryDesign) =>
    (dz.joins ??= relationshipJoins(ws.doc, dz.tables).map((j) => ({ t1: j.fromTable, f1: j.fromField, t2: j.toTable, f2: j.toField, kind: "inner" as const })));
  const sameJoin = (x: NonNullable<QueryDesign["joins"]>[number], j: Pick<DesignJoin, "fromTable" | "fromField" | "toTable" | "toField">) =>
    (x.t1 === j.fromTable && x.f1 === j.fromField && x.t2 === j.toTable && x.f2 === j.toField) ||
    (x.t1 === j.toTable && x.f1 === j.toField && x.t2 === j.fromTable && x.f2 === j.fromField);
  const addJoin = (from: { table: string; field: string }, to: { table: string; field: string }) => {
    if (from.table === to.table || from.field === "*" || to.field === "*") return;
    const j = { fromTable: from.table, fromField: from.field, toTable: to.table, toField: to.field };
    if (joins.some((x) => sameJoin({ t1: x.fromTable, f1: x.fromField, t2: x.toTable, f2: x.toField, kind: x.kind }, j))) {
      return ws.setStatus("Those fields are already joined.");
    }
    setDesign((dz) => {
      ownJoins(dz).push({ t1: from.table, f1: from.field, t2: to.table, f2: to.field, kind: "inner" });
    });
    ws.setStatus(`Joined ${from.table}.${from.field} to ${to.table}.${to.field}. Double-click the line to change the join type.`);
  };
  const removeJoin = (j: DesignJoin) => {
    setDesign((dz) => {
      dz.joins = ownJoins(dz).filter((x) => !sameJoin(x, j));
    });
    setSelectedJoin(null);
  };
  const setJoinKind = (j: DesignJoin, kind: JoinKind) =>
    setDesign((dz) => {
      const x = ownJoins(dz).find((y) => sameJoin(y, j));
      if (!x) return;
      // Stored relative to t1/t2, which may be the other way round from the line's from/to.
      const flipped = x.t1 !== j.fromTable;
      x.kind = kind === "inner" || !flipped ? kind : kind === "left" ? "right" : "left";
    });

  // A field is added to the grid by double-clicking it, or by tapping it with a finger. The kind
  // of pointer is read from the event itself, so a touchscreen laptop used with a mouse still
  // needs a double-click.
  const fieldProps = (t: string, field: string) => ({
    onPointerDown: (e: React.PointerEvent) => (lastPointer.current = e.pointerType),
    onClick: () => lastPointer.current === "touch" && addField(t, field),
    onDoubleClick: () => lastPointer.current !== "touch" && addField(t, field),
    title: touch ? "Tap to add to the grid" : "Double-click to add to the grid",
  });

  return (
    <div className="query-design">
      <div
        className="qd-tables"
        ref={tablesRef}
        onDoubleClick={(e) => (e.target === e.currentTarget || (e.target as HTMLElement).classList.contains("qd-canvas-size")) && setShowTables(true)}
        title={design.tables.length ? "Drag a table's title bar to move it. Double-click an empty area to show more tables." : undefined}
        tabIndex={-1}
        onKeyDown={(e) => {
          const j = lines.find((l) => l.id === selectedJoin)?.join;
          if (j && e.key === "Delete") (e.preventDefault(), removeJoin(j));
          else if (e.key === "Escape") setSelectedJoin(null);
        }}
        onMouseDown={(e) => !(e.target as Element).closest(".qd-join") && setSelectedJoin(null)}
      >
        {design.tables.map((t, i) => {
          const table = ws.doc.tables.find((x) => x.name === t);
          const linked = !table ? linkedFields[t.toLowerCase()] : undefined;
          const fields = table?.fields ?? (linked && "fields" in linked ? linked.fields : undefined);
          const b = boxOf(t, i);
          return (
            <div
              className={`field-list ${boxDrag?.table === t ? "qd-dragging" : ""}`}
              key={t}
              data-qd-table={t}
              style={{ left: b.x, top: b.y, width: b.w ?? QD_BOX_W }}
            >
              <div className="field-list-title" onPointerDown={(e) => startBoxDrag(e, t, i, "move")} title="Drag to move">
                <span>
                  {!table && linked && (ws.doc.queries.some((q) => q.name === t) ? <QueryIcon size={12} /> : <LinkedTableIcon size={12} />)} {t}
                </span>
                <button
                  className="icon-btn"
                  aria-label={`Remove ${t}`}
                  title="Remove table"
                  onClick={() =>
                    setDesign((dz) => {
                      dz.tables = dz.tables.filter((x) => x !== t);
                      dz.columns = dz.columns.filter((c) => c.table !== t);
                      if (dz.boxes) delete dz.boxes[t];
                      if (dz.joins) dz.joins = dz.joins.filter((j) => j.t1 !== t && j.t2 !== t);
                    })
                  }
                >
                  ×
                </button>
              </div>
              <ul style={b.h ? { height: b.h, maxHeight: "none" } : undefined}>
                <li {...fieldProps(t, "*")} title={touch ? "Tap to add all fields" : "Double-click to add all fields"}>*</li>
                {fields?.map((f) => (
                  <li
                    key={f.id}
                    data-qd-field={f.name}
                    {...fieldProps(t, f.name)}
                    draggable={!touch}
                    onDragStart={(e) => {
                      dragField.current = { table: t, field: f.name };
                      e.dataTransfer.effectAllowed = "link";
                      e.dataTransfer.setData("text/plain", `${t}.${f.name}`);
                    }}
                    onDragEnd={() => (dragField.current = null)}
                    onDragOver={(e) => dragField.current && dragField.current.table !== t && e.preventDefault()}
                    onDrop={(e) => {
                      e.preventDefault();
                      const from = dragField.current;
                      dragField.current = null;
                      if (from) addJoin(from, { table: t, field: f.name });
                    }}
                  >
                    {f.primaryKey && <KeyIcon size={11} />} {f.name}
                  </li>
                )) ?? (
                  <li className="muted" title={linked && "error" in linked ? linked.error : undefined}>
                    {!linked ? "(table deleted)" : "error" in linked ? "(fields unavailable)" : "Loading fields…"}
                  </li>
                )}
              </ul>
              <span className="qd-box-resize e" onPointerDown={(e) => startBoxDrag(e, t, i, "e")} aria-hidden="true" />
              <span className="qd-box-resize s" onPointerDown={(e) => startBoxDrag(e, t, i, "s")} aria-hidden="true" />
              <span className="qd-box-resize se" onPointerDown={(e) => startBoxDrag(e, t, i, "se")} aria-hidden="true" />
            </div>
          );
        })}
        <div className="qd-canvas-size" style={{ width: lineBox.w, height: lineBox.h }} />
        {design.tables.length > 0 && (
          <button className="qd-add-table" style={{ left: rightEdge() + 40, top: QD_PAD }} onClick={() => setShowTables(true)} title="Add more tables to the query">
            <TableIcon /> Show Table…
          </button>
        )}
        {!design.tables.length && (
          <div className="qd-empty">
            <button onClick={() => setShowTables(true)}>
              <TableIcon /> Show Table…
            </button>
          </div>
        )}
        <svg className="qd-join-lines" width={lineBox.w} height={lineBox.h}>
          <defs>
            <marker id="qd-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0 0 L10 5 L0 10 z" />
            </marker>
          </defs>
          {lines.map((l) => (
            <g
              key={l.id}
              className={`qd-join ${selectedJoin === l.id ? "selected" : ""}`}
              onClick={() => {
                setSelectedJoin(l.id);
                tablesRef.current?.focus();
                if (touch) setJoinProps(l.join);
              }}
              onDoubleClick={() => setJoinProps(l.join)}
            >
              <title>{`${l.title}${l.join.kind === "inner" ? "" : ` (all records from ${l.join.kind === "left" ? l.join.fromTable : l.join.toTable})`}. Double-click for Join Properties.`}</title>
              <path d={l.d} className="hit" />
              <path d={l.d} className="stroke" markerEnd={l.join.kind === "left" ? "url(#qd-arrow)" : undefined} markerStart={l.join.kind === "right" ? "url(#qd-arrow)" : undefined} />
              {l.enforce && (
                <>
                  <text x={l.oneX} y={l.oneY}>1</text>
                  <text x={l.manyX} y={l.manyY}>∞</text>
                </>
              )}
            </g>
          ))}
        </svg>
      </div>
      <div
        className="qd-splitter"
        role="separator"
        aria-orientation="horizontal"
        title="Drag to resize the design grid; double-click for the standard size"
        onPointerDown={startGridResize}
        onDoubleClick={() =>
          design.gridHeight !== undefined &&
          setDesign((dz) => {
            delete dz.gridHeight;
          })
        }
      />
      <div className={`qd-info ${problem ? "warn" : ""}`}>
        <QueryTypeIcon type={type} />
        <strong>{QUERY_TYPE_LABELS[type]} query</strong>
        {type === "makeTable" && design.target && <span>· new table: <strong>{design.target}</strong> <button className="link" onClick={() => setQueryType("makeTable")}>change</button></span>}
        {type === "append" && design.target && <span>· append to: <strong>{design.target}</strong> <button className="link" onClick={() => setAppendPicker(true)}>change</button></span>}
        {(type === "select" || type === "makeTable" || type === "append") && (
          <label className="qd-unique" title="Leave out duplicate records (SELECT DISTINCT)">
            <input
              type="checkbox"
              checked={!!design.distinct}
              onChange={(e) =>
                setDesign((dz) => {
                  if (e.target.checked) dz.distinct = true;
                  else delete dz.distinct;
                })
              }
            />
            Unique Values
          </label>
        )}
        {fromSql && <span className="qd-note">Read from SQL View.{read?.status === "ok" && read.note ? ` ${read.note}` : ""} Changing the design rewrites the SQL.</span>}
        {problem && design.columns.length > 0 && <span className="qd-problem">{problem}</span>}
      </div>
      <div
        className="qd-grid-wrap"
        ref={gridRef}
        style={gridHeight ? { height: gridHeight } : undefined}
        tabIndex={-1}
        onKeyDown={(e) => {
          if (selectedCol === null || selectedCol >= used || (e.target as HTMLElement) !== gridRef.current) return;
          if (e.key === "Delete") {
            e.preventDefault();
            setCol(selectedCol, { field: "", table: "" });
            setSelectedCol(null);
          } else if (e.key === "ArrowLeft" && e.ctrlKey) {
            e.preventDefault();
            moveColumn(selectedCol, selectedCol - 1);
          } else if (e.key === "ArrowRight" && e.ctrlKey) {
            e.preventDefault();
            moveColumn(selectedCol, selectedCol + 2);
          } else if (e.key === "Escape") setSelectedCol(null);
        }}
        onMouseDown={(e) => {
          if (!(e.target as HTMLElement).closest(".qd-sel")) setSelectedCol(null);
        }}
      >
        <table className="qd-grid" style={{ width: "max-content" }}>
          <colgroup>
            <col />
            {cols.map((_, i) => (
              <col key={i} style={{ width: widthOf(i) }} />
            ))}
          </colgroup>
          <tbody>
            <tr className="qd-selectors">
              <th aria-hidden="true" />
              {cols.map((c, i) => (
                <td
                  key={i}
                  className={`qd-sel ${colClass(i)} ${dropAt === i ? "drop-before" : ""} ${dropAt === cols.length && i === used - 1 ? "drop-after" : ""}`}
                  title={c.field ? "Click to select; drag to move; drag the right edge to resize; Delete removes it" : undefined}
                  draggable={!!c.field}
                  onMouseDown={() => {
                    if (!c.field) return;
                    setSelectedCol(i);
                    gridRef.current?.focus();
                  }}
                  onDragStart={(e) => {
                    dragFrom.current = i;
                    setSelectedCol(i);
                    e.dataTransfer.effectAllowed = "move";
                    e.dataTransfer.setData("text/plain", String(i));
                  }}
                  onDragOver={(e) => {
                    if (dragFrom.current === null) return;
                    e.preventDefault();
                    const r = e.currentTarget.getBoundingClientRect();
                    const after = e.clientX > r.left + r.width / 2;
                    // Beyond the last used column, dropping means "move to the end".
                    setDropAt(i >= used ? cols.length : after ? i + 1 : i);
                  }}
                  onDragLeave={() => setDropAt(null)}
                  onDrop={(e) => {
                    e.preventDefault();
                    const from = dragFrom.current;
                    const to = dropAt ?? i;
                    dragFrom.current = null;
                    setDropAt(null);
                    if (from !== null) moveColumn(from, to >= cols.length ? used : to);
                  }}
                  onDragEnd={() => {
                    dragFrom.current = null;
                    setDropAt(null);
                  }}
                >
                  {/* Touch screens can't drag columns: move the selected one with these buttons. */}
                  {touch && i === selectedCol && c.field && (
                    <span className="qd-move">
                      <button aria-label="Move column left" disabled={i === 0} onClick={(e) => (e.stopPropagation(), moveColumn(i, i - 1))}>◀</button>
                      <button aria-label="Remove column" onClick={(e) => (e.stopPropagation(), setCol(i, { field: "", table: "" }), setSelectedCol(null))}>✕</button>
                      <button aria-label="Move column right" disabled={i >= used - 1} onClick={(e) => (e.stopPropagation(), moveColumn(i, i + 2))}>▶</button>
                    </span>
                  )}
                  <span className="qd-resizer" onPointerDown={(e) => startColResize(e, i)} title="Drag to resize" />
                </td>
              ))}
            </tr>
            <tr>
              <th>Field:</th>
              {cols.map((c, i) => (
                <td key={i} className={colClass(i)}>
                  {c.expr || c.alias ? (
                    // Alias: Field or Alias: Expression, typed like in Access.
                    <input
                      defaultValue={fieldCellText(c)}
                      key={`f${i}:${fieldCellText(c)}`}
                      aria-label={`Field ${i + 1}`}
                      title={fieldCellText(c)}
                      onBlur={(e) => e.target.value !== fieldCellText(c) && setCol(i, parseFieldCell(e.target.value, fieldOptions, design.tables))}
                      onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
                    />
                  ) : (
                    <ComboBox
                      value={c.field ? `${c.table}\u0000${c.field}` : ""}
                      ariaLabel={`Field ${i + 1}`}
                      options={[
                        { value: "", label: "" },
                        ...fieldOptions.map((o) => ({
                          value: `${o.table}\u0000${o.field}`,
                          label: design.tables.length > 1 ? `${o.table}.${o.field}` : o.field,
                        })),
                        ...(design.tables.length ? [{ value: EXPRESSION_CHOICE, label: "(Expression or name…)" }] : []),
                      ]}
                      onChange={async (v) => {
                        if (v === EXPRESSION_CHOICE) {
                          const typed = await dialogs.prompt(
                            "Field",
                            "Type a field or an expression, with an optional name in front, e.g.  Total: [Qty]*[Price]",
                            c.field && c.field !== "*" ? (design.tables.length > 1 ? `[${c.table}].[${c.field}]` : `[${c.field}]`) : "",
                          );
                          if (typed?.trim()) setCol(i, parseFieldCell(typed, fieldOptions, design.tables));
                          return;
                        }
                        const [table, field] = v ? v.split("\u0000") : ["", ""];
                        setCol(i, { table, field, expr: undefined, alias: undefined });
                      }}
                    />
                  )}
                </td>
              ))}
            </tr>
            <tr>
              <th>Table:</th>
              {cols.map((c, i) => (
                <td key={i} className={`qd-static ${colClass(i)}`}>{c.expr ? "" : c.table}</td>
              ))}
            </tr>
            {totalsOn && (
              <tr>
                <th>Total:</th>
                {cols.map((c, i) => (
                  <td key={i} className={colClass(i)}>
                    <ComboBox
                      value={c.total ?? "Group By"}
                      ariaLabel={`Total ${i + 1}`}
                      disabled={!c.field}
                      options={TOTAL_COMBO}
                      onChange={(v) => setCol(i, { total: v })}
                    />
                  </td>
                ))}
              </tr>
            )}
            {type === "crosstab" && (
              <tr>
                <th>Crosstab:</th>
                {cols.map((c, i) => (
                  <td key={i} className={colClass(i)}>
                    <ComboBox
                      value={c.crosstab ?? ""}
                      ariaLabel={`Crosstab ${i + 1}`}
                      disabled={!c.field || (c.field === "*" && !isStarTotal(c))}
                      options={CROSSTAB_OPTIONS}
                      onChange={(v) => setCol(i, { crosstab: v, ...(v === "value" && (!c.total || c.total === "Group By") ? { total: "Sum" as const } : {}) })}
                    />
                  </td>
                ))}
              </tr>
            )}
            {type === "update" && (
              <tr>
                <th>Update To:</th>
                {cols.map((c, i) => (
                  <td key={i} className={colClass(i)}>
                    <input
                      defaultValue={c.updateTo ?? ""}
                      key={`u${i}:${c.field}:${c.updateTo}`}
                      disabled={!c.field || (c.field === "*" && !isStarTotal(c))}
                      placeholder={c.field && c.field !== "*" ? 'e.g. "Closed" or [Price]*1.1' : ""}
                      aria-label={`Update To ${i + 1}`}
                      onBlur={(e) => e.target.value !== (c.updateTo ?? "") && setCol(i, { updateTo: e.target.value })}
                      onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
                    />
                  </td>
                ))}
              </tr>
            )}
            {type === "delete" && (
              <tr>
                <th>Delete:</th>
                {cols.map((c, i) => (
                  <td key={i} className={`qd-static ${colClass(i)}`}>{c.field ? (c.field === "*" ? "From" : "Where") : ""}</td>
                ))}
              </tr>
            )}
            {type !== "update" && type !== "delete" && (
              <tr>
                <th>Sort:</th>
                {cols.map((c, i) => (
                  <td key={i} className={colClass(i)}>
                    <ComboBox
                      value={c.sort}
                      ariaLabel={`Sort ${i + 1}`}
                      disabled={!c.field || (c.field === "*" && !isStarTotal(c))}
                      options={SORT_OPTIONS}
                      onChange={(v) => setCol(i, { sort: v })}
                    />
                  </td>
                ))}
              </tr>
            )}
            {type === "append" && (
              <tr>
                <th>Append To:</th>
                {cols.map((c, i) => (
                  <td key={i} className={colClass(i)}>
                    <ComboBox
                      value={c.appendTo ?? ""}
                      ariaLabel={`Append To ${i + 1}`}
                      disabled={!c.field || (c.field === "*" && !isStarTotal(c))}
                      options={[{ value: "", label: "" }, ...(appendTable?.fields.map((f) => ({ value: f.name, label: f.name })) ?? [])]}
                      onChange={(v) => setCol(i, { appendTo: v || undefined })}
                    />
                  </td>
                ))}
              </tr>
            )}
            {(type === "select" || type === "makeTable") && (
              <tr>
                <th>Show:</th>
                {cols.map((c, i) => (
                  <td key={i} className={`center ${colClass(i)}`}>
                    <input
                      type="checkbox"
                      checked={c.show && !(totalsOn && c.total === "Where")}
                      disabled={!c.field || (totalsOn && c.total === "Where")}
                      onChange={(e) => setCol(i, { show: e.target.checked })}
                    />
                  </td>
                ))}
              </tr>
            )}
            <tr>
              <th>Criteria:</th>
              {cols.map((c, i) => (
                <td key={i} className={colClass(i)}>
                  <CriteriaInput
                    saved={c.criteria ?? ""}
                    key={`${i}:${c.field}:${c.criteria}`}
                    disabled={!c.field || (c.field === "*" && !isStarTotal(c))}
                    placeholder={criteriaExample(c)}
                    onCommit={(value) => setCol(i, { criteria: value })}
                  />
                </td>
              ))}
            </tr>
            {orRows.map((r) => (
              <tr key={`or${r}`}>
                <th>or:</th>
                {cols.map((c, i) => {
                  const v = c.or?.[r] ?? "";
                  return (
                    <td key={i} className={colClass(i)}>
                      <CriteriaInput
                        saved={v}
                        key={`or${r}:${i}:${c.field}:${v}`}
                        disabled={!c.field || (c.field === "*" && !isStarTotal(c))}
                        ariaLabel={`Or ${r + 1}, column ${i + 1}`}
                        onCommit={(value) => {
                          const or = [...(c.or ?? [])];
                          while (or.length <= r) or.push("");
                          or[r] = value;
                          while (or.length && !or[or.length - 1]) or.pop();
                          setCol(i, { or: or.length ? or : undefined });
                        }}
                      />
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <QueryPreview query={query} type={type} problem={sqlDiverged ? null : problem} hasColumns={design.columns.some((c) => c.field)} touch={touch} />
      {appendPicker && (
        <AppendTargetDialog
          current={design.target}
          onClose={() => setAppendPicker(false)}
          onPick={(target) => {
            setAppendPicker(false);
            setDesign((dz) => {
              dz.type = "append";
              dz.target = target;
              autoAppendTo(dz, target);
            });
            ws.setStatus("Append query. Datasheet View previews the records it adds; click Run to apply it.");
          }}
        />
      )}
      {joinProps && (
        <JoinPropertiesDialog
          join={joinProps}
          onClose={() => setJoinProps(null)}
          onChange={(kind) => {
            setJoinKind(joinProps, kind);
            setJoinProps(null);
          }}
          onDelete={() => {
            removeJoin(joinProps);
            setJoinProps(null);
          }}
        />
      )}
      {showTables && (
        <ShowTableDialog
          existing={design.tables}
          queryId={query.id}
          onClose={() => setShowTables(false)}
          onAdd={(names) =>
            setDesign((dz) => {
              const placed = !!dz.boxes;
              const before = [...dz.tables];
              let x = rightEdge() + QD_GAP;
              for (const n of names) {
                if (dz.tables.includes(n)) continue;
                dz.tables.push(n);
                // Once the lists have been arranged, a new one goes to the right of the rest.
                if (placed) {
                  dz.boxes![n] = { x: dz.tables.length === 1 ? QD_PAD : x, y: QD_PAD };
                  x += QD_BOX_W + QD_GAP;
                }
              }
              // Designs that list their joins get the relationship joins for the new tables, as Access adds them.
              if (dz.joins && before.length) {
                for (const j of relationshipJoins(ws.doc, dz.tables, before)) dz.joins.push({ t1: j.fromTable, f1: j.fromField, t2: j.toTable, f2: j.toField, kind: "inner" });
              }
            })
          }
        />
      )}
    </div>
  );
}

/**
 * A Criteria / or cell. It applies when you press Enter or Tab (or click away); while it holds
 * a change that isn't applied yet, a note under it says so, since the preview waits for that.
 */
function CriteriaInput(props: { saved: string; disabled: boolean; placeholder?: string; ariaLabel?: string; onCommit: (value: string) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const place = () => {
    const r = ref.current?.getBoundingClientRect();
    if (r) setPos({ left: r.left, top: r.bottom + 2 });
  };
  return (
    <>
      <input
        ref={ref}
        defaultValue={props.saved}
        disabled={props.disabled}
        placeholder={props.placeholder}
        aria-label={props.ariaLabel}
        aria-describedby={pending ? "qd-crit-hint" : undefined}
        onInput={(e) => {
          const dirty = e.currentTarget.value !== props.saved;
          if (dirty) place();
          setPending(dirty);
        }}
        onBlur={(e) => {
          setPending(false);
          if (e.target.value !== props.saved) props.onCommit(e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          else if (e.key === "Escape") {
            e.currentTarget.value = props.saved;
            setPending(false);
          }
        }}
      />
      {pending &&
        pos &&
        createPortal(
          <div id="qd-crit-hint" className="qd-crit-hint" role="status" style={{ left: pos.left, top: pos.top }}>
            <kbd>Enter</kbd> or <kbd>Tab</kbd> to update preview
          </div>,
          document.body,
        )}
    </>
  );
}

const EXPRESSION_CHOICE = "\u0001expr";

/** The Field cell as Access shows it: Alias: [Field] or Alias: Expression. */
function fieldCellText(c: QueryColumn): string {
  const f = c.expr ? c.field : c.field === "*" ? `[${c.table}].*` : `[${c.table}].[${c.field}]`;
  return c.alias ? `${c.alias}: ${f}` : f;
}

/**
 * Reads a typed Field cell: "Name: [Table].[Field]", "[Field]" or "Name: expression".
 * A plain field of one of the design's tables becomes a normal column; anything else an expression.
 */
function parseFieldCell(text: string, options: { table: string; field: string }[], tables: string[]): Partial<QueryColumn> {
  let t = text.trim();
  if (!t) return { field: "", table: "" };
  let alias: string | undefined;
  const m = /^([^:[\]"'#()]+?)\s*:\s*(?!=)(.+)$/.exec(t);
  if (m) {
    alias = m[1].trim();
    t = m[2].trim();
  }
  const ref = /^(?:\[([^\]]+)\]|([A-Za-z_][\w ]*?))(?:\.(?:\[([^\]]+)\]|([A-Za-z_]\w*)))?$/.exec(t);
  if (ref) {
    const [first, second] = [ref[1] ?? ref[2], ref[3] ?? ref[4]];
    const table = second ? tables.find((x) => x.toLowerCase() === first.toLowerCase()) : undefined;
    const fieldName = (second ?? first).toLowerCase();
    const hits = options.filter((o) => o.field !== "*" && o.field.toLowerCase() === fieldName && (!second || o.table === table));
    if (hits.length === 1) return { table: hits[0].table, field: hits[0].field, expr: undefined, alias: alias && alias !== hits[0].field ? alias : undefined };
  }
  return { table: "", field: t, expr: true, alias };
}

/** Access's Join Properties: which records the join includes. */
function JoinPropertiesDialog(props: { join: DesignJoin; onClose: () => void; onChange: (kind: JoinKind) => void; onDelete: () => void }) {
  const j = props.join;
  const [kind, setKind] = useState<JoinKind>(j.kind);
  const options: { value: JoinKind; label: string }[] = [
    { value: "inner", label: "Only include rows where the joined fields from both tables are equal." },
    { value: "left", label: `Include ALL records from '${j.fromTable}' and only those records from '${j.toTable}' where the joined fields are equal.` },
    { value: "right", label: `Include ALL records from '${j.toTable}' and only those records from '${j.fromTable}' where the joined fields are equal.` },
  ];
  return (
    <Modal
      title="Join Properties"
      onClose={props.onClose}
      width={480}
      footer={
        <>
          <button onClick={props.onDelete}>Delete Join</button>
          <span className="spacer" />
          <button className="primary" onClick={() => props.onChange(kind)}>OK</button>
          <button onClick={props.onClose}>Cancel</button>
        </>
      }
    >
      <div className="join-props-fields">
        <div>
          <div className="small muted">Left Table Name</div>
          <strong>{j.fromTable}</strong>
          <div className="small muted">Left Column Name</div>
          <strong>{j.fromField}</strong>
        </div>
        <div>
          <div className="small muted">Right Table Name</div>
          <strong>{j.toTable}</strong>
          <div className="small muted">Right Column Name</div>
          <strong>{j.toField}</strong>
        </div>
      </div>
      <div className="join-props-options" role="radiogroup" aria-label="Join type">
        {options.map((o, i) => (
          <label key={o.value}>
            <input type="radio" name="join-kind" checked={kind === o.value} onChange={() => setKind(o.value)} />
            <span>
              {i + 1}: {o.label}
            </span>
          </label>
        ))}
      </div>
    </Modal>
  );
}

/** Field list layout in the upper pane of Design View. */
type QdBox = NonNullable<QueryDesign["boxes"]>[string];
const QD_BOX_W = 160;
const QD_GAP = 64;
const QD_PAD = 14;

interface JoinLine {
  id: string;
  join: DesignJoin;
  d: string;
  title: string;
  enforce: boolean;
  oneX: number;
  oneY: number;
  manyX: number;
  manyY: number;
}

/**
 * Works out where to draw each join line: from the joined field in one field list to the field in
 * the other, leaving from the facing sides. A field scrolled out of its list is pinned to the
 * list's top or bottom edge, as in Access.
 */
function measureJoinLines(box: HTMLElement, joins: DesignJoin[]): JoinLine[] {
  const origin = box.getBoundingClientRect();
  const relX = (x: number) => x - origin.left + box.scrollLeft;
  const relY = (y: number) => y - origin.top + box.scrollTop;
  const listOf = (table: string) => [...box.querySelectorAll<HTMLElement>("[data-qd-table]")].find((el) => el.dataset.qdTable === table);
  const anchor = (table: string, field: string) => {
    const list = listOf(table);
    if (!list) return null;
    const li = [...list.querySelectorAll<HTMLElement>("[data-qd-field]")].find((el) => el.dataset.qdField === field);
    const ul = list.querySelector("ul");
    const lr = list.getBoundingClientRect();
    if (!li || !ul) return null;
    const ur = ul.getBoundingClientRect();
    const r = li.getBoundingClientRect();
    const y = Math.max(ur.top + 2, Math.min(ur.bottom - 2, r.top + r.height / 2));
    return { left: relX(lr.left), right: relX(lr.right), mid: relX(lr.left + lr.width / 2), y: relY(y) };
  };
  const out: JoinLine[] = [];
  for (const j of joins) {
    const a = anchor(j.fromTable, j.fromField);
    const b = anchor(j.toTable, j.toField);
    if (!a || !b) continue;
    const ltr = a.mid <= b.mid;
    const ax = ltr ? a.right : a.left;
    const bx = ltr ? b.left : b.right;
    const dx = ltr ? 16 : -16;
    out.push({
      id: j.key,
      join: j,
      d: `M${ax} ${a.y} h${dx} L${bx - dx} ${b.y} h${dx}`,
      title: `${j.fromTable}.${j.fromField} = ${j.toTable}.${j.toField}`,
      enforce: j.enforce,
      oneX: ax + (ltr ? 3 : -10),
      oneY: a.y - 4,
      manyX: bx + (ltr ? -12 : 3),
      manyY: b.y - 4,
    });
  }
  return out;
}

type LinkedFieldsState = Record<string, { fields: { id: string; name: string; primaryKey?: boolean }[] } | { error: string } | { loading: true }>;

/** Reads the field names of the linked tables and saved queries among `names`. */
function useLinkedFields(names: string[]): LinkedFieldsState {
  const ws = useWorkspace();
  const [state, setState] = useState<LinkedFieldsState>({});
  const others = names.filter((n) => !ws.doc.tables.some((t) => t.name.toLowerCase() === n.toLowerCase()));
  // Re-read when a source changes (a query's SQL, a link's target).
  const key = others
    .map((n) => {
      const l = ws.doc.linkedTables?.find((x) => x.name.toLowerCase() === n.toLowerCase());
      const q = ws.doc.queries.find((x) => x.name.toLowerCase() === n.toLowerCase());
      return `${n}:${l?.id ?? ""}:${q?.sql ?? ""}`;
    })
    .join("|");
  useEffect(() => {
    let cancelled = false;
    for (const name of others) {
      const k = name.toLowerCase();
      const p = sourceFieldNames(ws.doc, ws.projectId, name);
      if (!p) continue;
      setState((s) => (s[k] ? s : { ...s, [k]: { loading: true } }));
      p.then(
        (fields) => !cancelled && setState((s) => ({ ...s, [k]: { fields } })),
        (e: Error) => !cancelled && setState((s) => ({ ...s, [k]: { error: e.message } })),
      );
    }
    return () => {
      cancelled = true;
    };
  }, [key, ws.projectId]); // eslint-disable-line react-hooks/exhaustive-deps
  return state;
}

function ShowTableDialog(props: { existing: string[]; queryId: string; onClose: () => void; onAdd: (names: string[]) => void }) {
  const { touch } = useLayout();
  const ws = useWorkspace();
  const [picked, setPicked] = useState<string[]>([]);
  const linkedNames = new Set((ws.doc.linkedTables ?? []).map((l) => l.name));
  // Linked tables (MySQL or other databases) and saved select queries can be used too, like in Access.
  const queryNames = new Set(ws.doc.queries.filter((q) => q.id !== props.queryId && typeOfQuery(q) === "select").map((q) => q.name));
  const tables = [
    ...ws.doc.tables.map((t) => t.name),
    ...[...linkedNames].filter((n) => !ws.doc.tables.some((t) => t.name === n)).sort((a, b) => a.localeCompare(b)),
    ...[...queryNames].sort((a, b) => a.localeCompare(b)),
  ];
  return (
    <Modal
      title="Show Table"
      onClose={props.onClose}
      width={340}
      footer={
        <>
          <button
            className="primary"
            disabled={!picked.length}
            onClick={() => {
              props.onAdd(picked);
              setPicked([]);
            }}
          >
            Add
          </button>
          <button onClick={props.onClose}>Close</button>
        </>
      }
    >
      <div className="list-box" role="listbox" aria-multiselectable="true">
        {tables.map((t) => (
          <div
            key={t}
            role="option"
            aria-selected={picked.includes(t)}
            className={`list-item ${picked.includes(t) ? "selected" : ""} ${props.existing.includes(t) ? "muted" : ""}`}
            onClick={(e) => setPicked((p) => (e.ctrlKey || e.metaKey || touch ? (p.includes(t) ? p.filter((x) => x !== t) : [...p, t]) : [t]))}
            onDoubleClick={() => props.onAdd([t])}
          >
            {queryNames.has(t) ? <QueryIcon /> : linkedNames.has(t) ? <LinkedTableIcon /> : <TableIcon />} {t}
          </div>
        ))}
        {!tables.length && <div className="muted pad">There are no tables yet.</div>}
      </div>
      <p className="muted small">{touch ? "Tap to pick one or more." : "Ctrl+click to pick several."} Related tables are joined automatically using your relationships; drag a field onto a field in another table to join them yourself.</p>
    </Modal>
  );
}

const twoDecimalsFormat = new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** A calculated column's numbers: two decimals (Access's Fixed format). */
function twoDecimals(v: CellValue): string {
  return typeof v === "number" ? twoDecimalsFormat.format(v) : String(v);
}
