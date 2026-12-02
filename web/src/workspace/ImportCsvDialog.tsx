import { useState } from "react";
import { FIELD_TYPE_LABELS, FIELD_TYPES, type Field, type FieldType } from "../../../shared/model";
import { parseSheetUrl, sheetUrlOf } from "../../../shared/sheets";
import { fetchSheet } from "../engine/sheets";
import { Modal } from "../ui/dialogs";
import { useWorkspace } from "./context";
import { columnNames, inferType, parseCsv, squareUp, textToTable } from "./csv";
import { newId, uniqueObjectName, validateObjectName } from "./docOps";

/** A table name from a file or sheet name (e.g. "Class list - Sheet1" → "Class list - Sheet1"). */
const baseName = (s: string) => s.replace(/[.!`[\]]/g, "_").trim().slice(0, 60) || "Imported";

/**
 * Get External Data from a text file, or from a Google Sheet shared with anyone with the link
 * (which can be imported as a copy or linked, read-only, so it stays current).
 */
export function ImportCsvDialog({ onClose, source = "file", canLink = true }: { onClose: () => void; source?: "file" | "sheet"; canLink?: boolean }) {
  const ws = useWorkspace();
  const sheet = source === "sheet";
  const [url, setUrl] = useState("");
  const [reading, setReading] = useState(false);
  const [sheetInfo, setSheetInfo] = useState<{ url: string; title: string | null } | null>(null);
  const [mode, setMode] = useState<"import" | "link">(canLink && sheet ? "link" : "import");
  const [rows, setRows] = useState<string[][] | null>(null);
  const [fileName, setFileName] = useState("");
  const [hasHeader, setHasHeader] = useState(true);
  const [tableName, setTableName] = useState("");
  const [types, setTypes] = useState<FieldType[]>([]);
  const [addId, setAddId] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const header = rows ? (hasHeader ? rows[0] : rows[0].map((_, i) => `Field${i + 1}`)) : [];
  const body = rows ? (hasHeader ? rows.slice(1) : rows) : [];
  const names = columnNames(header);

  const load = async (file: File) => {
    setError(null);
    if (file.size > 20 * 1024 * 1024) return setError("That file is larger than 20 MB.");
    const parsed = parseCsv(await file.text());
    if (!parsed.length) return setError("The file is empty.");
    const normalized = squareUp(parsed);
    setRows(normalized);
    setFileName(file.name);
    const base = baseName(file.name.replace(/\.[^.]+$/, ""));
    setTableName(uniqueObjectName(ws.doc, "table", base));
    const data = hasHeader ? normalized.slice(1) : normalized;
    setTypes(normalized[0].map((_, c) => inferType(data.map((r) => r[c]))));
  };

  const readSheet = async () => {
    setError(null);
    const ref = parseSheetUrl(url);
    if (!ref) return setError("That isn't a Google Sheets address. Open the sheet and copy the address from the browser's address bar (it starts https://docs.google.com/spreadsheets/).");
    setReading(true);
    try {
      const r = await fetchSheet(url, true);
      const parsed = squareUp(parseCsv(r.csv, ","));
      if (!parsed.length) return setError("That sheet is empty. If the data is on another tab, open that tab and copy its address.");
      setRows(parsed);
      setSheetInfo({ url: sheetUrlOf(ref), title: r.title });
      setFileName(r.title ?? "Google Sheet");
      setTableName(uniqueObjectName(ws.doc, "table", baseName(r.title ?? "Sheet")));
      const data = hasHeader ? parsed.slice(1) : parsed;
      setTypes(parsed[0].map((_, c) => inferType(data.map((row) => row[c]))));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setReading(false);
    }
  };

  const doLink = () => {
    if (!rows || !sheetInfo) return;
    const err = validateObjectName(ws.doc, "linked", tableName);
    if (err) return setError(err);
    const id = newId("lt");
    ws.update((d) => {
      d.linkedTables ??= [];
      d.linkedTables.push({ id, name: tableName.trim(), sheetUrl: sheetInfo.url, sheetHeader: hasHeader, ...(sheetInfo.title ? { sheetTitle: sheetInfo.title.slice(0, 200) } : {}) });
    });
    ws.openObject("linked", id);
    ws.setStatus(`Linked '${tableName.trim()}' to the Google Sheet. It's read-only here and shows the sheet's latest data each time it's opened (or on Refresh).`);
    onClose();
  };

  const doImport = () => {
    if (!rows) return;
    const err = validateObjectName(ws.doc, "table", tableName);
    if (err) return setError(err);
    if (addId && names.some((n) => n.toLowerCase() === "id")) return setError("The file already has a column named ID. Untick 'Add an ID primary key'.");
    const idFieldId = addId ? newId("f") : null;
    const { fields, rows: tableRows, skipped } = textToTable(body, names, { types, fieldId: () => newId("f"), rowId: () => newId("r"), idField: idFieldId ?? undefined });
    const allFields: Field[] = idFieldId ? [{ id: idFieldId, name: "ID", type: "AutoNumber", primaryKey: true }, ...fields] : fields;
    const id = newId("t");
    ws.update((d) => {
      d.tables.push({ id, name: tableName.trim(), fields: allFields, rows: tableRows, nextAutoNumber: tableRows.length + 1 });
    });
    ws.openObject("table", id);
    ws.setStatus(`Imported ${tableRows.length} record(s) into ${tableName.trim()}${skipped ? `; ${skipped} value(s) couldn't be converted and were left blank` : ""}.`);
    onClose();
  };

  return (
    <Modal
      title={sheet ? "Get External Data - Google Sheets" : "Get External Data - Text File"}
      onClose={onClose}
      width={720}
      footer={
        <>
          {mode === "link" ? (
            <button className="primary" disabled={!rows} onClick={doLink}>Link</button>
          ) : (
            <button className="primary" disabled={!rows} onClick={doImport}>Import</button>
          )}
          <button onClick={onClose}>Cancel</button>
        </>
      }
    >
      {sheet ? (
        <>
          <p>
            Paste the address of a Google Sheet that's shared with <strong>anyone with the link</strong> (in Google Sheets: Share → General access → Anyone with the link). To use a
            tab other than the first, open that tab before copying the address.
          </p>
          <form
            className="sheet-url"
            onSubmit={(e) => {
              e.preventDefault();
              void readSheet();
            }}
          >
            <input className="text-input" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://docs.google.com/spreadsheets/d/…" aria-label="Google Sheets address" autoFocus />
            <button type="submit" disabled={reading || !url.trim()}>{reading ? "Reading…" : rows ? "Read again" : "Read sheet"}</button>
          </form>
          {rows && canLink && (
            <div className="import-options" role="radiogroup" aria-label="Link or import">
              <label className="check-label">
                <input type="radio" checked={mode === "link"} onChange={() => setMode("link")} /> <span><strong>Link</strong> — read-only here, always shows the sheet's latest data</span>
              </label>
              <label className="check-label">
                <input type="radio" checked={mode === "import"} onChange={() => setMode("import")} /> <span><strong>Import a copy</strong> — a new table you can edit; later changes to the sheet aren't copied</span>
              </label>
            </div>
          )}
        </>
      ) : (
        <>
          <p>Import a comma, tab or semicolon separated text file (.csv, .txt) into a new table.</p>
          <input type="file" accept=".csv,.txt,.tsv,text/csv,text/plain" onChange={(e) => e.target.files?.[0] && load(e.target.files[0])} aria-label="Choose file" />
        </>
      )}
      {rows && (
        <>
          <div className="import-options">
            <label>
              Table name <input className="text-input" value={tableName} onChange={(e) => setTableName(e.target.value)} />
            </label>
            <label className="check-label">
              <input
                type="checkbox"
                checked={hasHeader}
                onChange={(e) => {
                  setHasHeader(e.target.checked);
                  const data = e.target.checked ? rows.slice(1) : rows;
                  setTypes(rows[0].map((_, c) => inferType(data.map((r) => r[c]))));
                }}
              />
              First row contains field names
            </label>
            {mode === "import" && (
              <label className="check-label">
                <input type="checkbox" checked={addId} onChange={(e) => setAddId(e.target.checked)} /> Add an ID primary key
              </label>
            )}
          </div>
          <div className="import-preview">
            <table className="datasheet">
              <thead>
                <tr>
                  {names.map((n, i) => (
                    <th key={i}>
                      <div>{n}</div>
                      {mode === "link" ? (
                        <div className="small muted">{FIELD_TYPE_LABELS[types[i]]}</div>
                      ) : (
                      <select value={types[i]} onChange={(e) => setTypes(types.map((t, j) => (j === i ? (e.target.value as FieldType) : t)))} aria-label={`Type for ${n}`}>
                        {FIELD_TYPES.filter((t) => t !== "AutoNumber").map((t) => (
                          <option key={t} value={t}>{FIELD_TYPE_LABELS[t]}</option>
                        ))}
                      </select>
                      )}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {body.slice(0, 8).map((r, ri) => (
                  <tr key={ri}>
                    {r.map((v, ci) => <td key={ci}>{v}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="small muted">
            {fileName}: {body.length} record(s). Showing the first {Math.min(8, body.length)}.
            {mode === "link" && " Linked sheets guess each column's type from its values every time they're read."}
          </div>
        </>
      )}
      {error && <div className="field-error">{error}</div>}
    </Modal>
  );
}
