import { useEffect, useState } from "react";
import "./learn.css";
import type { UserInfo } from "../../../shared/model";
import type { LearnHome, StudentView } from "../../../shared/learn/api";
import { LESSON_BY_ID, UNITS } from "../../../shared/learn/curriculum";
import { DIFFICULTY_SHORT } from "../../../shared/learn/types";
import { learnApi } from "./learnApi";
import { QuizRunner, Reflection } from "./Quiz";
import { BadgeShelf, Ring, useRewards, XpBar } from "./ui";
import { TeacherDashboard } from "./TeacherDashboard";

type Route = { page: "home" } | { page: "class"; id: string } | { page: "teach"; id: string };

export function readLearnRoute(path = location.pathname): Route | null {
  const p = path.replace(/\/$/, "");
  if (p === "/learn") return { page: "home" };
  let m = /^\/learn\/class\/([\w-]{8,64})$/.exec(p);
  if (m) return { page: "class", id: m[1] };
  m = /^\/learn\/teach\/([\w-]{8,64})$/.exec(p);
  if (m) return { page: "teach", id: m[1] };
  return null;
}

const routePath = (r: Route) => (r.page === "home" ? "/learn" : r.page === "class" ? `/learn/class/${r.id}` : `/learn/teach/${r.id}`);

