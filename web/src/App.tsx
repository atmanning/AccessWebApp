import { useEffect, useRef, useState } from "react";
import { useLayoutAttributes } from "./ui/layout";
import { LayoutPicker } from "./ui/LayoutPicker";
import { VersionStamp } from "./ui/VersionStamp";
import type { ProjectRecord, ProjectSummary, UserInfo } from "../../shared/model";
import { TEMPLATES, type TemplateId } from "../../shared/templates";
import { api } from "./api";
import { DialogProvider, showImportWarnings, useDialogs } from "./ui/dialogs";
import { AccessIcon, DescribeTablesIcon, TableIcon } from "./ui/icons";
import { DescribeDatabaseDialog } from "./ai/DescribeDatabaseDialog";
import { buildDatabase } from "./ai/buildDatabase";
import type { AiDatabaseSpec } from "../../shared/ai";
import { Workspace } from "./workspace/Workspace";
import { PublicReportPage, publicReportToken } from "./reports/PublicReportPage";
import { AdminPage } from "./admin/AdminPage";
import { PolicyAgreeScreen, PolicyPage } from "./policy/Policy";
import { POLICY_TITLE } from "../../shared/policy";
import { PlanDialog, type PlanReason } from "./plans/PlanDialog";
import type { BillingStatus } from "../../shared/plans";
import type { DeepLink } from "./workspace/context";
import { validateObjectName } from "./workspace/docOps";
import { emptyProject } from "../../shared/model";
import { LearnApp, readLearnRoute } from "./learn/LearnApp";
import { CoachPanel } from "./learn/CoachPanel";

/** `?learn=classId:lessonId` beside `?db=…`: the database is a Learn lesson's, opened with its Coach. */
function readLessonParam(): { classId: string; lessonId: string } | null {
  const m = /^([\w-]{8,64}):([\w-]{1,40})$/.exec(new URLSearchParams(location.search).get("learn") ?? "");
  return m ? { classId: m[1], lessonId: m[2] } : null;
}

export default function App() {
  // A public report link (/r/…) shows just that report: no sign-in, no database.
  const reportToken = publicReportToken();
  if (reportToken) return <PublicReportPage token={reportToken} />;
  // The Usage Policy, readable by anyone.
  if (location.pathname.replace(/\/$/, "") === "/policy") return <PolicyPage />;
  return (
    <DialogProvider>
      <Root />
    </DialogProvider>
  );
}

