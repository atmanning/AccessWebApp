import { produce } from "immer";
import { ScanStation } from "../scan/ScanStation";
import { usePublicReportSync } from "../reports/PublicReportDialog";
import { LayoutPicker } from "../ui/LayoutPicker";
import { useLayout, useLongPress } from "../ui/layout";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { emitUi } from "../learn/events";
import { IMAGE_ID_ANYWHERE } from "../../../shared/model";
import type { ConnectionInfo, LinkedTable, ObjectKind, ProjectDoc, ProjectRecord, RemoteForeignKey, RemoteTableInfo, UserInfo } from "../../../shared/model";
import { linkedRelations } from "../engine/queryDesign";
import { api, ApiError } from "../api";
import { Modal, showImportWarnings, useDialogs } from "../ui/dialogs";
import { dateShortcut, insertAtCaret, isTextBox, nowText } from "../ui/dateKeys";
import { mergeProjects } from "../../../shared/exchange";
import { MenuIcon, AccessIcon, BackIcon, CloseIcon, OBJECT_ICONS, RedoIcon, RelationshipsIcon, SaveIcon, UndoIcon, ConsoleIcon } from "../ui/icons";
import { ReportView } from "../views/FormReportViews";
import { FormRunView } from "../forms/FormRunView";
import { FormDesigner } from "../forms/FormDesigner";
import { ReportDesigner } from "../reports/ReportDesigner";
import { autoLayout } from "../forms/formLayout";
import { QueryDatasheet, QueryDesignView, QuerySqlView } from "../views/QueryViews";
import { RelationshipsView } from "../views/RelationshipsView";
import { TableDatasheet } from "../views/TableDatasheet";
import { TableDesign } from "../views/TableDesign";
import {
  defaultView,
  tabKey,
  viewsFor,
  WorkspaceContext,
  type StatusKind,
  type DeepLink,
  type OpenArgs,
  type RecordTarget,
  type Tab,
  type TabKind,
  type ViewCommands,
  type ViewName,
  type WorkspaceApi,
  useWorkspace as useWorkspaceDoc,
} from "./context";
import { findObject, KIND_LABEL, newId, newTable, uniqueObjectName, validateObjectName } from "./docOps";
import { ImportCsvDialog } from "./ImportCsvDialog";
import { AskQueryDialog } from "../ai/AskQueryDialog";
import { DescribeDatabaseDialog } from "../ai/DescribeDatabaseDialog";
import { buildDatabase, type BuildResult } from "../ai/buildDatabase";
import { schemaForAi } from "../ai/schemaForAi";
import { ShareDialog } from "./ShareDialog";
import { ConnectionDialog, ConnectionsManager, RemoteTablesDialog } from "./ConnectionDialogs";
import { OtherDatabaseDialog, type OtherDbMode } from "./OtherDatabaseDialog";
import { copyObject, PasteDialog, readClipboard, type ClipItem } from "./clipboard";
import { LinkedTableView, SqlConsoleView } from "../views/RemoteViews";
import { cleanName } from "../../../shared/exchange";
import { QUERY_TYPE_ICONS, typeOfQuery } from "./queryKinds";
import { FullScreenBar } from "./FullScreenBar";
import { NEW_LABELS_EVENT } from "../macros/runMacro";
import { NavPane, type Selection } from "./NavPane";
import { setPublicViewing } from "../engine/linked";
import { VersionStamp } from "../ui/VersionStamp";
import { prepareImage } from "../ui/images";
import { ExportSchemaDialog } from "./ExportSchemaDialog";
import { LabelsView } from "../reports/LabelsView";
import { LabelSetup } from "../reports/LabelSetup";
import { NewLabelsDialog } from "../reports/NewLabelsDialog";
import { defaultLabels } from "../reports/labels";
import { preloadSql, readSource } from "../engine/engine";
import { Ribbon } from "./Ribbon";
import { MacroDesignView } from "../macros/MacroBuilder";
import { useMacroRunner } from "../macros/useMacroRunner";
import { endAllFormSessions, endFormSession, resetRuntime } from "../macros/runtime";

export type SaveState = "saved" | "pending" | "saving" | "error" | "conflict";

/** What a side panel (Learn's Coach) can see of the open database. */
export interface SidePanelContext {
  doc: ProjectDoc;
  saveState: SaveState;
  /** Save now (Learn checks steps against the saved copy). */
  save: () => void;
}
const MAX_UNDO = 100;