/** Learn: the home page (classes), a class's lesson map for students, and the teacher's dashboard. */
export function LearnApp(props: { user: UserInfo; onExit: () => void; onOpenLesson: (classId: string, lessonId: string, projectId: string) => void; onOpenDatabase: (id: string) => void }) {
  const [route, setRoute] = useState<Route>(() => readLearnRoute() ?? { page: "home" });
  useEffect(() => {
    const pop = () => {
      const r = readLearnRoute();
      if (r) setRoute(r);
      else props.onExit();
    };
    window.addEventListener("popstate", pop);
    return () => window.removeEventListener("popstate", pop);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const go = (r: Route) => {
    history.pushState(null, "", routePath(r));
    setRoute(r);
  };
  useEffect(() => {
    document.title = "Learn Access - Access Web";
  }, []);

  return (
    <div className="lx-app">
      <nav className="lx-topbar">
        <button className="lx-brand" onClick={() => go({ page: "home" })}>
          <span aria-hidden="true">🎓</span> Learn Access
        </button>
        <span className="spacer" />
        <span className="lx-user">{props.user.name}</span>
        <button className="lx-link light" onClick={props.onExit}>
          My databases
        </button>
      </nav>
      <div className="lx-scroll">
        {route.page === "home" && <Home user={props.user} go={go} />}
        {route.page === "class" && <StudentClass id={route.id} go={go} onOpenLesson={props.onOpenLesson} />}
        {route.page === "teach" && <TeacherDashboard id={route.id} user={props.user} onBack={() => go({ page: "home" })} onOpenDatabase={props.onOpenDatabase} />}
      </div>
    </div>
  );
}

function Home({ user, go }: { user: UserInfo; go: (r: Route) => void }) {
  const [home, setHome] = useState<LearnHome | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [className, setClassName] = useState("");
  const [busy, setBusy] = useState(false);
  const [showArchived, setShowArchived] = useState(false);

  const load = () => learnApi.home().then(setHome, (e) => setError((e as Error).message));
  useEffect(() => {
    void load();
  }, []);

  // One class and nothing to teach: go straight to it.
  useEffect(() => {
    if (home && !home.teacher && home.enrolled.length === 1 && !sessionStorage.getItem("learn-home-seen")) {
      sessionStorage.setItem("learn-home-seen", "1");
      go({ page: "class", id: home.enrolled[0].id });
    }
  }, [home]); // eslint-disable-line react-hooks/exhaustive-deps

  const join = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await learnApi.join(code);
      go({ page: "class", id: r.classId });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await learnApi.createClass(className);
      go({ page: "teach", id: r.id });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!home) return <div className="lx-page">{error ? <p className="error-text">{error}</p> : <p className="muted">Loading…</p>}</div>;
  const open = home.teaching.filter((c) => !c.archived);
  const archived = home.teaching.filter((c) => c.archived);
  return (
    <div className="lx-page">
      <section className="lx-hero">
        <div>
          <h1>Hi {user.name.split(/\s+/)[0]}! 👋</h1>
          <p>
            Learn Microsoft Access by doing: help the <strong>Paws &amp; Claws Pet Rescue</strong> build its database, one project at a time. Earn XP, collect badges, and level
            up from Data Rookie to Access Ace.
          </p>
        </div>
        <div className="lx-hero-art" aria-hidden="true">
          🐶🐱🐰
        </div>
      </section>
      {error && <p className="lx-alert">{error}</p>}

      <h2>My classes</h2>
      <div className="lx-cards">
        {home.enrolled.map((c) => (
          <button key={c.id} className="lx-card lx-class-card" onClick={() => go({ page: "class", id: c.id })}>
            <span className="lx-card-emoji" aria-hidden="true">📚</span>
            <strong>{c.name}</strong>
            <span className="muted">with {c.teacherName}</span>
            <span className="lx-card-go">Continue →</span>
          </button>
        ))}
        <form className="lx-card lx-join" onSubmit={join}>
          <span className="lx-card-emoji" aria-hidden="true">🔑</span>
          <strong>Join a class</strong>
          <span className="muted">Type the code your teacher gave you.</span>
          <input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="e.g. K7PQ2M" maxLength={12} aria-label="Class code" autoCapitalize="characters" />
          <button className="lx-btn primary" disabled={busy || code.trim().length < 4}>
            Join
          </button>
        </form>
      </div>

      {home.teacher && (
        <>
          <h2>Classes I teach</h2>
          <div className="lx-cards">
            {open.map((c) => (
              <button key={c.id} className="lx-card lx-class-card teach" onClick={() => go({ page: "teach", id: c.id })}>
                <span className="lx-card-emoji" aria-hidden="true">🧑‍🏫</span>
                <strong>{c.name}</strong>
                <span className="muted">
                  {c.students} student{c.students === 1 ? "" : "s"} · code <code>{c.code}</code>
                </span>
                <span className="lx-card-go">Dashboard →</span>
              </button>
            ))}
            <form className="lx-card lx-join" onSubmit={create}>
              <span className="lx-card-emoji" aria-hidden="true">➕</span>
              <strong>New class</strong>
              <span className="muted">You'll get a code for students to join with.</span>
              <input value={className} onChange={(e) => setClassName(e.target.value)} placeholder="e.g. Intro to Databases, Period 3" maxLength={80} aria-label="Class name" />
              <button className="lx-btn primary" disabled={busy || !className.trim()}>
                Create class
              </button>
            </form>
          </div>
          {archived.length > 0 && (
            <p>
              <button className="lx-link" onClick={() => setShowArchived((s) => !s)}>
                {showArchived ? "Hide" : "Show"} {archived.length} closed class{archived.length === 1 ? "" : "es"}
              </button>
            </p>
          )}
          {showArchived && (
            <div className="lx-cards">
              {archived.map((c) => (
                <button key={c.id} className="lx-card lx-class-card archived" onClick={() => go({ page: "teach", id: c.id })}>
                  <strong>{c.name}</strong>
                  <span className="muted">Closed · {c.students} students</span>
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function StudentClass({ id, go, onOpenLesson }: { id: string; go: (r: Route) => void; onOpenLesson: (classId: string, lessonId: string, projectId: string) => void }) {
  const [view, setView] = useState<StudentView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [quiz, setQuiz] = useState<{ lessonId: string; stage: "quiz" | "reflect" } | null>(null);
  const rewards = useRewards();

  useEffect(() => {
    learnApi.me(id).then(setView, (e) => setError((e as Error).message));
  }, [id]);

  if (!view) return <div className="lx-page">{error ? <p className="lx-alert">{error}</p> : <p className="muted">Loading…</p>}</div>;

  const start = async (lessonId: string) => {
    const lesson = LESSON_BY_ID.get(lessonId)!;
    if (!lesson.steps.length) return setQuiz({ lessonId, stage: "quiz" });
    setBusy(lessonId);
    setError(null);
    try {
      const r = await learnApi.start(id, lessonId);
      if (r.projectId) onOpenLesson(id, lessonId, r.projectId);
    } catch (e) {
      setError((e as Error).message);
      setBusy(null);
    }
  };

  const done = view.lessons.filter((l) => l.status === "complete").length;
  const next = view.lessons.find((l) => l.status === "started") ?? view.lessons.find((l) => l.status === "available");
  const quizLesson = quiz && LESSON_BY_ID.get(quiz.lessonId);

  return (
    <div className="lx-page">
      <button className="lx-link" onClick={() => go({ page: "home" })}>
        ← All classes
      </button>
      <section className="lx-class-head">
        <div className="lx-class-title">
          <h1>{view.class.name}</h1>
          <p className="muted">
            with {view.class.teacherName} · {DIFFICULTY_SHORT[view.difficulty]} level · {done} of {view.lessons.length} lessons done
          </p>
          {next && (
            <button className="lx-btn primary big" onClick={() => start(next.id)} disabled={!!busy}>
              {next.status === "started" ? "Continue" : "Start"}: {LESSON_BY_ID.get(next.id)!.emoji} {LESSON_BY_ID.get(next.id)!.title} →
            </button>
          )}
          {!next && done === view.lessons.length && <p className="lx-done-all">🎓 You've finished every lesson. Amazing work!</p>}
        </div>
        <div className="lx-stats">
          <XpBar xp={view.xp} />
          <div className="lx-mini-stats">
            <div title="Days in a row you've done something">
              <span className="lx-big">🔥 {view.streak}</span>
              <span>day streak</span>
            </div>
            <div>
              <span className="lx-big">🏅 {view.badges.length}</span>
              <span>badges</span>
            </div>
            <div>
              <span className="lx-big">✅ {done}</span>
              <span>lessons</span>
            </div>
          </div>
        </div>
      </section>
      {error && <p className="lx-alert">{error}</p>}

      <div className="lx-columns">
        <div className="lx-map">
          {UNITS.map((u) => {
            const lessons = view.lessons.filter((l) => LESSON_BY_ID.get(l.id)!.unit === u.id);
            if (!lessons.length) return null;
            const unitDone = lessons.every((l) => l.status === "complete");
            return (
              <section key={u.id} className={`lx-unit ${unitDone ? "done" : ""}`}>
                <header>
                  <span className="lx-unit-emoji" aria-hidden="true">{u.emoji}</span>
                  <div>
                    <h2>
                      {u.title} {unitDone && <span className="lx-unit-done">✓ Complete</span>}
                    </h2>
                    <p className="muted">{u.blurb}</p>
                  </div>
                </header>
                <div className="lx-path">
                  {lessons.map((sl) => {
                    const l = LESSON_BY_ID.get(sl.id)!;
                    const p = sl.progress;
                    const pct = sl.stepsTotal ? Math.round((sl.stepsDone / sl.stepsTotal) * 100) : p?.quizAttempts ? 100 : 0;
                    return (
                      <div key={l.id} className={`lx-lesson ${sl.status} ${l.kind}`}>
                        <div className="lx-lesson-icon" aria-hidden="true">
                          {sl.status === "locked" ? "🔒" : sl.status === "complete" ? "⭐" : l.emoji}
                        </div>
                        <div className="lx-lesson-body">
                          <div className="lx-lesson-kind">
                            {l.kind === "guided" ? "Project" : l.kind === "challenge" ? "Challenge" : "Checkpoint quiz"} · ~{l.minutes} min
                          </div>
                          <h3>{l.title}</h3>
                          <p>{l.summary}</p>
                          {sl.status !== "locked" && (sl.stepsTotal > 0 || p?.quizAttempts) ? (
                            <div className="lx-lesson-progress">
                              {sl.stepsTotal > 0 && (
                                <div className="lx-bar" aria-label={`${sl.stepsDone} of ${sl.stepsTotal} steps`}>
                                  <div style={{ width: `${pct}%` }} />
                                </div>
                              )}
                              <span className="muted small">
                                {sl.stepsTotal > 0 && `${sl.stepsDone}/${sl.stepsTotal} steps`}
                                {p?.quizBest !== null && p?.quizBest !== undefined && ` · quiz ${p.quizBest}%`}
                                {sl.xp > 0 && ` · ${sl.xp} XP`}
                              </span>
                            </div>
                          ) : null}
                        </div>
                        <div className="lx-lesson-action">
                          {sl.status === "locked" ? (
                            <span className="muted small">Finish the one before</span>
                          ) : sl.status === "complete" ? (
                            <>
                              <button className="lx-btn ghost" onClick={() => start(l.id)} disabled={busy === l.id}>
                                {l.steps.length ? "Open" : "Review"}
                              </button>
                              {l.quiz.length > 0 && l.steps.length > 0 && view.settings.retakes && (p?.quizBest ?? 0) < 100 && (
                                <button className="lx-link small" onClick={() => setQuiz({ lessonId: l.id, stage: "quiz" })}>
                                  Retake quiz
                                </button>
                              )}
                            </>
                          ) : (
                            <button className="lx-btn primary" onClick={() => start(l.id)} disabled={busy === l.id}>
                              {busy === l.id ? "Opening…" : sl.status === "started" ? "Continue" : l.steps.length ? "Start" : "Take quiz"}
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>
        <aside className="lx-side">
          <section className="lx-panel">
            <h3>Badges</h3>
            <BadgeShelf earned={view.badges} />
          </section>
          {view.leaderboard && (
            <section className="lx-panel">
              <h3>Class leaderboard</h3>
              <ol className="lx-leader">
                {view.leaderboard.map((r, i) => (
                  <li key={i} className={r.you ? "you" : ""}>
                    <span className="lx-rank">{i === 0 ? "🥇" : i === 1 ? "🥈" : i === 2 ? "🥉" : i + 1}</span>
                    <span className="lx-leader-name">{r.you ? `${r.name} (you)` : r.name}</span>
                    <span className="lx-leader-xp">{r.xp} XP</span>
                  </li>
                ))}
              </ol>
            </section>
          )}
          <section className="lx-panel lx-tips">
            <h3>How it works</h3>
            <ul>
              <li>Each project opens its own copy of the rescue's database, so you can't break anything.</li>
              <li>Steps tick off by themselves when you've done them.</li>
              <li>Hints are there if you need them; finishing without them earns the 🦉 Wise Owl badge.</li>
              <li>After each project, a short quiz checks your understanding.</li>
            </ul>
          </section>
        </aside>
      </div>

      {quiz && quizLesson && (
        <div className="lx-modal-back" role="dialog" aria-modal="true" aria-label={quizLesson.title}>
          <div className="lx-modal">
            <div className="lx-modal-title">
              <span aria-hidden="true">{quizLesson.emoji}</span> {quizLesson.title}
            </div>
            {quiz.stage === "quiz" ? (
              <QuizRunner
                classId={id}
                lesson={quizLesson}
                view={view}
                onGraded={(r) => {
                  rewards.celebrate(view, r.view, r.passed);
                  setView(r.view);
                }}
                onClose={() => {
                  const sl = view.lessons.find((l) => l.id === quiz.lessonId);
                  if (sl?.progress?.quizAttempts && !sl.reflected) setQuiz({ lessonId: quiz.lessonId, stage: "reflect" });
                  else setQuiz(null);
                }}
              />
            ) : (
              <Reflection
                classId={id}
                lessonId={quiz.lessonId}
                onDone={() => {
                  setQuiz(null);
                  learnApi.me(id).then(setView, () => undefined);
                }}
              />
            )}
          </div>
        </div>
      )}
      {rewards.ui}
    </div>
  );
}