function Root() {
  useLayoutAttributes();
  const [user, setUser] = useState<UserInfo | null | undefined>(undefined);
  const [project, setProject] = useState<ProjectRecord | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);
  // Not signed in: a database published for public viewing, opened from its link (undefined = still checking).
  const [guestProject, setGuestProject] = useState<ProjectRecord | null | undefined>(undefined);
  const [wantsSignIn, setWantsSignIn] = useState(false);
  // The site admin page (/admin), for admins only.
  const [adminView, setAdminView] = useState(() => location.pathname.replace(/\/$/, "") === "/admin");
  // A record's link (from a label's QR code), read before opening the database tidies the URL.
  const [deepLink] = useState(() => readDeepLink());
  const linkFor = (projectId: string) => (deepLink && deepLink.db === projectId ? deepLink.link : null);
  // Learn: its pages (/learn…), the lesson whose database is open (with the Coach), and where closing a database goes back to.
  const [learnView, setLearnView] = useState(() => !!readLearnRoute());
  const [lesson, setLesson] = useState(readLessonParam);
  const lessonRef = useRef(lesson);
  lessonRef.current = lesson;
  const [returnTo, setReturnTo] = useState<string | null>(() => (readLessonParam() ? `/learn/class/${readLessonParam()!.classId}` : null));

  useEffect(() => {
    api.me().then((r) => setUser(r.user), () => setUser(null));
  }, []);

  // Signed in from a tag's public page ("Staff: sign in"): go back to it.
  useEffect(() => {
    if (!user) return;
    const next = new URLSearchParams(location.search).get("next");
    if (next && /^\/r\/[A-Za-z0-9_-]{16,64}(\?[^#]*)?$/.test(next)) location.replace(next);
  }, [user]);

  const linkedId = () => new URLSearchParams(location.search).get("db");

  // Signed out with a database link: it opens without an account if its owner published it.
  useEffect(() => {
    if (user !== null) return;
    const id = linkedId();
    if (!id) return setGuestProject(null);
    api.getPublicProject(id).then(
      (r) => {
        setGuestProject(r.project);
        document.title = `${r.project.name} - Access Web`;
      },
      () => setGuestProject(null),
    );
  }, [user]);

  // Keep the open database in the URL so a refresh reopens it.
  useEffect(() => {
    if (!user) return;
    const id = linkedId();
    if (id && !project) {
      api.getProject(id).then(
        (r) => open(r.project),
        async (e) => {
          // Not shared with this account, but maybe published for anyone to view.
          if (e.status === 404) {
            const pub = await api.getPublicProject(id).catch(() => null);
            if (pub) return open(pub.project);
          }
          history.replaceState(null, "", "/");
          setLinkError(
            e.status === 404
              ? "That database doesn't exist or hasn't been shared with you. Ask its owner to share it with the email you signed in with."
              : e.message,
          );
        },
      );
    }
  }, [user]); // eslint-disable-line react-hooks/exhaustive-deps

  const open = (p: ProjectRecord | null) => {
    setProject(p);
    const l = lessonRef.current;
    history.replaceState(null, "", p ? `/?db=${p.id}${l ? `&learn=${l.classId}:${l.lessonId}` : ""}` : "/");
    document.title = p ? `${p.name} - Access Web` : "Access Web";
  };

  // Back/forward between Home and Learn.
  useEffect(() => {
    const pop = () => {
      if (!new URLSearchParams(location.search).get("db")) setLearnView(!!readLearnRoute());
    };
    window.addEventListener("popstate", pop);
    return () => window.removeEventListener("popstate", pop);
  }, []);

  const goLearn = (path = "/learn") => {
    history.pushState(null, "", path);
    setLearnView(true);
  };
  /** Closing a database opened from Learn goes back to the Learn page it came from. */
  const closeProject = () => {
    const back = returnTo;
    lessonRef.current = null;
    setLesson(null);
    setReturnTo(null);
    open(null);
    if (back) goLearn(back);
  };
  const openFromLearn = async (projectId: string, l: { classId: string; lessonId: string } | null) => {
    const r = await api.getProject(projectId);
    lessonRef.current = l;
    setLesson(l);
    setReturnTo(location.pathname);
    setLearnView(false);
    open(r.project);
  };

  const signOut = async () => {
    await api.logout().catch(() => {});
    open(null);
    setAdminView(false);
    setLearnView(false);
    setLesson(null);
    setUser(null);
  };

  // "Your plan": from Home, when the server refuses an advanced feature, or back from Stripe.
  const [plan, setPlan] = useState<{ reason?: PlanReason; initial?: BillingStatus } | null>(null);
  useEffect(() => {
    const ask = (e: Event) => {
      const d = (e as CustomEvent<{ error?: string; feature?: PlanReason["feature"]; yours?: boolean }>).detail ?? {};
      setPlan({ reason: { message: d.error, feature: d.feature, notYours: d.yours === false } });
    };
    window.addEventListener("accessweb:upgrade", ask);
    return () => window.removeEventListener("accessweb:upgrade", ask);
  }, []);
  useEffect(() => {
    if (!user || user.needsPolicy) return;
    const q = new URLSearchParams(location.search);
    const back = q.get("billing");
    if (!back) return;
    const session = q.get("session_id");
    q.delete("billing");
    q.delete("session_id");
    history.replaceState(null, "", location.pathname + (q.size ? `?${q}` : ""));
    if (back === "done" && session) {
      api.confirmCheckout(session).then(
        (initial) => setPlan({ reason: { returned: "done" }, initial }),
        (e) => setPlan({ reason: { message: (e as Error).message } }),
      );
    } else if (back === "cancelled") setPlan({ reason: { returned: "cancelled" } });
    else setPlan({});
  }, [user]);
  const planDialog = plan && <PlanDialog reason={plan.reason} initial={plan.initial} onClose={() => setPlan(null)} />;

  // The policy changed while the app was open: ask now, over whatever is open (nothing is lost).
  useEffect(() => {
    const ask = () => setUser((u) => (u ? { ...u, needsPolicy: true } : u));
    window.addEventListener("accessweb:policy", ask);
    return () => window.removeEventListener("accessweb:policy", ask);
  }, []);

  // /admin for someone who isn't an admin: just their own Home page.
  useEffect(() => {
    if (user && !user.admin && adminView) showAdmin(false);
  }, [user]); // eslint-disable-line react-hooks/exhaustive-deps

  const showAdmin = (on: boolean) => {
    setAdminView(on);
    if (!on) {
      history.replaceState(null, "", "/");
      document.title = "Access Web";
    }
  };

  if (user === undefined || (user === null && guestProject === undefined)) return <div className="splash"><AccessIcon size={48} /></div>;
  if (!user && guestProject && !wantsSignIn) {
    return (
      <Workspace
        key={guestProject.id}
        project={guestProject}
        user={GUEST}
        deepLink={linkFor(guestProject.id)}
        onClose={() => setWantsSignIn(true)}
        onSignOut={() => setWantsSignIn(true)}
        onOpenProject={() => setWantsSignIn(true)}
      />
    );
  }
  if (!user) return <AuthScreen onSignedIn={setUser} onBack={guestProject ? () => setWantsSignIn(false) : undefined} />;
  const policyScreen = user.needsPolicy && <PolicyAgreeScreen user={user} onAgreed={setUser} onSignOut={signOut} />;
  // Not agreed yet, nothing open: only the policy (Home would just be refused).
  if (policyScreen && !project) return policyScreen;
  if (adminView && !project && user.admin) return <AdminPage user={user} onExit={() => showAdmin(false)} />;
  if (learnView && !project)
    return (
      <LearnApp
        user={user}
        onExit={() => {
          setLearnView(false);
          history.pushState(null, "", "/");
          document.title = "Access Web";
        }}
        onOpenLesson={(classId, lessonId, projectId) => void openFromLearn(projectId, { classId, lessonId }).catch((e) => setLinkError((e as Error).message))}
        onOpenDatabase={(id) => void openFromLearn(id, null).catch((e) => setLinkError((e as Error).message))}
      />
    );
  if (project)
    return (
      <>
        <Workspace
          key={project.id}
          project={project}
          user={user}
          deepLink={linkFor(project.id)}
          onClose={closeProject}
          onSignOut={signOut}
          onOpenProject={(p) => {
            lessonRef.current = null;
            setLesson(null);
            open(p);
          }}
          sidePanel={lesson && project.role === "owner" ? (ctx) => <CoachPanel classId={lesson.classId} lessonId={lesson.lessonId} ctx={ctx} onExit={closeProject} /> : undefined}
        />
        {policyScreen}
        {planDialog}
      </>
    );
  return (
    <>
      <Home
        user={user}
        onOpen={open}
        onSignOut={signOut}
        onAdmin={user.admin ? () => showAdmin(true) : undefined}
        onPlan={() => setPlan({})}
        onLearn={() => goLearn()}
        notice={linkError}
        onDismissNotice={() => setLinkError(null)}
      />
      {planDialog}
    </>
  );
}

/** `?db=…&open=form:…&key=ID&rec=42` → open that form or table at that record; `&full=1` full screen. */
function readDeepLink(): { db: string; link: DeepLink } | null {
  const q = new URLSearchParams(location.search);
  const db = q.get("db");
  const m = /^(form|table|report):(.+)$/.exec(q.get("open") ?? "");
  const field = q.get("key");
  const value = q.get("rec");
  if (!db || !m) return null;
  const full = q.get("full") === "1";
  // A report opens by itself (a report's page QR code); forms and tables open at a record;
  // a form also opens on its own (a link to it full screen, for phones).
  if (m[1] === "report") return { db, link: { kind: "report", id: m[2], full } };
  if (m[1] === "form" && (!field || value === null)) return { db, link: { kind: "form", id: m[2], full } };
  if (!field || value === null) return null;
  return { db, link: { kind: m[1] as "form" | "table", id: m[2], field, value, full } };
}

/** Shown as the "user" of a public database opened without signing in. */
const GUEST: UserInfo = { id: "", email: "", name: "Guest" };

function AuthScreen({ onSignedIn, onBack }: { onSignedIn: (u: UserInfo) => void; onBack?: () => void }) {
  const [mode, setMode] = useState<"signin" | "register">("signin");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [agreed, setAgreed] = useState(false);
  // Back from Google with a problem (?signin_error=…): show it once, and tidy the address.
  const [error, setError] = useState<string | null>(() => {
    const e = new URLSearchParams(window.location.search).get("signin_error");
    if (e) window.history.replaceState(null, "", window.location.pathname);
    return e ? e.slice(0, 300) : null;
  });
  const [busy, setBusy] = useState(false);
  const [google, setGoogle] = useState(false);
  useEffect(() => {
    api.policyInfo().then((p) => setGoogle(!!p.google), () => undefined);
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (mode === "register" && !agreed) {
        setError(`Please read the ${POLICY_TITLE} and tick the box to agree to it.`);
        return;
      }
      const r = mode === "signin" ? await api.login(email, password) : await api.register(name, email, password, agreed);
      onSignedIn(r.user);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-screen">
      <form className="auth-card" onSubmit={submit}>
        <div className="auth-brand">
          <AccessIcon size={40} />
          <div>
            <div className="auth-product">Access Web</div>
            <div className="muted small">Desktop-style databases in your browser</div>
          </div>
        </div>
        <h1>{mode === "signin" ? "Sign in" : "Create account"}</h1>
        {google && (
          <>
            <a className="google-button wide" href="/api/auth/google">
              Continue with Google
            </a>
            {mode === "register" && (
              <div className="small muted auth-google-note">
                With Google there's no password to remember. You'll be asked to agree to the{" "}
                <a href="/policy" target="_blank" rel="noopener">
                  {POLICY_TITLE}
                </a>{" "}
                as your account opens.
              </div>
            )}
            <div className="auth-or">
              <span>or {mode === "signin" ? "sign in" : "sign up"} with email</span>
            </div>
          </>
        )}
        {mode === "register" && (
          <label>
            Name
            <input className="text-input wide" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" required />
          </label>
        )}
        <label>
          Email
          <input className="text-input wide" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" required />
        </label>
        <label>
          Password
          <input
            className="text-input wide"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete={mode === "signin" ? "current-password" : "new-password"}
            minLength={mode === "register" ? 8 : undefined}
            required
          />
        </label>
        {mode === "register" && <div className="small muted">At least 8 characters.</div>}
        {mode === "register" && (
          <label className="auth-agree">
            <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
            <span>
              I have read and agree to the{" "}
              <a href="/policy" target="_blank" rel="noopener">
                {POLICY_TITLE}
              </a>
              . In short: your data is yours and is never sold; misuse gets an account banned.
            </span>
          </label>
        )}
        {error && <div className="field-error" role="alert">{error}</div>}
        <button className="primary wide" disabled={busy}>{busy ? "Please wait…" : mode === "signin" ? "Sign in" : "Create account"}</button>
        <div className="auth-switch">
          {mode === "signin" ? "No account? " : "Already have an account? "}
          <button type="button" className="link" onClick={() => { setMode(mode === "signin" ? "register" : "signin"); setError(null); }}>
            {mode === "signin" ? "Create one" : "Sign in"}
          </button>
        </div>
        <div className="auth-switch small">
          <a href="/policy" target="_blank" rel="noopener">
            {POLICY_TITLE}
          </a>{" "}
          · <VersionStamp />
        </div>
        {onBack && (
          <div className="auth-switch">
            <button type="button" className="link" onClick={onBack}>Back to the database</button>
          </div>
        )}
      </form>
    </div>
  );
}

function Home({
  user,
  onOpen,
  onSignOut,
  onAdmin,
  onPlan,
  onLearn,
  notice,
  onDismissNotice,
}: {
  user: UserInfo;
  onOpen: (p: ProjectRecord) => void;
  onSignOut: () => void;
  /** Admins: open the site admin page. */
  onAdmin?: () => void;
  onPlan: () => void;
  /** Learn Access: lessons, classes and the teacher dashboard. */
  onLearn: () => void;
  notice?: string | null;
  onDismissNotice?: () => void;
}) {
  const dialogs = useDialogs();
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [shared, setShared] = useState<ProjectSummary[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = () =>
    api.listProjects().then(
      (r) => {
        setProjects(r.projects);
        setShared(r.shared);
      },
      (e) => setError(e.message),
    );
  useEffect(() => {
    load();
  }, []);

  const fileInput = useRef<HTMLInputElement>(null);
  const [importing, setImporting] = useState(false);
  const [describing, setDescribing] = useState(false);
  const [aiConfigured, setAiConfigured] = useState(false);
  useEffect(() => {
    api.aiStatus().then((s) => setAiConfigured(s.configured), () => undefined);
  }, []);

  /** Describe a Database: a new database built from the AI assistant's design. */
  const createDescribed = async (design: AiDatabaseSpec, opts: { sampleData: boolean; name: string }) => {
    let name = opts.name.trim().slice(0, 64) || "Database";
    if (validateObjectName(emptyProject(), "table", name)) name = "Database";
    const base = name;
    for (let n = 2; projects?.some((p) => p.name.toLowerCase() === name.toLowerCase()); n++) name = `${base} ${n}`;
    const r = await api.createProject(name, "blank");
    const doc = structuredClone(r.project.doc);
    // The blank database's empty Table1 isn't wanted next to the designed tables.
    doc.tables = doc.tables.filter((t) => t.rows.length || t.fields.length > 1);
    const made = buildDatabase(doc, design, { sampleData: opts.sampleData });
    await api.saveProject(r.project.id, r.project.revision, { doc });
    const opened = (await api.getProject(r.project.id)).project;
    onOpen(opened);
    if (made.notes.length) showImportWarnings(dialogs, made.notes, "Your database is ready, with these notes:");
  };

  const importFile = async (file: File) => {
    let base = file.name.replace(/\.[^.]+$/, "").replace(/[.!`[\]]/g, "_").trim().slice(0, 60) || "Imported";
    for (let n = 2; projects?.some((p) => p.name.toLowerCase() === base.toLowerCase()); n++) base = `${base.replace(/ \(\d+\)$/, "")} (${n})`;
    const name = await dialogs.prompt("Open Access database", `Import "${file.name}" as a new database named:`, base, (v) =>
      validateObjectName(emptyProject(), "table", v),
    );
    if (!name) return;
    setImporting(true);
    try {
      const r = await api.importAccessProject(file, name);
      onOpen(r.project);
      if (r.warnings.length) showImportWarnings(dialogs, r.warnings);
    } catch (e) {
      dialogs.alert("Open Access database", (e as Error).message);
    } finally {
      setImporting(false);
    }
  };

  const create = async (template: TemplateId) => {
    const base = template === "blank" ? "Database" : "Contacts";
    let n = 1;
    while (projects?.some((p) => p.name.toLowerCase() === `${base}${n}`.toLowerCase())) n++;
    const name = await dialogs.prompt(TEMPLATES[template].label, "File Name:", `${base}${n}`, (v) =>
      validateObjectName(emptyProject(), "table", v),
    );
    if (!name) return;
    try {
      const r = await api.createProject(name, template);
      onOpen(r.project);
    } catch (e) {
      dialogs.alert("Access Web", (e as Error).message);
    }
  };

  const open = async (id: string) => {
    try {
      onOpen((await api.getProject(id)).project);
    } catch (e) {
      dialogs.alert("Access Web", (e as Error).message);
    }
  };

  const remove = async (p: ProjectSummary) => {
    const ok =
      p.role === "owner"
        ? await dialogs.confirm("Delete database", `Permanently delete '${p.name}' and all its data? This can't be undone.`, { okLabel: "Delete", danger: true })
        : await dialogs.confirm("Remove from list", `Remove '${p.name}' from Shared with me? ${p.ownerName} can share it with you again.`, { okLabel: "Remove" });
    if (!ok) return;
    await api.deleteProject(p.id).catch((e) => dialogs.alert("Access Web", e.message));
    load();
  };

  const rename = async (p: ProjectSummary) => {
    const name = await dialogs.prompt("Rename", "Database name:", p.name, (v) => validateObjectName(emptyProject(), "table", v));
    if (!name || name === p.name) return;
    await api.saveProject(p.id, p.revision, { name }).catch((e) => dialogs.alert("Access Web", e.message));
    load();
  };

  return (
    <div className="home">
      <nav className="home-nav">
        <div className="home-brand">
          <AccessIcon size={28} /> <span>Access</span>
        </div>
        <button className="active">Home</button>
        <button onClick={() => create("blank")}>New</button>
        <button onClick={onLearn}>🎓 Learn Access</button>
        <button onClick={onPlan}>Your plan</button>
        {onAdmin && <button onClick={onAdmin}>Site admin</button>}
        <div className="spacer" />
        <div className="home-user">
          <div>{user.name}</div>
          <div className="small">{user.email}</div>
        </div>
        <VersionStamp className="home-version" />
        <LayoutPicker className="home-layout" />
        <button onClick={onSignOut}>Sign out</button>
      </nav>
      <main className="home-main">
        <h1>Good {greeting()}, {user.name.split(" ")[0]}</h1>
        {notice && (
          <div className="message-bar home-notice" role="alert">
            {notice}
            <button onClick={onDismissNotice}>OK</button>
          </div>
        )}
        <div className="template-row">
          <button className="template-tile" onClick={() => fileInput.current?.click()} disabled={importing}>
            <div className="template-art access-file">
              <AccessIcon size={56} />
            </div>
            <div className="template-name">{importing ? "Importing…" : "Open Access database"}</div>
            <div className="small muted">Import an .accdb or .mdb file: tables, data, keys, relationships and queries.</div>
          </button>
          <input
            ref={fileInput}
            type="file"
            accept=".accdb,.mdb,.accde,.mde"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) importFile(f);
            }}
          />
          {aiConfigured && (
            <button className="template-tile" onClick={() => setDescribing(true)}>
              <div className="template-art describe">
                <DescribeTablesIcon size={56} />
              </div>
              <div className="template-name">Describe a database</div>
              <div className="small muted">Say what you want to keep track of; the AI assistant designs the tables, forms, queries and reports.</div>
            </button>
          )}
          {describing && <DescribeDatabaseDialog mode="new" onClose={() => setDescribing(false)} onCreate={createDescribed} />}
          {(Object.keys(TEMPLATES) as TemplateId[]).map((t) => (
            <button key={t} className="template-tile" onClick={() => create(t)}>
              <div className={`template-art ${t}`}>
                {t === "blank" ? <span className="plus">＋</span> : <TableIcon size={56} />}
              </div>
              <div className="template-name">{TEMPLATES[t].label}</div>
              <div className="small muted">{TEMPLATES[t].description}</div>
            </button>
          ))}
        </div>
        <h2>My databases</h2>
        {error && <div className="field-error">{error}</div>}
        {projects && !projects.length && <p className="muted">You don't have any databases yet. Create one above.</p>}
        {projects && projects.length > 0 && <ProjectTable projects={projects} onOpen={open} onRename={rename} onRemove={remove} />}
        {shared.length > 0 && (
          <>
            <h2>Shared with me</h2>
            <ProjectTable projects={shared} onOpen={open} onRemove={remove} shared />
          </>
        )}
      </main>
    </div>
  );
}

const ROLE_LABEL = { owner: "Owner", edit: "Can edit", view: "Can view" } as const;

function ProjectTable(props: {
  projects: ProjectSummary[];
  shared?: boolean;
  onOpen: (id: string) => void;
  onRename?: (p: ProjectSummary) => void;
  onRemove: (p: ProjectSummary) => void;
}) {
  return (
    <table className="recent-table">
      <thead>
        <tr>
          <th>Name</th>
          {props.shared && <th className="col-minor">Owner</th>}
          {props.shared && <th>Access</th>}
          <th className="col-minor">Tables</th>
          <th className="col-minor">Date modified</th>
          <th />
        </tr>
      </thead>
      <tbody>
        {props.projects.map((p) => (
          <tr key={p.id} onDoubleClick={() => props.onOpen(p.id)}>
            <td>
              <button className="link recent-name" onClick={() => props.onOpen(p.id)}>
                <AccessIcon size={18} /> {p.name}
              </button>
            </td>
            {props.shared && <td className="col-minor">{p.ownerName}</td>}
            {props.shared && <td><span className={`role-badge ${p.role}`}>{ROLE_LABEL[p.role]}</span></td>}
            <td className="col-minor">{p.tableCount}</td>
            <td className="col-minor">
              {new Date(p.updatedAt).toLocaleString()}
              {p.updatedByName && <span className="muted small"> by {p.updatedByName}</span>}
            </td>
            <td className="recent-actions">
              {props.onRename && <button onClick={() => props.onRename!(p)}>Rename</button>}
              <button onClick={() => props.onRemove(p)}>{p.role === "owner" ? "Delete" : "Remove"}</button>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? "morning" : h < 18 ? "afternoon" : "evening";
}