export function Workspace(props: {
  project: ProjectRecord;
  user: UserInfo;
  onClose: () => void;
  onSignOut: () => void;
  /** Opens another database (used by Save a copy). */
  onOpenProject: (p: ProjectRecord) => void;
  /** Opened from a link to one record (a label's QR code). */
  deepLink?: DeepLink | null;
  /** A panel beside the documents (Learn's Coach, while a lesson is open). */
  sidePanel?: (ctx: SidePanelContext) => ReactNode;
}) {
  const role = props.project.role;
  const readOnly = role === "view";
  // Opened through its public link: view only, with exporting, copying and saving a copy turned off.
  const publicView = !!props.project.publicView;
  const guest = !props.user.id;
  setPublicViewing(publicView);
  const dialogs = useDialogs();
  const [doc, setDoc] = useState<ProjectDoc>(props.project.doc);
  const [name, setName] = useState(props.project.name);
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [selection, setSelection] = useState<Selection>(null);
  const [navCollapsed, setNavCollapsed] = useState(false);
  // Full screen: the open form on its own, like an app (FullScreenBar.tsx).
  const [fullScreen, setFullScreenState] = useState(() => !!props.deepLink?.full);
  // Phone layout: the navigation pane is a drawer that closes once something is opened.
  const { compact } = useLayout();
  const compactRef = useRef(compact);
  compactRef.current = compact;
  const [status, setStatusState] = useState<{ message: string; kind: StatusKind }>({ message: "Ready", kind: "info" });
  const [saveState, setSaveState] = useState<SaveState>("saved");
  const [backstage, setBackstage] = useState(false);
  const [importing, setImporting] = useState<false | "file" | "sheet">(false);
  // A server error while working on this database: the owner can send the admins a copy.
  const [serverError, setServerError] = useState<{ message: string; what: string } | null>(null);
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<{ projectId: string; message: string; what: string }>).detail;
      if (d.projectId === props.project.id) setServerError({ message: d.message, what: d.what });
    };
    window.addEventListener("accessweb:server-error", on);
    return () => window.removeEventListener("accessweb:server-error", on);
  }, [props.project.id]);
  /** Send a Copy for Support: asks first (what's sent, and an optional note), then sends it. */
  const sendSupportCopy = async (err: { message: string; what?: string }) => {
    const note = await dialogs.prompt(
      "Send a Copy for Support",
      <>
        <p>
          This sends the site's administrators a copy of <strong>{name}</strong> as it is now, records included, so they can find what went wrong. Only the
          administrators see it, and your database isn't changed.
        </p>
        <p className="small muted">The error: {err.message}</p>
        <p>Anything you'd like to tell them? (optional)</p>
      </>,
      "",
    );
    if (note === null) return;
    try {
      await api.sendSupportCopy(props.project.id, `${err.what ? `${err.what}: ` : ""}${err.message}`, note);
      setServerError(null);
      setStatus("Thank you. A copy was sent to the administrators, who'll look into it.");
    } catch (e) {
      setStatus((e as Error).message, "error");
    }
  };
  // The AI assistant: its buttons show when the site has it set up.
  const [aiDialog, setAiDialog] = useState<null | "query" | "tables">(null);
  const [aiConfigured, setAiConfigured] = useState(false);
  useEffect(() => {
    if (guest) return;
    api.aiStatus().then((s) => setAiConfigured(s.configured), () => undefined);
  }, [guest]);
  const [sourcePicker, setSourcePicker] = useState<"form" | "report" | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  // Saved MySQL connections for this database (loaded once, refreshed after changes).
  const [connections, setConnections] = useState<ConnectionInfo[] | null>(null);
  const [mysqlDialog, setMysqlDialog] = useState<"manage" | "link" | "import" | "new" | null>(null);
  // Which connection the Link/Import Tables dialog starts on, and where a new connection leads next.
  const [mysqlConn, setMysqlConn] = useState<string | undefined>(undefined);
  const [afterNewConn, setAfterNewConn] = useState<"link" | "import" | null>(null);
  const showRemoteTables = (mode: "link" | "import", connectionId?: string) => {
    setMysqlConn(connectionId);
    setMysqlDialog(mode);
  };
  const refreshConnections = useCallback(async () => {
    if (publicView) return setConnections([]); // connection details aren't public
    try {
      setConnections((await api.listConnections(props.project.id)).connections);
    } catch {
      setConnections([]);
    }
  }, [props.project.id, publicView]);
  useEffect(() => {
    void refreshConnections();
  }, [refreshConnections]);
  const [, forceRibbon] = useState(0);

  const revision = useRef(props.project.revision);
  const docRef = useRef(doc);
  docRef.current = doc;
  const history = useRef<{ past: ProjectDoc[]; future: ProjectDoc[] }>({ past: [], future: [] });
  const commands = useRef(new Map<string, ViewCommands>());
  const savedDoc = useRef(doc);
  const saving = useRef(false);

  const setStatus = useCallback((message: string, kind: StatusKind = "info") => setStatusState({ message: message || "Ready", kind }), []);

  // ---- Saving -----------------------------------------------------------------------------
  const save = useCallback(async () => {
    if (saving.current) return;
    const toSave = docRef.current;
    if (toSave === savedDoc.current) {
      setSaveState("saved");
      return;
    }
    saving.current = true;
    setSaveState("saving");
    try {
      const res = await api.saveProject(props.project.id, revision.current, { doc: toSave });
      revision.current = res.project.revision;
      savedDoc.current = toSave;
      setSaveState(docRef.current === toSave ? "saved" : "pending");
    } catch (e) {
      const err = e as ApiError;
      setSaveState(err.status === 409 ? "conflict" : "error");
      setStatus(err.message, "error");
    } finally {
      saving.current = false;
    }
  }, [props.project.id, setStatus]);

  useEffect(() => {
    if (doc === savedDoc.current || saveState === "conflict") return;
    setSaveState((s) => (s === "saving" ? s : "pending"));
    const t = setTimeout(save, 700);
    return () => clearTimeout(t);
  }, [doc, save, saveState]);

  // Retry a pending save after an in-flight one finishes.
  useEffect(() => {
    if (saveState === "pending" && !saving.current) {
      const t = setTimeout(save, 700);
      return () => clearTimeout(t);
    }
  }, [saveState, save]);

  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (docRef.current !== savedDoc.current) e.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);

  // ---- Document updates and undo -----------------------------------------------------------
  const update = useCallback((recipe: (d: ProjectDoc) => void) => {
    if (readOnly) {
      setStatus("You have view-only access to this database. Use Save a copy to make your own editable version.", "error");
      return;
    }
    const prev = docRef.current;
    const next = produce(prev, recipe);
    if (next === prev) return;
    history.current.past.push(prev);
    if (history.current.past.length > MAX_UNDO) history.current.past.shift();
    history.current.future = [];
    docRef.current = next;
    setDoc(next);
  }, [readOnly, setStatus]);

  const undo = useCallback(() => {
    const prev = history.current.past.pop();
    if (!prev) return setStatus("Nothing to undo.");
    history.current.future.push(docRef.current);
    docRef.current = prev;
    setDoc(prev);
    setStatus("Undone.");
  }, [setStatus]);

  const redo = useCallback(() => {
    const next = history.current.future.pop();
    if (!next) return setStatus("Nothing to redo.");
    history.current.past.push(docRef.current);
    docRef.current = next;
    setDoc(next);
    setStatus("Redone.");
  }, [setStatus]);

  // ---- Tabs ------------------------------------------------------------------------------
  const openObject = useCallback((kind: TabKind, id: string, view?: ViewName, goto?: Omit<RecordTarget, "n">, open?: Omit<OpenArgs, "n">) => {
    const key = tabKey(kind, id);
    const target = goto ? { ...goto, n: Date.now() } : undefined;
    const how = open ? { ...open, n: Date.now() } : undefined;
    setTabs((ts) => {
      const existing = ts.find((t) => t.key === key);
      if (existing) {
        if (!target && !how && (!view || existing.view === view)) return ts;
        return ts.map((t) =>
          t.key === key
            ? { ...t, ...(view ? { view } : {}), ...(target ? { goto: target, view: view ?? defaultView(kind) } : {}), ...(how ? { open: how, view: view ?? defaultView(kind) } : {}) }
            : t,
        );
      }
      return [...ts, { key, kind, id, view: view ?? defaultView(kind), ...(target ? { goto: target } : {}), ...(how ? { open: how } : {}) }];
    });
    setActiveKey(key);
    setBackstage(false);
    if (compactRef.current) setNavCollapsed(true);
    if (kind !== "relationships" && kind !== "console") setSelection({ kind, id });
  }, []);

  // Opened from a record's link (a label's QR code): show that form or table at the record.
  // After AutoExec, so a form it opens (a Welcome screen) doesn't cover the one the link is for.
  const openDeepLink = useCallback(() => {
    const l = props.deepLink;
    if (!l) return;
    const d = docRef.current;
    const exists = (l.kind === "form" ? d.forms : l.kind === "report" ? d.reports : d.tables).some((x) => x.id === l.id);
    if (!exists) return setStatus(`The ${l.kind} that link opens isn't in this database any more.`, "error");
    if (l.kind === "report" || !l.field) openObject(l.kind, l.id);
    else openObject(l.kind, l.id, undefined, { field: l.field, value: l.value ?? "" });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const closeTab = useCallback((key: string) => {
    endFormSession(key);
    setTabs((ts) => {
      const i = ts.findIndex((t) => t.key === key);
      if (i < 0) return ts;
      const next = ts.filter((t) => t.key !== key);
      setActiveKey((a) => (a === key ? (next[i] ?? next[i - 1])?.key ?? null : a));
      return next;
    });
  }, []);

  const setTabView = useCallback((key: string, view: ViewName) => {
    setTabs((ts) => ts.map((t) => (t.key === key ? { ...t, view } : t)));
    setStatus("");
  }, [setStatus]);

  const registerCommands = useCallback((key: string, cmds: ViewCommands | null) => {
    const before = signature(commands.current.get(key));
    if (cmds) commands.current.set(key, cmds);
    else commands.current.delete(key);
    // Redraw the ribbon only when what it shows changes (which buttons are enabled, pressed states).
    if (signature(cmds ?? undefined) !== before) forceRibbon((n) => n + 1);
  }, []);

  // Close tabs whose objects were deleted (e.g. by undo of a create).
  useEffect(() => {
    setTabs((ts) => {
      const alive = ts.filter((t) => t.kind === "relationships" || t.kind === "console" || findObject(doc, t.kind, t.id));
      return alive.length === ts.length ? ts : alive;
    });
  }, [doc]);
  useEffect(() => {
    if (activeKey && !tabs.some((t) => t.key === activeKey)) setActiveKey(tabs[tabs.length - 1]?.key ?? null);
  }, [tabs, activeKey]);

  const activeTab = tabs.find((t) => t.key === activeKey) ?? null;

  // Learn's Coach panel follows what's opened, the File menu and the Navigation Pane (see learn/events.ts).
  useEffect(() => {
    if (!activeTab) return;
    const name = activeTab.kind === "relationships" ? "Relationships" : activeTab.kind === "console" ? undefined : findObject(docRef.current, activeTab.kind, activeTab.id)?.name;
    emitUi({ type: "view", kind: activeTab.kind, view: activeTab.view, ...(name ? { name } : {}) });
  }, [activeTab?.key, activeTab?.view]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (backstage) emitUi({ type: "backstage" });
  }, [backstage]);
  const navFirst = useRef(true);
  useEffect(() => {
    if (navFirst.current) return void (navFirst.current = false);
    emitUi({ type: "navPane", collapsed: navCollapsed });
  }, [navCollapsed]);
  const setFullScreen = useCallback((on: boolean) => {
    setFullScreenState(on);
    // The browser's own full screen too, where it has one (not iPhones): no address bar.
    try {
      const el = document.documentElement as HTMLElement & { webkitRequestFullscreen?: () => void };
      if (on && !document.fullscreenElement && el.requestFullscreen && window.matchMedia("(pointer: coarse)").matches) void el.requestFullscreen().catch(() => {});
      if (!on && document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    } catch {
      /* no browser full screen */
    }
  }, []);
  // Closing the last thing open (a form's Close button) leaves full screen.
  const hadTabs = useRef(false);
  useEffect(() => {
    if (tabs.length) hadTabs.current = true;
    else if (fullScreen && hadTabs.current) setFullScreen(false);
  }, [tabs.length, fullScreen, setFullScreen]);
  // The address shows what's open full screen, so reloading keeps it and it can be bookmarked
  // (or added to a phone's home screen).
  const fullLink = fullScreen && activeTab?.kind === "form" ? `${location.origin}${location.pathname}?db=${encodeURIComponent(props.project.id)}&open=form:${encodeURIComponent(activeTab.id)}&full=1` : undefined;
  useEffect(() => {
    const q = new URLSearchParams(location.search);
    if (q.get("db") !== props.project.id) return;
    if (fullLink) {
      if (location.href !== fullLink) window.history.replaceState(null, "", fullLink);
    } else if (!fullScreen && (q.has("full") || q.has("open"))) {
      for (const k of ["open", "full", "key", "rec"]) q.delete(k);
      window.history.replaceState(null, "", `${location.pathname}?${q}`);
    }
  }, [fullLink, fullScreen, props.project.id]);

  const wsApi: WorkspaceApi = useMemo(
    () => ({
      projectId: props.project.id,
      projectName: name,
      doc,
      update,
      openObject,
      closeTab,
      getDoc: () => docRef.current,
      closeAll: () => {
        endAllFormSessions();
        setTabs([]);
      },
      setTabView,
      activeKey,
      setStatus,
      registerCommands,
      readOnly,
      role,
      signedIn: !guest,
      connections,
      refreshConnections,
      // Public viewers read pictures through the public route.
      imageUrl: (imageId: string, projectId = props.project.id) =>
        publicView && projectId === props.project.id ? `/api/public/${projectId}/images/${imageId}` : `/api/projects/${projectId}/images/${imageId}`,
      uploadImage: async (file: Blob) => (await api.uploadImage(props.project.id, await prepareImage(file))).id,
      copyPicturesFrom: (sourceProjectId: string, objects: unknown) => {
        if (sourceProjectId === props.project.id) return;
        const ids = [...new Set(JSON.stringify(objects).match(IMAGE_ID_ANYWHERE) ?? [])];
        if (!ids.length) return;
        api.copyImages(props.project.id, sourceProjectId, ids).catch((e: Error) => setStatus(`The pictures couldn't be copied: ${e.message}`, "error"));
      },
    }),
    [props.project.id, name, doc, update, openObject, closeTab, setTabView, activeKey, setStatus, registerCommands, readOnly, connections, refreshConnections, publicView, role, guest],
  );

  // Public report links follow the data while an owner or editor has the database open.
  usePublicReportSync(wsApi);

  // ---- Commands ----------------------------------------------------------------------------
  const createTable = (design: boolean) => {
    let id = "";
    update((d) => {
      id = newTable(d).id;
    });
    openObject("table", id, design ? "design" : "datasheet");
  };

  const createQuery = () => {
    const id = newId("q");
    update((d) => {
      d.queries.push({ id, name: uniqueObjectName(d, "query", "Query1"), mode: "design", sql: "", design: { tables: [], columns: [] } });
    });
    openObject("query", id, "design");
  };

  const createFromSource = (kind: "form" | "report", source: { kind: "table" | "query"; id: string }) => {
    const src = findObject(doc, source.kind, source.id);
    if (!src) return;
    const columns =
      source.kind === "table"
        ? doc.tables.find((t) => t.id === source.id)!.fields.map((f) => f.name)
        : [];
    const id = newId(kind === "form" ? "fm" : "rp");
    update((d) => {
      const name = uniqueObjectName(d, kind, src.name);
      if (kind === "form") {
        // Table forms get their designed layout now; query forms get one from the query's fields when first opened.
        const t = source.kind === "table" ? d.tables.find((x) => x.id === source.id) : undefined;
        const layout = t ? autoLayout(src.name, t.fields.map((f) => ({ name: f.name, field: f }))) : undefined;
        d.forms.push({ id, name, title: src.name, source, columns, ...(layout ? { layout } : {}) });
      } else d.reports.push({ id, name, title: src.name, source, columns });
    });
    // Query columns are only known after running it; let report design view fill them in.
    openObject(kind, id, source.kind === "query" && kind === "report" ? "design" : undefined);
    if (source.kind === "query" && kind === "report") setStatus("Tick the fields to show on the report, then switch to Report View.");
    else if (kind === "form") setStatus("Form created. Switch to Design View to move fields, add buttons and pick a theme.");
  };

  /**
   * Create > Form Design: a blank form opened in Design View, like Access. Its record source is the
   * table or query selected in the Navigation Pane (or the first table); change it in the Property Sheet.
   */
  const createFormDesign = () => {
    const pick =
      selection && (selection.kind === "table" || selection.kind === "query")
        ? (selection as { kind: "table" | "query"; id: string })
        : doc.tables[0]
          ? { kind: "table" as const, id: doc.tables[0].id }
          : doc.queries[0]
            ? { kind: "query" as const, id: doc.queries[0].id }
            : null;
    if (!pick) return dialogs.alert("Microsoft Access Web", "Create a table first, then design a form for it.");
    const src = findObject(doc, pick.kind, pick.id)!;
    const id = newId("fm");
    update((d) => {
      d.forms.push({
        id,
        name: uniqueObjectName(d, "form", "Form1"),
        title: "",
        source: pick,
        columns: [],
        layout: { width: 640, sections: { header: 0, detail: 320, footer: 0 }, theme: "modern", controls: [] },
      });
    });
    openObject("form", id, "design");
    setStatus(`Blank form for ${pick.kind} '${src.name}'. Drag fields from the field list, or add controls from the Form Design tab. Change the record source in the Property Sheet.`);
  };

  const createFormOrReport = (kind: "form" | "report") => {
    if (selection && (selection.kind === "table" || selection.kind === "query")) {
      createFromSource(kind, selection as { kind: "table" | "query"; id: string });
    } else if (!doc.tables.length && !doc.queries.length) {
      dialogs.alert("Microsoft Access Web", `Create a table first, then make a ${kind} from it.`);
    } else setSourcePicker(kind);
  };

  const accessInput = useRef<HTMLInputElement>(null);

  /** External Data > Access: adds another Access file's tables and queries to this database. */
  const importAccessFile = async (file: File) => {
    setStatus(`Reading ${file.name}…`);
    try {
      const { doc: incoming, warnings } = await api.convertAccess(file);
      const records = incoming.tables.reduce((n, t) => n + t.rows.length, 0);
      if (!incoming.tables.length && !incoming.queries.length && !incoming.forms.length && !incoming.reports.length) {
        setStatus("");
        await showImportWarnings(dialogs, warnings, `Nothing in ${file.name} could be imported.`);
        return;
      }
      const ok = await dialogs.confirm(
        "Get External Data - Access Database",
        <>
          <p>
            Import {incoming.tables.length} table(s) with {records.toLocaleString()} record(s), {incoming.queries.length} query(ies),{" "}
            {incoming.forms.length} form(s), {incoming.reports.length} report(s) and {incoming.relationships.length} relationship(s) from{" "}
            <strong>{file.name}</strong> into this database?
          </p>
          {incoming.tables.length > 0 && <p className="small muted">Tables: {incoming.tables.map((t) => t.name).join(", ")}</p>}
          <p className="small muted">Objects whose names are already used here get a number added, as in Access.</p>
        </>,
        { okLabel: "Import" },
      );
      if (!ok) return setStatus("");
      const { doc: merged, renamed } = mergeProjects(docRef.current, incoming);
      update((d) => {
        d.tables = merged.tables;
        d.queries = merged.queries;
        d.forms = merged.forms;
        d.reports = merged.reports;
        d.relationships = merged.relationships;
      });
      setStatus(
        `Imported ${incoming.tables.length} table(s), ${incoming.queries.length} query(ies), ${incoming.forms.length} form(s) and ${incoming.reports.length} report(s) from ${file.name}.`,
      );
      const notes = [...renamed.map((r) => `Renamed to avoid a clash: ${r}.`), ...warnings];
      if (notes.length) showImportWarnings(dialogs, notes, "Imported, with these notes:");
    } catch (e) {
      setStatus((e as Error).message, "error");
      dialogs.alert("Get External Data - Access Database", (e as Error).message);
    }
  };

  const exportAccess = async () => {
    setStatus("Preparing your Access database…");
    try {
      await save();
      if (docRef.current !== savedDoc.current) await save();
      const { notes } = await api.downloadAccdb(props.project.id, name);
      setStatus(`Exported ${name}.accdb. Saved queries are listed in the _SavedQueries table.`);
      if (notes.length) {
        dialogs.alert(
          "Export to Access",
          <>
            <p>{name}.accdb is downloaded. Some records didn't fit Access's rules, so the export adjusted these:</p>
            <ul>{notes.map((n, i) => <li key={i}>{n}</li>)}</ul>
          </>,
        );
      }
    } catch (e) {
      setStatus((e as Error).message, "error");
      const serverSide = (e as { status?: number }).status !== undefined && (e as { status: number }).status >= 500 && role === "owner";
      if (!serverSide) return void dialogs.alert("Export to Access", `The export didn't work: ${(e as Error).message}`);
      const send = await dialogs.confirm("Export to Access", <>The export didn't work: {(e as Error).message}<p>You can send the administrators a copy of this database so they can find the problem.</p></>, { okLabel: "Send a Copy for Support", cancelLabel: "Close" });
      if (send) await sendSupportCopy({ message: (e as Error).message, what: "Export to Access" });
      else setServerError(null);
    }
  };

  const renameDatabase = async () => {
    const next = await dialogs.prompt("Rename Database", "Database name:", name, (v) =>
      validateObjectName({ version: 1, tables: [], queries: [], forms: [], reports: [], relationships: [] }, "table", v),
    );
    if (!next || next === name) return;
    try {
      await save();
      const res = await api.saveProject(props.project.id, revision.current, { name: next });
      revision.current = res.project.revision;
      setName(next);
    } catch (e) {
      setStatus((e as Error).message, "error");
    }
  };

  const reloadFromServer = async (message = "Reloaded the latest version.") => {
    const { project } = publicView ? await api.getPublicProject(props.project.id) : await api.getProject(props.project.id);
    revision.current = project.revision;
    savedDoc.current = project.doc;
    docRef.current = project.doc;
    history.current = { past: [], future: [] };
    setDoc(project.doc);
    setName(project.name);
    setSaveState("saved");
    setStatus(message);
  };

  // Shared databases: pick up other people's saves. With no unsaved local changes we reload
  // quietly; otherwise the next save reports the conflict and offers a reload.
  useEffect(() => {
    let stopped = false;
    const check = async () => {
      if (document.hidden || saving.current) return;
      try {
        const r = publicView ? await api.getPublicRevision(props.project.id) : await api.getRevision(props.project.id);
        if (stopped || r.revision <= revision.current) return;
        if (docRef.current === savedDoc.current) {
          await reloadFromServer(r.updatedByName ? `Updated with changes from ${r.updatedByName}.` : "Updated with the latest changes.");
        }
      } catch {
        /* offline or access removed: the next save will say so */
      }
    };
    const timer = setInterval(check, 8000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [props.project.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const [sharing, setSharing] = useState(false);
  const [schemaExport, setSchemaExport] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [newLabels, setNewLabels] = useState(false);
  const [labelsFrom, setLabelsFrom] = useState<{ kind: "table" | "query"; id: string } | null>(null);
  // A macro's RunMenuCommand NewLabels (Access's Label Wizard, as the templates' "Mailing labels" buttons run it).
  useEffect(() => {
    const show = (e: Event) => {
      const name = String((e as CustomEvent).detail ?? "").toLowerCase();
      const t = docRef.current.tables.find((x) => x.name.toLowerCase() === name);
      const q = t ? undefined : docRef.current.queries.find((x) => x.name.toLowerCase() === name);
      setLabelsFrom(t ? { kind: "table", id: t.id } : q ? { kind: "query", id: q.id } : null);
      setNewLabels(true);
    };
    window.addEventListener(NEW_LABELS_EVENT, show);
    return () => window.removeEventListener(NEW_LABELS_EVENT, show);
  }, []);
  /** Create → Labels: a labels report with a starting layout from the source's fields. */
  const createLabels = async (source: { kind: "table" | "query"; id: string }, preset: string, qr: boolean) => {
    setNewLabels(false);
    setLabelsFrom(null);
    const src = findObject(docRef.current, source.kind, source.id);
    if (!src) return;
    const columns = await readSource(docRef.current, source).then((r) => r.columns, () => [] as string[]);
    const id = newId("rp");
    update((d) => {
      d.reports.push({ id, name: uniqueObjectName(d, "report", `${src.name} Labels`), title: `${src.name} Labels`, source, columns: [], labels: defaultLabels(d, source, columns, preset, qr) });
    });
    openObject("report", id);
    setStatus("Labels created. Switch to Design View to change the size, margins, text or QR code; Print when they look right.");
  };

  // ---- MySQL connections ----

  const openConsole = (c?: ConnectionInfo) => {
    const target = c ?? connections?.[0];
    if (!target) {
      setMysqlDialog("new");
      return;
    }
    setMysqlDialog(null);
    openObject("console", target.id);
  };

  const linkTables = async (c: ConnectionInfo, tables: RemoteTableInfo[]) => {
    // Their foreign keys come too, so Query Design joins linked tables like related ones.
    const fks = await api.remoteForeignKeys(props.project.id, c.id).then((r) => r.foreignKeys, () => null);
    const ids: string[] = [];
    update((d) => {
      d.linkedTables ??= [];
      for (const t of tables) {
        const id = newId("lt");
        ids.push(id);
        d.linkedTables.push({
          id,
          name: uniqueObjectName(d, "linked", cleanName(t.name, "Linked")),
          connectionId: c.id,
          remoteTable: t.name,
          ...(fks ? { foreignKeys: foreignKeysOf(fks, t.name) } : {}),
        });
      }
    });
    setMysqlDialog(null);
    const related = fks ? linkedRelations(docRef.current).filter((r) => ids.some((id) => docRef.current.linkedTables?.find((l) => l.id === id && (l.name === r.fromTable || l.name === r.toTable)))).length : 0;
    setStatus(
      `Linked ${tables.length} table(s) from ${c.name}. They're in the Tables group with a link icon.` +
        (related ? " Their foreign keys join them automatically in Query Design." : fks ? "" : " (Their foreign keys couldn't be read.)"),
    );
    if (ids.length === 1) openObject("linked", ids[0]);
  };

  // Tables linked before foreign keys were read: read them once, quietly (not an undo step).
  useEffect(() => {
    if (readOnly || publicView || !connections) return;
    const pending = [...new Set((doc.linkedTables ?? []).filter((l) => l.connectionId && l.remoteTable && !l.foreignKeys).map((l) => l.connectionId!))];
    const known = pending.filter((cid) => connections.some((c) => c.id === cid && c.database));
    if (!known.length) return;
    let cancelled = false;
    void (async () => {
      for (const cid of known) {
        const fks = await api.remoteForeignKeys(props.project.id, cid).then((r) => r.foreignKeys, () => null);
        if (cancelled || !fks) continue;
        const next = produce(docRef.current, (d) => {
          for (const l of d.linkedTables ?? []) if (l.connectionId === cid && l.remoteTable && !l.foreignKeys) l.foreignKeys = foreignKeysOf(fks, l.remoteTable);
        });
        if (next === docRef.current) continue;
        // Keep undo history pointing at documents that already have them, so undo doesn't drop them.
        history.current.past = history.current.past.map((p) =>
          produce(p, (d) => {
            for (const l of d.linkedTables ?? []) if (l.connectionId === cid && l.remoteTable && !l.foreignKeys) l.foreignKeys = foreignKeysOf(fks, l.remoteTable);
          }),
        );
        docRef.current = next;
        setDoc(next);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [connections, (doc.linkedTables ?? []).map((l) => `${l.id}:${!!l.foreignKeys}`).join(",")]); // eslint-disable-line react-hooks/exhaustive-deps

  const importTables = async (c: ConnectionInfo, tables: RemoteTableInfo[]) => {
    try {
      const { doc: incoming, warnings } = await api.importRemoteTables(props.project.id, c.id, tables.map((t) => t.name));
      const { doc: merged, renamed } = mergeProjects(docRef.current, incoming);
      update((d) => {
        d.tables = merged.tables;
        d.relationships = merged.relationships;
      });
      setMysqlDialog(null);
      const records = incoming.tables.reduce((n, t) => n + t.rows.length, 0);
      setStatus(`Imported ${incoming.tables.length} table(s) with ${records.toLocaleString()} record(s) from ${c.name}.`);
      const notes = [...renamed.map((r) => `Renamed to avoid a clash: ${r}.`), ...warnings];
      if (notes.length) showImportWarnings(dialogs, notes, "Imported, with these notes:");
    } catch (e) {
      dialogs.alert("Import from MySQL", (e as Error).message);
    }
  };

  const [otherDb, setOtherDb] = useState<OtherDbMode | null>(null);

  // ---- Copy / paste ----
  const [pasting, setPasting] = useState<ClipItem | null>(null);
  const copySelected = (kind?: ObjectKind, id?: string) => {
    if (publicView) return setStatus("Copying is turned off for this public database.", "error");
    const target = kind && id ? { kind, id } : selection;
    if (!target) return setStatus("Select a table, query, form or report in the Navigation Pane to copy it.", "error");
    const item = copyObject(docRef.current, props.project.id, target.kind, target.id);
    if (item) setStatus(`Copied ${KIND_LABEL[target.kind].toLowerCase()} '${item.object.name}'. Press Ctrl+V or Paste to paste it, here or in another database.`);
  };
  const paste = () => {
    if (readOnly) return setStatus("You have view-only access to this database.", "error");
    const item = readClipboard();
    if (!item) return setStatus("Nothing to paste. Copy a table, query, form or report first (Ctrl+C).", "error");
    setPasting(item);
  };

  const saveCopy = async () => {
    const copyName = await dialogs.prompt("Save a copy", "Name for your copy:", `${name} (copy)`.slice(0, 64), (v) =>
      validateObjectName({ version: 1, tables: [], queries: [], forms: [], reports: [], relationships: [] }, "table", v),
    );
    if (!copyName) return;
    try {
      await save();
      const { project } = await api.copyProject(props.project.id, copyName);
      props.onOpenProject(project);
      setStatus(`This is your own copy, "${copyName}". You can edit it.`);
    } catch (e) {
      dialogs.alert("Save a copy", (e as Error).message);
    }
  };

  // ---- Keyboard shortcuts --------------------------------------------------------------------
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName);
      const mod = e.ctrlKey || e.metaKey;
      // Ctrl+; / Ctrl+Shift+; in any text box (forms, criteria, properties). Datasheets handle their own.
      const shortcut = dateShortcut(e);
      if (shortcut && !e.defaultPrevented) {
        if (isTextBox(target)) {
          e.preventDefault();
          // Form controls say whether their field can hold a date (Number, Currency can't).
          if (target.dataset.acceptsDate === "false") setStatus(`This field can't hold a ${shortcut}.`, "error");
          else insertAtCaret(target, nowText(shortcut));
        }
        return;
      }
      if (mod && e.key.toLowerCase() === "s") {
        e.preventDefault();
        save();
      } else if (mod && !typing && e.key.toLowerCase() === "z" && !e.shiftKey) {
        e.preventDefault();
        undo();
      } else if (mod && !typing && (e.key.toLowerCase() === "y" || (e.key.toLowerCase() === "z" && e.shiftKey))) {
        e.preventDefault();
        redo();
      } else if (e.key === "F11") {
        e.preventDefault();
        setNavCollapsed((c) => !c);
      } else if (mod && e.key === "F4" && activeKey) {
        e.preventDefault();
        closeTab(activeKey);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [save, undo, redo, activeKey, closeTab]);

  const signOut = async () => {
    await save();
    props.onSignOut();
  };
  // Back to the start page, after saving (asks first if something couldn't be saved).
  const closeDatabase = async () => {
    await save();
    if (docRef.current !== savedDoc.current && !(await dialogs.confirm("Close", "Some changes haven't been saved yet. Close anyway?", { okLabel: "Close" }))) return;
    setFullScreen(false);
    props.onClose();
  };
  const saveLabel = { saved: "All changes saved", pending: "Unsaved changes", saving: "Saving…", error: "Not saved — will retry", conflict: "Changed elsewhere" }[saveState];
  // Ribbon buttons call the view's latest handler, so they always see current state.
  const live = liveCommands(commands.current, activeKey);
  const activeCommands = publicView ? { ...live, exportText: undefined, print: live.print } : live;

  return (
    <WorkspaceContext.Provider value={wsApi}>
      <AutoExec key={props.project.id} then={openDeepLink} />
      <div className={`app-shell ${fullScreen && activeTab ? "full-screen" : ""}`}>
        {fullScreen && activeTab && (
          <FullScreenBar
            doc={doc}
            title={(() => {
              const o = activeTab.kind === "form" ? doc.forms.find((f) => f.id === activeTab.id) : activeTab.kind === "report" ? doc.reports.find((r) => r.id === activeTab.id) : undefined;
              return o ? o.title || o.name : "";
            })()}
            canGoBack={tabs.length > 1}
            onBack={() => closeTab(activeTab.key)}
            activeFormId={activeTab.kind === "form" ? activeTab.id : undefined}
            onOpenForm={(id) => openObject("form", id, "form")}
            onExit={() => setFullScreen(false)}
            onCloseDatabase={props.project && !guest ? closeDatabase : undefined}
            link={fullLink}
            onCopied={(ok) => setStatus(ok ? "Copied. Open the link on a phone (and add it to the home screen) to use this form like an app." : `Couldn't copy. The link is ${fullLink}`, ok ? "info" : "error")}
          />
        )}
        <header className="title-bar">
          <div className="qat">
            {compact ? (
              <button className="icon-btn light nav-burger" onClick={() => setNavCollapsed((c) => !c)} aria-label={navCollapsed ? "Show objects" : "Hide objects"} aria-expanded={!navCollapsed}>
                <MenuIcon size={18} />
              </button>
            ) : (
              <AccessIcon size={18} />
            )}
            {!compact && <button className="icon-btn light" title="Save (Ctrl+S)" onClick={save} aria-label="Save"><SaveIcon size={14} /></button>}
            <button className="icon-btn light" title="Undo (Ctrl+Z)" onClick={undo} aria-label="Undo"><UndoIcon size={14} /></button>
            <button className="icon-btn light" title="Redo (Ctrl+Y)" onClick={redo} aria-label="Redo"><RedoIcon size={14} /></button>
          </div>
          <div className="title-text">
            {compact ? <>{name}{readOnly ? " (Read-Only)" : ""}</> : <>{name} : Database{readOnly ? " (Read-Only)" : ""} - Access Web</>}
          </div>
          {role === "owner" ? (
            <button className="title-share" onClick={() => setSharing(true)} title="Share this database with other people">
              Share
            </button>
          ) : publicView ? (
            guest && (
              <button className="title-share" onClick={props.onSignOut} title="Sign in or create an account">
                Sign in
              </button>
            )
          ) : (
            <button className="title-share" onClick={saveCopy} title="Make your own copy of this database">
              Save a copy
            </button>
          )}
          <div className="title-user" title={props.user.email}>{props.user.name}</div>
          <VersionStamp className="title-version" />
        </header>

        <Ribbon
          tab={activeTab}
          commands={activeCommands}
          actions={{
            openBackstage: () => setBackstage(true),
            setView: (v) => activeKey && setTabView(activeKey, v),
            createTable: () => createTable(false),
            createTableDesign: () => createTable(true),
            createQueryDesign: createQuery,
            createForm: () => createFormOrReport("form"),
            createFormDesign: readOnly ? undefined : createFormDesign,
            createReport: () => createFormOrReport("report"),
            scanTags: readOnly ? undefined : () => setScanning(true),
            aiQuery: readOnly || !aiConfigured ? undefined : () => setAiDialog("query"),
            aiTables: readOnly || !aiConfigured ? undefined : () => setAiDialog("tables"),
            createMacro: readOnly
              ? undefined
              : () => {
                  const id = newId("mc");
                  update((d) => {
                    d.macros = [...(d.macros ?? []), { id, name: uniqueObjectName(d, "macro", "Macro1"), steps: [] }];
                  });
                  openObject("macro", id, "design");
                  setStatus("Add actions with Add New Action, then Save. Open the macro from the Navigation Pane to run it.");
                },
            createLabels: readOnly ? undefined : () => (doc.tables.length || doc.queries.length ? setNewLabels(true) : setStatus("Create a table first.", "error")),
            importText: publicView ? undefined : () => setImporting("file"),
            googleSheets: publicView || readOnly ? undefined : () => setImporting("sheet"),
            importAccess: publicView ? undefined : () => accessInput.current?.click(),
            copy: selection && !publicView ? () => copySelected() : undefined,
            paste: readOnly ? undefined : paste,
            mysqlConnections: publicView ? undefined : () => setMysqlDialog("manage"),
            mysqlLink: readOnly ? undefined : () => (connections?.length ? showRemoteTables("link") : (setAfterNewConn("link"), setMysqlDialog("new"))),
            mysqlImport: readOnly ? undefined : () => (connections?.length ? showRemoteTables("import") : (setAfterNewConn("import"), setMysqlDialog("new"))),
            mysqlConsole: readOnly ? undefined : () => openConsole(),
            otherDbImport: readOnly ? undefined : () => setOtherDb("import"),
            otherDbLink: readOnly ? undefined : () => setOtherDb("link"),
            exportAccess: publicView ? undefined : exportAccess,
            openRelationships: () => openObject("relationships", "main"),
            refresh: () => setRefreshKey((k) => k + 1),
          }}
        />

        {saveState === "conflict" && (
          <div className="message-bar">
            <strong>Changed elsewhere.</strong> {status.kind === "error" ? status.message : "Someone (or you, in another window) changed this database."} Your
            latest changes weren't saved. Reload to get the newest version, then make them again.
            <button onClick={() => reloadFromServer()}>Reload latest</button>
          </div>
        )}
        {publicView && (
          <div className="message-bar readonly-bar">
            <strong>Public view.</strong> {props.project.ownerName} published this database for anyone with the link to view. You can
            browse it and run its queries, forms and reports; exporting and copying are turned off.
            {guest && <button onClick={props.onSignOut}>Sign in</button>}
          </div>
        )}
        {readOnly && !publicView && (
          <div className="message-bar readonly-bar">
            <strong>Read-only.</strong> {props.project.ownerName} shared this database with you to view. You can run queries and export it.
            <button onClick={saveCopy}>Save a copy</button>
          </div>
        )}

        <div className="main-area">
          <NavPane
            selection={selection}
            onSelect={setSelection}
            collapsed={navCollapsed}
            onToggle={() => setNavCollapsed((c) => !c)}
            onCopy={copySelected}
            onPaste={paste}
            onCloseDatabase={guest ? undefined : closeDatabase}
            onSignOut={signOut}
            signOutLabel={guest ? "Sign in" : "Sign out"}
          />
          <section className="document-area">
            {tabs.length > 0 && (
              <div className="doc-tabs" role="tablist">
                {tabs.map((t) => {
                  const obj =
                    t.kind === "relationships"
                      ? { name: "Relationships" }
                      : t.kind === "console"
                        ? { name: `SQL: ${connections?.find((c) => c.id === t.id)?.name ?? "MySQL"}` }
                        : findObject(doc, t.kind, t.id);
                  const q = t.kind === "query" ? doc.queries.find((x) => x.id === t.id) : undefined;
                  const Icon =
                    t.kind === "relationships" ? RelationshipsIcon : t.kind === "console" ? ConsoleIcon : q ? QUERY_TYPE_ICONS[typeOfQuery(q)] : OBJECT_ICONS[t.kind];
                  return (
                    <div key={t.key} role="tab" aria-selected={t.key === activeKey} className={`doc-tab ${t.key === activeKey ? "active" : ""}`} onMouseDown={() => setActiveKey(t.key)} onAuxClick={(e) => e.button === 1 && closeTab(t.key)}>
                      <Icon size={14} />
                      <span>{obj?.name ?? "?"}</span>
                      <button className="icon-btn tab-close" aria-label={`Close ${obj?.name}`} onMouseDown={(e) => e.stopPropagation()} onClick={() => closeTab(t.key)}>
                        <CloseIcon size={9} />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
            <div className="doc-body">
              {tabs.map((t) => (
                <div key={t.key} className="doc-pane" hidden={t.key !== activeKey}>
                  {t.key === activeKey && <TabContent tab={t} refreshKey={refreshKey} />}
                </div>
              ))}
              {!tabs.length && <EmptyWorkspace onCreateTable={() => createTable(false)} onImport={() => setImporting("file")} />}
            </div>
          </section>
          {props.sidePanel && !fullScreen && props.sidePanel({ doc, saveState, save: () => void save() })}
        </div>

        {serverError && role === "owner" && !guest && (
          <div className="support-offer" role="alert">
            <span>
              {/^Something went wrong/.test(serverError.message) ? serverError.message.slice(0, 200) : `Something went wrong on the server: ${serverError.message.slice(0, 200)}`}
            </span>
            <button className="primary" onClick={() => void sendSupportCopy(serverError)}>
              Send a Copy for Support
            </button>
            <button className="link" onClick={() => setServerError(null)} aria-label="Dismiss">
              Dismiss
            </button>
          </div>
        )}
        <footer className={`status-bar ${status.kind === "error" ? "error" : ""}`}>
          <span className="status-msg" role="status">{status.message}</span>
          <span className={`save-state ${saveState}`}>{saveLabel}</span>
          {activeTab && (activeTab.kind === "form" || activeTab.kind === "report") && activeTab.view !== "design" && (
            <button className="status-full" onClick={() => setFullScreen(true)} title="Show this on its own, without the ribbon and panes (like an app)">
              ⤢ Full screen
            </button>
          )}
          {activeTab && (
            <span className="status-views">
              {viewsFor(activeTab.kind).map((v) => (
                <button key={v.view} className={v.view === activeTab.view ? "on" : ""} title={v.label} onClick={() => setTabView(activeTab.key, v.view)}>
                  {v.label.replace(" View", "")}
                </button>
              ))}
            </span>
          )}
        </footer>

        {backstage && (
          <Backstage
            name={name}
            doc={doc}
            user={props.user}
            onBack={() => setBackstage(false)}
            onRename={role === "owner" ? renameDatabase : undefined}
            onShare={role === "owner" ? () => { setBackstage(false); setSharing(true); } : undefined}
            onCopy={publicView ? undefined : saveCopy}
            guest={guest}
            roleText={
              role === "owner"
                ? "You own this database."
                : publicView
                  ? `${props.project.ownerName} published this database for anyone with the link to view. Exporting and copying are turned off.`
                  : `${props.project.ownerName} shared this database with you. You can ${role === "edit" ? "view and edit" : "view"} it.`
            }
            onExport={publicView ? undefined : exportAccess}
            onExportSchema={publicView || !doc.tables.length ? undefined : () => (setBackstage(false), setSchemaExport(true))}
            onClose={closeDatabase}
            onSignOut={signOut}
          />
        )}
        {importing && <ImportCsvDialog source={importing} onClose={() => setImporting(false)} />}
        {aiDialog === "query" && <AskQueryDialog onClose={() => setAiDialog(null)} />}
        {aiDialog === "tables" && (
          <DescribeDatabaseDialog
            mode="add"
            schema={schemaForAi(doc)}
            onClose={() => setAiDialog(null)}
            onCreate={async (design, opts) => {
              let made: BuildResult | undefined;
              update((d) => {
                made = buildDatabase(d, design, { sampleData: opts.sampleData, adding: true });
              });
              if (!made) return;
              if (made.forms[0]) openObject("form", made.forms[0].id);
              setStatus(`Added ${made.tables.length} table(s), ${made.forms.length} form(s), ${made.queries.length} query(ies) and ${made.reports.length} report(s). Ctrl+Z undoes it.`);
              if (made.notes.length) dialogs.alert("Describe Tables", <ul>{made.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>);
            }}
          />
        )}
        {pasting && <PasteDialog item={pasting} onClose={() => setPasting(null)} />}
        {mysqlDialog === "manage" && (
          <ConnectionsManager onClose={() => setMysqlDialog(null)} onOpenConsole={openConsole} onTables={(c, mode) => showRemoteTables(mode, c.id)} />
        )}
        {mysqlDialog === "new" && (
          <ConnectionDialog
            onClose={() => (setMysqlDialog(null), setAfterNewConn(null))}
            onSaved={async (c) => {
              await refreshConnections();
              setStatus(`Saved connection ${c.name}.`);
              // Started from Link Tables or Import Tables: carry on to the table list.
              if (afterNewConn) showRemoteTables(afterNewConn, c.id);
              else setMysqlDialog(null);
              setAfterNewConn(null);
            }}
          />
        )}
        {(mysqlDialog === "link" || mysqlDialog === "import") && (
          <RemoteTablesDialog
            mode={mysqlDialog}
            onClose={() => setMysqlDialog(null)}
            connectionId={mysqlConn}
            onNewConnection={() => (setAfterNewConn(mysqlDialog), setMysqlDialog("new"))}
            onDone={(c, tables) => (mysqlDialog === "link" ? linkTables(c, tables) : importTables(c, tables))}
          />
        )}
        {otherDb && (
          <OtherDatabaseDialog
            mode={otherDb}
            onClose={() => setOtherDb(null)}
            onDone={(message, notes) => {
              setOtherDb(null);
              setStatus(message);
              if (notes.length) showImportWarnings(dialogs, notes, "Done, with these notes:");
            }}
          />
        )}
        {scanning && <ScanStation onClose={() => setScanning(false)} />}
        {newLabels && (
          <NewLabelsDialog
            doc={doc}
            initial={labelsFrom ?? (selection && (selection.kind === "table" || selection.kind === "query") ? (selection as { kind: "table" | "query"; id: string }) : null)}
            onClose={() => (setNewLabels(false), setLabelsFrom(null))}
            onCreate={(s, p, q) => void createLabels(s, p, q)}
          />
        )}
        {schemaExport && (
          <ExportSchemaDialog
            doc={doc}
            databaseName={name}
            onClose={() => setSchemaExport(false)}
            onDone={(m) => {
              setSchemaExport(false);
              setStatus(m);
            }}
          />
        )}
        {sharing && <ShareDialog projectId={props.project.id} projectName={name} owner={props.user} onClose={() => setSharing(false)} />}
        <input
          ref={accessInput}
          type="file"
          accept=".accdb,.mdb,.accde,.mde"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) importAccessFile(f);
          }}
        />
        {sourcePicker && (
          <SourcePicker
            kind={sourcePicker}
            doc={doc}
            onClose={() => setSourcePicker(null)}
            onPick={(s) => {
              setSourcePicker(null);
              createFromSource(sourcePicker, s);
            }}
          />
        )}
      </div>
    </WorkspaceContext.Provider>
  );
}

/** Which commands exist and their displayed state; changes here redraw the ribbon. */
function signature(c: ViewCommands | undefined): string {
  if (!c) return "";
  const present = Object.entries(c).filter(([, v]) => typeof v === "function").map(([k]) => k).sort();
  const f = c.formDesign;
  const form = f ? [f.tool, f.selectionCount, f.theme, f.fieldList, f.propertySheet, f.report ?? false] : null;
  return JSON.stringify([present, c.queryType ?? null, c.totals ?? null, c.filterOn ?? null, form]);
}

function liveCommands(all: Map<string, ViewCommands>, key: string | null): ViewCommands {
  const current = (key && all.get(key)) || {};
  const live: Record<string, unknown> = { queryType: current.queryType, totals: current.totals, filterOn: current.filterOn };
  for (const [name, value] of Object.entries(current)) {
    if (typeof value === "function") {
      live[name] = (...args: unknown[]) => {
        const latest = key ? (all.get(key) as Record<string, unknown> | undefined)?.[name] : undefined;
        return typeof latest === "function" ? latest(...args) : undefined;
      };
    }
  }
  // Form Design: the state the ribbon shows, with handlers that call the view's latest ones.
  if (current.formDesign) {
    const fd: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(current.formDesign)) {
      fd[name] =
        typeof value === "function"
          ? (...args: unknown[]) => {
              const latest = key ? (all.get(key)?.formDesign as Record<string, unknown> | undefined)?.[name] : undefined;
              return typeof latest === "function" ? latest(...args) : undefined;
            }
          : value;
    }
    live.formDesign = fd;
  }
  return live as ViewCommands;
}

/** Runs the AutoExec macro once when the database opens, as Access does. */
function AutoExec({ then }: { then: () => void }) {
  const ws = useWorkspaceDoc();
  const run = useMacroRunner();
  useEffect(() => {
    resetRuntime();
    // Load SQLite now: DLookup, DCount… over queries need it to be ready.
    void preloadSql();
    const m = ws.doc.macros?.find((x) => x.name.toLowerCase() === "autoexec");
    if (m?.steps.length) void run(m.steps).finally(then);
    else then();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

function TabContent({ tab, refreshKey }: { tab: Tab; refreshKey: number }) {
  const ws = useWorkspaceDoc();
  if (tab.kind === "relationships") return <RelationshipsView tabKey={tab.key} />;
  if (tab.kind === "console") return <SqlConsoleView connectionId={tab.id} tabKey={tab.key} />;
  const obj = findObject(ws.doc, tab.kind, tab.id);
  if (!obj) return null;
  const key = `${tab.view}:${refreshKey}`;
  switch (tab.kind) {
    case "linked":
      return <LinkedTableView key={key} link={ws.doc.linkedTables!.find((x) => x.id === tab.id)!} tabKey={tab.key} />;
    case "table": {
      const t = ws.doc.tables.find((x) => x.id === tab.id)!;
      return tab.view === "design" ? <TableDesign key={key} table={t} tabKey={tab.key} /> : <TableDatasheet key={key} table={t} tabKey={tab.key} goto={tab.goto} />;
    }
    case "query": {
      const q = ws.doc.queries.find((x) => x.id === tab.id)!;
      if (tab.view === "design") return <QueryDesignView key={key} query={q} tabKey={tab.key} />;
      if (tab.view === "sql") return <QuerySqlView key={key} query={q} tabKey={tab.key} />;
      return <QueryDatasheet key={key} query={q} tabKey={tab.key} />;
    }
    case "form": {
      const f = ws.doc.forms.find((x) => x.id === tab.id)!;
      return tab.view === "design" ? <FormDesigner key={key} form={f} tabKey={tab.key} /> : <FormRunView key={key} form={f} tabKey={tab.key} goto={tab.goto} open={tab.open} />;
    }
    case "macro":
      return <MacroDesignView key={key} macro={ws.doc.macros!.find((x) => x.id === tab.id)!} tabKey={tab.key} />;
    case "report": {
      const r = ws.doc.reports.find((x) => x.id === tab.id)!;
      if (r.labels) return tab.view === "design" ? <LabelSetup key={key} report={r} /> : <LabelsView key={key} report={r} tabKey={tab.key} />;
      return tab.view === "design" ? <ReportDesigner key={key} report={r} tabKey={tab.key} /> : <ReportView key={key} report={r} tabKey={tab.key} open={tab.open} />;
    }
  }
}

function EmptyWorkspace({ onCreateTable, onImport }: { onCreateTable: () => void; onImport: () => void }) {
  return (
    <div className="empty-workspace">
      <p>Open an object from the Navigation Pane, or get started:</p>
      <div className="button-row">
        <button onClick={onCreateTable}>Create a table</button>
        <button onClick={onImport}>Import a CSV file</button>
      </div>
    </div>
  );
}

function SourcePicker(props: {
  kind: "form" | "report";
  doc: ProjectDoc;
  onClose: () => void;
  onPick: (s: { kind: "table" | "query"; id: string }) => void;
}) {
  const options = [
    ...props.doc.tables.map((t) => ({ kind: "table" as const, id: t.id, name: t.name })),
    ...props.doc.queries.map((q) => ({ kind: "query" as const, id: q.id, name: q.name })),
  ];
  const [picked, setPicked] = useState(options[0]);
  return (
    <Modal
      title={`New ${KIND_LABEL[props.kind]}`}
      onClose={props.onClose}
      width={360}
      footer={
        <>
          <button className="primary" disabled={!picked} onClick={() => picked && props.onPick(picked)}>OK</button>
          <button onClick={props.onClose}>Cancel</button>
        </>
      }
    >
      <p>Choose the table or query where the object's data comes from:</p>
      <div className="list-box">
        {options.map((o) => {
          const Icon = OBJECT_ICONS[o.kind as ObjectKind];
          return (
            <div
              key={o.id}
              className={`list-item ${picked?.id === o.id ? "selected" : ""}`}
              onClick={() => setPicked(o)}
              onDoubleClick={() => props.onPick(o)}
            >
              <Icon /> {o.name}
            </div>
          );
        })}
      </div>
    </Modal>
  );
}

function Backstage(props: {
  name: string;
  doc: ProjectDoc;
  user: UserInfo;
  onBack: () => void;
  onRename?: () => void;
  onShare?: () => void;
  onCopy?: () => void;
  roleText: string;
  onExport?: () => void;
  onExportSchema?: () => void;
  guest?: boolean;
  onClose: () => void;
  onSignOut: () => void;
}) {
  const records = props.doc.tables.reduce((n, t) => n + t.rows.length, 0);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && props.onBack();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [props]);
  return (
    <div className="backstage">
      <nav className="backstage-nav">
        <button className="backstage-back" onClick={props.onBack} aria-label="Back">
          <BackIcon size={28} />
        </button>
        <button className="active">Info</button>
        {props.onShare && <button onClick={props.onShare}>Share</button>}
        {props.onCopy && <button onClick={props.onCopy}>Save a copy</button>}
        {props.onExport && <button onClick={props.onExport}>Export to Access</button>}
        {props.onExportSchema && <button onClick={props.onExportSchema}>Export Schema</button>}
        {!props.guest && <button onClick={props.onClose}>Close</button>}
        <div className="spacer" />
        <LayoutPicker className="backstage-layout" />
        <button onClick={props.onSignOut}>{props.guest ? "Sign in" : "Sign out"}</button>
      </nav>
      <main className="backstage-main">
        <h1>Info</h1>
        <h2>{props.name}</h2>
        <div className="info-cards">
          <div className="info-card">
            <h3>Database</h3>
            <p>
              {props.doc.tables.length} table(s), {props.doc.queries.length} queries, {props.doc.forms.length} form(s),{" "}
              {props.doc.reports.length} report(s), {records.toLocaleString()} record(s).
            </p>
            <p>{props.roleText}</p>
            <p className="small muted">
              Access Web version: <VersionStamp />
            </p>
            <div className="button-row">
              {props.onRename && <button onClick={props.onRename}>Rename database…</button>}
              {props.onShare && <button onClick={props.onShare}>Share…</button>}
              {props.onCopy && <button onClick={props.onCopy}>Save a copy…</button>}
            </div>
          </div>
          {props.onExport && (
          <div className="info-card">
            <h3>Export to Microsoft Access</h3>
            <p>
              Download a <strong>.accdb</strong> file that opens in Access 2007 and later. Tables, data, primary keys, indexes and
              relationships are included. Saved queries are listed with their SQL in a table called <code>_SavedQueries</code>; forms
              and reports stay here because the Access file format for them isn't publicly writable.
            </p>
            <button className="primary" onClick={props.onExport}>Export .accdb</button>
          </div>
          )}
          {props.onExportSchema && (
            <div className="info-card">
              <h3>Export Schema</h3>
              <p>
                Download the design of the tables you choose, without their data: as SQL for MySQL, SQLite or Access, as a readable
                document, or as JSON. Fields, data types, keys, indexes, defaults and relationships are included.
              </p>
              <button onClick={props.onExportSchema}>Export Schema…</button>
            </div>
          )}
          <div className="info-card">
            <h3>Account</h3>
            {props.guest ? (
              <p>You aren't signed in. Sign in or create an account to make and share your own databases.</p>
            ) : (
              <p>
                Signed in as <strong>{props.user.name}</strong> ({props.user.email}). Your databases save automatically to your account.
              </p>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}

/** The foreign keys of one remote table, as stored on its link. */
function foreignKeysOf(all: RemoteForeignKey[], table: string): NonNullable<LinkedTable["foreignKeys"]> {
  return all
    .filter((fk) => fk.table.toLowerCase() === table.toLowerCase())
    .slice(0, 64)
    .map((fk) => ({ name: fk.name.slice(0, 64), refTable: fk.refTable, columns: fk.columns.slice(0, 16) }));
}
