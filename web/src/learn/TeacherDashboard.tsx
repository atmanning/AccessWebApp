import { useEffect, useMemo, useState } from "react";
import type { UserInfo } from "../../../shared/model";
import type { Dashboard, DashboardQuestion, DashboardStudent } from "../../../shared/learn/api";
import { LESSONS, LESSON_BY_ID, QUESTION_INDEX, UNITS } from "../../../shared/learn/curriculum";
import { DIFFICULTIES, DIFFICULTY_LABELS, DIFFICULTY_SHORT, type ClassSettings, type Difficulty, type Lesson } from "../../../shared/learn/types";
import { isLessonComplete, levelFor, stepsFor, type LessonProgress } from "../../../shared/learn/progress";
import { useDialogs } from "../ui/dialogs";
import { learnApi } from "./learnApi";
import { badgeById, FEELINGS, Ring } from "./ui";

type Tab = "overview" | "progress" | "insights" | "students" | "settings";

const DAY = 86400_000;
const ago = (iso: string | null) => {
  if (!iso) return "never";
  const d = Date.now() - Date.parse(iso);
  if (d < 3600_000) return `${Math.max(1, Math.round(d / 60_000))} min ago`;
  if (d < DAY) return `${Math.round(d / 3600_000)} h ago`;
  return `${Math.round(d / DAY)} d ago`;
};
const pct = (a: number, b: number) => (b ? Math.round((100 * a) / b) : 0);
const fmtSecs = (s: number) => (s < 90 ? `${Math.round(s)}s` : `${Math.round(s / 60)} min`);

export function TeacherDashboard(props: { id: string; user: UserInfo; onBack: () => void; onOpenDatabase: (id: string) => void }) {
  const [data, setData] = useState<Dashboard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("overview");
  const [projecting, setProjecting] = useState(false);
  const [cell, setCell] = useState<{ student: DashboardStudent; lesson: Lesson } | null>(null);
  const [preview, setPreview] = useState<Lesson | null>(null);
  const [updatedAt, setUpdatedAt] = useState<number>(0);

  const load = () =>
    learnApi.dashboard(props.id).then(
      (d) => {
        setData(d);
        setUpdatedAt(Date.now());
        setError(null);
      },
      (e) => setError((e as Error).message),
    );
  useEffect(() => {
    void load();
    // Live during class: refresh every 20 seconds while the page is visible.
    const t = setInterval(() => document.visibilityState === "visible" && void load(), 20_000);
    return () => clearInterval(t);
  }, [props.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!data) return <div className="lx-page">{error ? <p className="lx-alert">{error}</p> : <p className="muted">Loading…</p>}</div>;
  const lessons = LESSONS.filter((l) => data.class.settings.lessons.includes(l.id));

  return (
    <div className="lx-page wide">
      <button className="lx-link" onClick={props.onBack}>
        ← All classes
      </button>
      <section className="lx-teach-head">
        <div>
          <h1>{data.class.name}</h1>
          <p className="muted">
            {data.students.length} student{data.students.length === 1 ? "" : "s"} · {DIFFICULTY_SHORT[data.class.settings.difficulty]} level · {lessons.length} lessons assigned
            {data.class.archived && " · closed"} · updated {ago(new Date(updatedAt).toISOString())}{" "}
            <button className="lx-link small" onClick={() => void load()}>
              Refresh
            </button>
          </p>
        </div>
        <div className="lx-code-box">
          <span className="muted small">Class code</span>
          <code className="lx-code">{data.class.code}</code>
          <button className="lx-link small" onClick={() => setProjecting(true)}>
            Show to class ⤢
          </button>
        </div>
      </section>
      {error && <p className="lx-alert">{error}</p>}
      <div className="lx-tabs" role="tablist">
        {(
          [
            ["overview", "Overview"],
            ["progress", "Progress"],
            ["insights", "Discussion insights"],
            ["students", "Students"],
            ["settings", "Settings"],
          ] as [Tab, string][]
        ).map(([t, label]) => (
          <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? "on" : ""} onClick={() => setTab(t)}>
            {label}
          </button>
        ))}
        <span className="spacer" />
        <a className="lx-link" href={learnApi.exportUrl(props.id)} download>
          ⬇ Grades (CSV)
        </a>
      </div>

      {tab === "overview" && <Overview data={data} lessons={lessons} onCell={(student, lesson) => setCell({ student, lesson })} goInsights={() => setTab("insights")} />}
      {tab === "progress" && <ProgressGrid data={data} lessons={lessons} onCell={(student, lesson) => setCell({ student, lesson })} onPreview={setPreview} />}
      {tab === "insights" && <Insights data={data} lessons={lessons} />}
      {tab === "students" && <Students data={data} classId={props.id} reload={load} />}
      {tab === "settings" && <Settings data={data} classId={props.id} reload={load} onPreview={setPreview} isAdmin={!!props.user.admin} onDeleted={props.onBack} />}

      {projecting && (
        <div className="lx-project" onClick={() => setProjecting(false)} role="dialog" aria-label="Class code">
          <div>
            <p>
              Go to <strong>{location.host}/learn</strong>, sign in, and join with
            </p>
            <code>{data.class.code}</code>
            <p className="small">Click anywhere to close</p>
          </div>
        </div>
      )}
      {cell && (
        <CellDetail
          data={data}
          student={cell.student}
          lesson={cell.lesson}
          onClose={() => setCell(null)}
          onOpenDatabase={props.onOpenDatabase}
          onReset={async () => {
            await learnApi.resetLesson(props.id, cell.student.id, cell.lesson.id);
            setCell(null);
            void load();
          }}
        />
      )}
      {preview && <LessonPreview lesson={preview} onClose={() => setPreview(null)} />}
    </div>
  );
}

// ---- Overview ---------------------------------------------------------------------------

function attentionFor(s: DashboardStudent, lessons: Lesson[], settings: ClassSettings): { level: "high" | "mid"; text: string; lesson?: Lesson }[] {
  const out: { level: "high" | "mid"; text: string; lesson?: Lesson }[] = [];
  const prog = Object.values(s.progress);
  if (!prog.length) out.push({ level: "mid", text: "Hasn't started yet" });
  for (const l of lessons) {
    const p = s.progress[l.id];
    if (!p) continue;
    if (p.quizFirst !== null && p.quizFirst < settings.passMark) out.push({ level: "high", text: `${l.title}: quiz ${p.quizFirst}% on first try${p.quizBest !== p.quizFirst ? ` (best ${p.quizBest}%)` : ""}`, lesson: l });
    if (p.hintsUsed >= 4) out.push({ level: "mid", text: `${l.title}: used ${p.hintsUsed} hints`, lesson: l });
    if (!isLessonComplete(l, p, s.effective) && Date.now() - Date.parse(p.updatedAt) > 2 * DAY) out.push({ level: "mid", text: `${l.title}: started, no progress for ${Math.round((Date.now() - Date.parse(p.updatedAt)) / DAY)} days`, lesson: l });
  }
  if (prog.length && s.lastActive && Date.now() - Date.parse(s.lastActive) > 7 * DAY) out.push({ level: "mid", text: `Inactive for ${Math.round((Date.now() - Date.parse(s.lastActive)) / DAY)} days` });
  return out;
}

function rankQuestions(qs: DashboardQuestion[]) {
  return [...qs].filter((q) => q.answered > 0).sort((a, b) => a.correct / a.answered - b.correct / b.answered || b.confidentWrong - a.confidentWrong || b.answered - a.answered);
}

function Overview({ data, lessons, onCell, goInsights }: { data: Dashboard; lessons: Lesson[]; onCell: (s: DashboardStudent, l: Lesson) => void; goInsights: () => void }) {
  const { students } = data;
  const settings = data.class.settings;
  const completion = students.length ? Math.round(students.reduce((n, s) => n + lessons.filter((l) => isLessonComplete(l, s.progress[l.id], s.effective)).length / Math.max(1, lessons.length), 0) / students.length * 100) : 0;
  const firsts = students.flatMap((s) => Object.values(s.progress).map((p) => p.quizFirst).filter((x): x is number => x !== null));
  const avgFirst = firsts.length ? Math.round(firsts.reduce((a, b) => a + b, 0) / firsts.length) : 0;
  const activeWeek = students.filter((s) => s.lastActive && Date.now() - Date.parse(s.lastActive) < 7 * DAY).length;
  const activeNow = students.filter((s) => s.lastActive && Date.now() - Date.parse(s.lastActive) < 15 * 60_000).length;
  const attention = students.map((s) => ({ s, flags: attentionFor(s, lessons, settings) })).filter((x) => x.flags.length).sort((a, b) => b.flags.filter((f) => f.level === "high").length - a.flags.filter((f) => f.level === "high").length || b.flags.length - a.flags.length);
  const starters = rankQuestions(data.questions).filter((q) => q.correct < q.answered).slice(0, 3);
  // Where the class is: how many have finished each lesson.
  const funnel = lessons.map((l) => ({ l, done: students.filter((s) => isLessonComplete(l, s.progress[l.id], s.effective)).length, started: students.filter((s) => s.progress[l.id]).length }));

  if (!students.length) {
    return (
      <div className="lx-empty">
        <div className="lx-empty-emoji" aria-hidden="true">🧑‍🎓</div>
        <h2>No students yet</h2>
        <p>
          Students go to <strong>{location.host}/learn</strong>, sign in (or create an account), and type the class code <code className="lx-code small">{data.class.code}</code>.
        </p>
        <p className="muted">Tip: check Settings first to choose the difficulty and which lessons they'll see.</p>
      </div>
    );
  }

  return (
    <div className="lx-overview">
      <div className="lx-statcards">
        <div className="lx-stat">
          <Ring pct={completion} size={70} />
          <div>
            <strong>Lessons completed</strong>
            <span className="muted">average across the class</span>
          </div>
        </div>
        <div className="lx-stat">
          <Ring pct={avgFirst} size={70} />
          <div>
            <strong>First-try quiz score</strong>
            <span className="muted">first attempts show real understanding</span>
          </div>
        </div>
        <div className="lx-stat">
          <div className="lx-stat-num">{activeNow}</div>
          <div>
            <strong>Working right now</strong>
            <span className="muted">{activeWeek} active this week</span>
          </div>
        </div>
        <div className="lx-stat">
          <div className="lx-stat-num">{attention.filter((a) => a.flags.some((f) => f.level === "high")).length}</div>
          <div>
            <strong>Need a check-in</strong>
            <span className="muted">below the pass mark on a first try</span>
          </div>
        </div>
      </div>

      <div className="lx-two">
        <section className="lx-panel">
          <h3>💬 Discussion starters</h3>
          <p className="muted small">The questions the class found hardest on their first try, with the misunderstanding behind the most common wrong answer.</p>
          {starters.length === 0 ? (
            <p className="muted">No missed questions yet. 🎉</p>
          ) : (
            starters.map((q) => <QuestionCard key={q.questionId} q={q} brief />)
          )}
          {data.questions.length > 0 && (
            <button className="lx-link" onClick={goInsights}>
              All insights →
            </button>
          )}
        </section>
        <section className="lx-panel">
          <h3>🙋 Who to check in with</h3>
          {attention.length === 0 ? (
            <p className="muted">Everyone's on track.</p>
          ) : (
            <ul className="lx-attention">
              {attention.slice(0, 12).map(({ s, flags }) => (
                <li key={s.id}>
                  <strong>{s.name}</strong>
                  <ul>
                    {flags.slice(0, 3).map((f, i) => (
                      <li key={i} className={f.level}>
                        {f.lesson ? (
                          <button className="lx-link" onClick={() => onCell(s, f.lesson!)}>
                            {f.text}
                          </button>
                        ) : (
                          f.text
                        )}
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <section className="lx-panel">
        <h3>📍 Where the class is</h3>
        <div className="lx-funnel">
          {funnel.map(({ l, done, started }) => (
            <div key={l.id} className="lx-funnel-row">
              <span className="lx-funnel-name">
                {l.emoji} {l.title}
              </span>
              <div className="lx-funnel-bar" title={`${done} finished, ${started - done} working on it, ${students.length - started} not started`}>
                <div className="done" style={{ width: `${pct(done, students.length)}%` }} />
                <div className="started" style={{ width: `${pct(started - done, students.length)}%` }} />
              </div>
              <span className="muted small lx-funnel-n">
                {done}/{students.length}
              </span>
            </div>
          ))}
        </div>
        <p className="muted small">
          <span className="lx-key done" /> finished <span className="lx-key started" /> working on it
        </p>
      </section>
    </div>
  );
}

// ---- Progress grid ----------------------------------------------------------------------

function cellState(l: Lesson, p: LessonProgress | undefined, d: Difficulty, passMark: number) {
  if (!p) return { cls: "none", label: "" };
  const steps = stepsFor(l, d);
  const done = steps.filter((s) => p.steps[s.id]).length;
  const complete = isLessonComplete(l, p, d);
  const low = p.quizFirst !== null && p.quizFirst < passMark;
  return {
    cls: `${complete ? "complete" : "started"}${low ? " low" : ""}`,
    label: steps.length ? `${done}/${steps.length}` : "",
    quiz: p.quizBest,
  };
}

function ProgressGrid({ data, lessons, onCell, onPreview }: { data: Dashboard; lessons: Lesson[]; onCell: (s: DashboardStudent, l: Lesson) => void; onPreview: (l: Lesson) => void }) {
  const [sort, setSort] = useState<"name" | "xp" | "active">("name");
  const students = [...data.students].sort((a, b) => (sort === "xp" ? b.xp - a.xp : sort === "active" ? (b.lastActive ?? "").localeCompare(a.lastActive ?? "") : a.name.localeCompare(b.name)));
  if (!students.length) return <p className="muted">No students yet.</p>;
  return (
    <div className="lx-panel">
      <div className="lx-grid-tools">
        <label>
          Sort by{" "}
          <select value={sort} onChange={(e) => setSort(e.target.value as typeof sort)}>
            <option value="name">Name</option>
            <option value="xp">XP</option>
            <option value="active">Last active</option>
          </select>
        </label>
        <span className="muted small">
          <span className="lx-key complete" /> complete <span className="lx-key started" /> in progress <span className="lx-key low" /> first-try quiz below {data.class.settings.passMark}% · click a cell for details
        </span>
      </div>
      <div className="lx-grid-wrap">
        <table className="lx-grid">
          <thead>
            <tr>
              <th className="lx-grid-name">Student</th>
              <th>XP</th>
              {lessons.map((l) => (
                <th key={l.id} className="lx-grid-lesson">
                  <button className="lx-link" onClick={() => onPreview(l)} title={`${l.title}: preview the lesson`}>
                    <span aria-hidden="true">{l.emoji}</span>
                    <span>{l.title.replace(/^(Challenge|Checkpoint): /, "")}</span>
                  </button>
                </th>
              ))}
              <th>Last active</th>
            </tr>
          </thead>
          <tbody>
            {students.map((s) => (
              <tr key={s.id}>
                <td className="lx-grid-name">
                  <strong>{s.name}</strong>
                  {s.difficulty && <span className="lx-tag">{DIFFICULTY_SHORT[s.difficulty]}</span>}
                </td>
                <td className="num">{s.xp}</td>
                {lessons.map((l) => {
                  const st = cellState(l, s.progress[l.id], s.effective, data.class.settings.passMark);
                  return (
                    <td key={l.id}>
                      <button className={`lx-cell ${st.cls}`} onClick={() => onCell(s, l)} aria-label={`${s.name}, ${l.title}`}>
                        {st.label}
                        {st.quiz !== null && st.quiz !== undefined && <span className="lx-cell-quiz">{st.quiz}%</span>}
                      </button>
                    </td>
                  );
                })}
                <td className="muted small">{ago(s.lastActive)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function CellDetail(props: { data: Dashboard; student: DashboardStudent; lesson: Lesson; onClose: () => void; onOpenDatabase: (id: string) => void; onReset: () => void }) {
  const { student: s, lesson: l } = props;
  const p = s.progress[l.id];
  const dialogs = useDialogs();
  const steps = stepsFor(l, s.effective);
  const reflection = props.data.reflections.find((r) => r.studentId === s.id && r.lessonId === l.id);
  return (
    <div className="lx-modal-back" role="dialog" aria-modal="true" onClick={(e) => e.target === e.currentTarget && props.onClose()}>
      <div className="lx-modal">
        <div className="lx-modal-title">
          {s.name} · {l.emoji} {l.title}
          <span className="spacer" />
          <button className="lx-icon" onClick={props.onClose} aria-label="Close">
            ✕
          </button>
        </div>
        {!p ? (
          <p className="muted">Not started yet.</p>
        ) : (
          <>
            <p className="muted small">
              Started {ago(p.startedAt)} · last activity {ago(p.updatedAt)} · {p.hintsUsed} hint{p.hintsUsed === 1 ? "" : "s"} · {DIFFICULTY_SHORT[s.effective]} level
            </p>
            {steps.length > 0 && (
              <table className="lx-detail">
                <tbody>
                  {steps.map((st, i) => {
                    const done = p.steps[st.id];
                    return (
                      <tr key={st.id} className={done ? "" : "todo"}>
                        <td>{done ? "✅" : "⬜"}</td>
                        <td>
                          {i + 1}. {st.title}
                          {st.levels && <span className="lx-bonus">Bonus</span>}
                        </td>
                        <td className="muted small">{done?.secs !== undefined ? fmtSecs(done.secs) : ""}</td>
                        <td className="muted small">{done?.hints ? `💡${done.hints}` : ""}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
            {l.quiz.length > 0 && (
              <p>
                Quiz: {p.quizAttempts ? `first try ${p.quizFirst}%, best ${p.quizBest}% (${p.quizAttempts} attempt${p.quizAttempts === 1 ? "" : "s"})` : "not taken yet"}
              </p>
            )}
            {reflection && (
              <blockquote className="lx-quote">
                {FEELINGS.find((f) => f.v === reflection.feeling)?.emoji} {reflection.text || <span className="muted">(no comment)</span>}
              </blockquote>
            )}
          </>
        )}
        <div className="lx-quiz-nav">
          {p && (
            <button
              className="lx-btn ghost danger"
              onClick={async () => {
                if (await dialogs.confirm("Reset lesson", `Clear ${s.name}'s progress, quiz answers and reflection for "${l.title}" so they can do it again? Their database is kept.`, { okLabel: "Reset" })) props.onReset();
              }}
            >
              Reset lesson
            </button>
          )}
          <span className="spacer" />
          {p?.projectId && (
            <button className="lx-btn primary" onClick={() => props.onOpenDatabase(p.projectId!)}>
              Open their database (view only)
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

// ---- Insights ---------------------------------------------------------------------------

function QuestionCard({ q, brief }: { q: DashboardQuestion; brief?: boolean }) {
  const info = QUESTION_INDEX.get(q.questionId);
  const [showNames, setShowNames] = useState(false);
  if (!info) return null;
  const { question, lesson } = info;
  const wrong = q.choices.map((n, i) => ({ n, i })).filter((x) => x.i !== question.answer && x.n > 0).sort((a, b) => b.n - a.n);
  const top = wrong[0];
  const talk = top && question.misconceptions?.[top.i];
  const right = pct(q.correct, q.answered);
  return (
    <div className={`lx-qcard ${right < 50 ? "bad" : right < 75 ? "meh" : "good"}`}>
      <div className="lx-qcard-head">
        <span className="lx-qcard-pct">{right}%</span>
        <div>
          <div className="lx-qcard-q">{question.prompt}</div>
          <div className="muted small">
            {lesson.title} · {question.concept} · {q.answered} answered
            {q.confidentWrong > 0 && <span className="lx-flag"> · {q.confidentWrong} confidently wrong</span>}
            {q.guessedRight > 0 && <span> · {q.guessedRight} guessed right</span>}
          </div>
        </div>
      </div>
      {!brief && (
        <div className="lx-choices">
          {question.options.map((o, i) => (
            <div key={i} className={`lx-choice ${i === question.answer ? "right" : ""}`}>
              <span className="lx-choice-label">
                {String.fromCharCode(65 + i)}. {o}
              </span>
              <span className="lx-choice-bar">
                <i style={{ width: `${pct(q.choices[i], q.answered)}%` }} />
              </span>
              <span className="lx-choice-n">{q.choices[i]}</span>
            </div>
          ))}
        </div>
      )}
      {top && (
        <div className="lx-talk">
          <strong>Most common wrong answer:</strong> "{question.options[top.i]}" ({top.n})
          {talk && (
            <p>
              <strong>Talking point:</strong> {talk}
            </p>
          )}
        </div>
      )}
      {!brief && q.wrongBy.length > 0 && (
        <div className="small">
          <button className="lx-link small" onClick={() => setShowNames((s) => !s)}>
            {showNames ? "Hide" : "Show"} who missed it ({q.wrongBy.length})
          </button>
          {showNames && <p className="muted">{q.wrongBy.join(", ")}</p>}
        </div>
      )}
    </div>
  );
}

function Insights({ data, lessons }: { data: Dashboard; lessons: Lesson[] }) {
  const [lessonFilter, setLessonFilter] = useState<string>("");
  const qs = rankQuestions(data.questions).filter((q) => !lessonFilter || q.lessonId === lessonFilter);
  // Concept mastery across all first attempts.
  const concepts = useMemo(() => {
    const m = new Map<string, { correct: number; answered: number }>();
    for (const q of data.questions) {
      const c = QUESTION_INDEX.get(q.questionId)?.question.concept ?? "Other";
      const e = m.get(c) ?? { correct: 0, answered: 0 };
      e.correct += q.correct;
      e.answered += q.answered;
      m.set(c, e);
    }
    return [...m.entries()].map(([concept, v]) => ({ concept, ...v, pct: pct(v.correct, v.answered) })).sort((a, b) => a.pct - b.pct);
  }, [data.questions]);
  // Where students slow down or reach for hints, per step.
  const friction = useMemo(() => {
    const rows: { lesson: Lesson; step: string; title: string; done: number; avgSecs: number; hintRate: number }[] = [];
    for (const l of lessons) {
      for (const st of l.steps) {
        const states = data.students.map((s) => s.progress[l.id]?.steps[st.id]).filter((x): x is NonNullable<typeof x> => !!x);
        if (!states.length) continue;
        const secs = states.map((x) => x.secs ?? 0);
        rows.push({
          lesson: l,
          step: st.id,
          title: st.title,
          done: states.length,
          avgSecs: secs.reduce((a, b) => a + b, 0) / secs.length,
          hintRate: states.filter((x) => x.hints > 0).length / states.length,
        });
      }
    }
    return rows.filter((r) => !lessonFilter || r.lesson.id === lessonFilter).sort((a, b) => b.avgSecs * (1 + b.hintRate) - a.avgSecs * (1 + a.hintRate)).slice(0, 10);
  }, [data, lessons, lessonFilter]);
  const reflections = data.reflections.filter((r) => !lessonFilter || r.lessonId === lessonFilter);
  const pulse = lessons
    .map((l) => {
      const rs = data.reflections.filter((r) => r.lessonId === l.id);
      return { l, n: rs.length, avg: rs.length ? rs.reduce((a, r) => a + r.feeling, 0) / rs.length : 0 };
    })
    .filter((x) => x.n > 0);

  return (
    <div className="lx-insights">
      <div className="lx-grid-tools">
        <label>
          Lesson{" "}
          <select value={lessonFilter} onChange={(e) => setLessonFilter(e.target.value)}>
            <option value="">All lessons</option>
            {lessons.map((l) => (
              <option key={l.id} value={l.id}>
                {l.title}
              </option>
            ))}
          </select>
        </label>
        <span className="muted small">Based on first attempts: what students thought before seeing the answers.</span>
      </div>
      <div className="lx-two wide-left">
        <section className="lx-panel">
          <h3>💬 Questions to discuss, hardest first</h3>
          {qs.length === 0 ? <p className="muted">No quiz answers yet.</p> : qs.map((q) => <QuestionCard key={q.questionId} q={q} />)}
        </section>
        <div>
          <section className="lx-panel">
            <h3>🧠 Concept mastery</h3>
            {concepts.length === 0 ? (
              <p className="muted">No quiz answers yet.</p>
            ) : (
              <table className="lx-concepts">
                <tbody>
                  {concepts.map((c) => (
                    <tr key={c.concept}>
                      <td>{c.concept}</td>
                      <td className="lx-concept-bar">
                        <i className={c.pct < 50 ? "bad" : c.pct < 75 ? "meh" : "good"} style={{ width: `${c.pct}%` }} />
                      </td>
                      <td className="num">{c.pct}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
          <section className="lx-panel">
            <h3>🧗 Where students got stuck</h3>
            <p className="muted small">Steps that took longest and needed the most hints. Good candidates for a quick demo.</p>
            {friction.length === 0 ? (
              <p className="muted">No steps finished yet.</p>
            ) : (
              <table className="lx-friction">
                <thead>
                  <tr>
                    <th>Step</th>
                    <th>Avg time</th>
                    <th>Used hints</th>
                  </tr>
                </thead>
                <tbody>
                  {friction.map((f) => (
                    <tr key={`${f.lesson.id}/${f.step}`}>
                      <td>
                        {f.title}
                        <div className="muted small">{f.lesson.title}</div>
                      </td>
                      <td className="num">{fmtSecs(f.avgSecs)}</td>
                      <td className="num">{Math.round(f.hintRate * 100)}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
          <section className="lx-panel">
            <h3>💭 How it felt</h3>
            {pulse.length > 0 && (
              <ul className="lx-pulse">
                {pulse.map(({ l, n, avg }) => (
                  <li key={l.id}>
                    <span>{FEELINGS[Math.min(3, Math.max(0, Math.round(avg) - 1))].emoji}</span> {l.title} <span className="muted small">({n})</span>
                  </li>
                ))}
              </ul>
            )}
            {reflections.length === 0 ? (
              <p className="muted">No reflections yet.</p>
            ) : (
              <ul className="lx-reflections">
                {reflections
                  .filter((r) => r.text)
                  .slice(0, 40)
                  .map((r) => (
                    <li key={`${r.studentId}/${r.lessonId}`}>
                      <span className="lx-feel">{FEELINGS.find((f) => f.v === r.feeling)?.emoji}</span>
                      <div>
                        <div>{r.text}</div>
                        <div className="muted small">
                          {r.name} · {LESSON_BY_ID.get(r.lessonId)?.title} · {ago(r.at)}
                        </div>
                      </div>
                    </li>
                  ))}
              </ul>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

// ---- Students ---------------------------------------------------------------------------

function Students({ data, classId, reload }: { data: Dashboard; classId: string; reload: () => void }) {
  const dialogs = useDialogs();
  if (!data.students.length) return <p className="muted">No students yet.</p>;
  return (
    <div className="lx-panel">
      <p className="muted small">Set a student's level to differentiate: Starter shows every click, Challenge hides them and adds bonus steps.</p>
      <table className="lx-roster">
        <thead>
          <tr>
            <th>Student</th>
            <th>Level</th>
            <th>XP</th>
            <th>Badges</th>
            <th>Streak</th>
            <th>Last active</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {data.students.map((s) => {
            const lv = levelFor(s.xp);
            return (
              <tr key={s.id}>
                <td>
                  <strong>{s.name}</strong>
                  <div className="muted small">{s.email}</div>
                </td>
                <td>
                  <select
                    value={s.difficulty ?? ""}
                    onChange={async (e) => {
                      await learnApi.setDifficulty(classId, s.id, (e.target.value || null) as Difficulty | null);
                      reload();
                    }}
                    aria-label={`${s.name}'s level`}
                  >
                    <option value="">Class default ({DIFFICULTY_SHORT[data.class.settings.difficulty]})</option>
                    {DIFFICULTIES.map((d) => (
                      <option key={d} value={d}>
                        {DIFFICULTY_SHORT[d]}
                      </option>
                    ))}
                  </select>
                </td>
                <td>
                  {s.xp} <span className="muted small">{lv.emoji} {lv.title}</span>
                </td>
                <td className="lx-roster-badges">{s.badges.map((b) => <span key={b} title={badgeById(b)?.title}>{badgeById(b)?.emoji}</span>)}</td>
                <td>{s.streak ? `🔥 ${s.streak}` : ""}</td>
                <td className="muted small">{ago(s.lastActive)}</td>
                <td>
                  <button
                    className="lx-link small danger"
                    onClick={async () => {
                      if (await dialogs.confirm("Remove student", `Remove ${s.name} from this class? Their progress here is deleted (their databases are kept).`, { okLabel: "Remove" })) {
                        await learnApi.removeStudent(classId, s.id);
                        reload();
                      }
                    }}
                  >
                    Remove
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

// ---- Settings ---------------------------------------------------------------------------

function Settings({ data, classId, reload, onPreview, isAdmin, onDeleted }: { data: Dashboard; classId: string; reload: () => void; onPreview: (l: Lesson) => void; isAdmin: boolean; onDeleted: () => void }) {
  const dialogs = useDialogs();
  const [s, setS] = useState<ClassSettings>(data.class.settings);
  const [name, setName] = useState(data.class.name);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dirty = JSON.stringify(s) !== JSON.stringify(data.class.settings) || name !== data.class.name;
  const toggle = (id: string) => setS((x) => ({ ...x, lessons: x.lessons.includes(id) ? x.lessons.filter((l) => l !== id) : [...x.lessons, id] }));
  const save = async () => {
    setError(null);
    try {
      await learnApi.updateClass(classId, { name, settings: { ...s, lessons: LESSONS.filter((l) => s.lessons.includes(l.id)).map((l) => l.id) } });
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
      reload();
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const quick = (kinds: Lesson["kind"][]) => setS((x) => ({ ...x, lessons: LESSONS.filter((l) => kinds.includes(l.kind)).map((l) => l.id) }));

  return (
    <div className="lx-settings">
      <div className="lx-two">
        <section className="lx-panel">
          <h3>Class</h3>
          <label className="lx-label">
            Name
            <input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
          </label>
          <h3>Difficulty</h3>
          <p className="muted small">The class default. You can change it for individual students on the Students tab.</p>
          {DIFFICULTIES.map((d) => (
            <label key={d} className="lx-radio">
              <input type="radio" name="difficulty" checked={s.difficulty === d} onChange={() => setS({ ...s, difficulty: d })} />
              <span>
                <strong>{DIFFICULTY_SHORT[d]}</strong> <span className="muted">{DIFFICULTY_LABELS[d].split(": ")[1]}</span>
              </span>
            </label>
          ))}
          <h3>Rules</h3>
          <label className="lx-check-row">
            <input type="checkbox" checked={s.hints} onChange={(e) => setS({ ...s, hints: e.target.checked })} /> Hints available
          </label>
          <label className="lx-check-row">
            <input type="checkbox" checked={s.sequential} onChange={(e) => setS({ ...s, sequential: e.target.checked })} /> Lessons unlock in order
          </label>
          <label className="lx-check-row">
            <input type="checkbox" checked={s.retakes} onChange={(e) => setS({ ...s, retakes: e.target.checked })} /> Quiz retakes (best score counts; insights use first tries)
          </label>
          <label className="lx-check-row">
            <input type="checkbox" checked={s.leaderboard} onChange={(e) => setS({ ...s, leaderboard: e.target.checked })} /> Show a class leaderboard (first names and XP)
          </label>
          <label className="lx-check-row">
            Pass mark{" "}
            <input type="number" min={0} max={100} step={5} value={s.passMark} onChange={(e) => setS({ ...s, passMark: Math.max(0, Math.min(100, Number(e.target.value) || 0)) })} style={{ width: 64 }} />%
          </label>
        </section>
        <section className="lx-panel">
          <h3>Lessons</h3>
          <p className="muted small">
            Pick what students see. Quick picks:{" "}
            <button className="lx-link small" onClick={() => quick(["guided", "checkpoint"])}>
              Projects + checkpoints
            </button>{" "}
            ·{" "}
            <button className="lx-link small" onClick={() => quick(["guided", "checkpoint", "challenge"])}>
              Everything
            </button>{" "}
            ·{" "}
            <button className="lx-link small" onClick={() => quick(["guided"])}>
              Projects only
            </button>
          </p>
          {UNITS.map((u) => (
            <div key={u.id} className="lx-lesson-pick">
              <div className="lx-lesson-pick-unit">
                {u.emoji} {u.title}
              </div>
              {LESSONS.filter((l) => l.unit === u.id).map((l) => (
                <label key={l.id} className="lx-check-row">
                  <input type="checkbox" checked={s.lessons.includes(l.id)} onChange={() => toggle(l.id)} />
                  <span>
                    {l.emoji} {l.title} <span className={`lx-kind ${l.kind}`}>{l.kind === "guided" ? "Project" : l.kind === "challenge" ? "Challenge" : "Quiz"}</span>
                  </span>
                  <button className="lx-link small" onClick={(e) => (e.preventDefault(), onPreview(l))}>
                    Preview
                  </button>
                </label>
              ))}
            </div>
          ))}
        </section>
      </div>
      <div className="lx-save-bar">
        {error && <span className="error-text">{error}</span>}
        {saved && <span className="lx-saved">Saved ✓</span>}
        <span className="spacer" />
        <button className="lx-btn primary" disabled={!dirty} onClick={save}>
          Save settings
        </button>
      </div>
      <section className="lx-panel">
        <h3>Class code and closing</h3>
        <div className="lx-row">
          <button
            className="lx-btn ghost"
            onClick={async () => {
              if (await dialogs.confirm("New class code", "Make a new code? The old one stops working (students already in the class stay in it).", { okLabel: "New code" })) {
                await learnApi.newCode(classId);
                reload();
              }
            }}
          >
            New class code
          </button>
          <button
            className="lx-btn ghost"
            onClick={async () => {
              await learnApi.updateClass(classId, { archived: !data.class.archived });
              reload();
            }}
          >
            {data.class.archived ? "Reopen class" : "Close class"}
          </button>
          <button
            className="lx-btn ghost danger"
            onClick={async () => {
              if (await dialogs.confirm("Delete class", `Delete "${data.class.name}" and everyone's progress in it? Students' databases are kept. This can't be undone.`, { okLabel: "Delete" })) {
                await learnApi.deleteClass(classId);
                onDeleted();
              }
            }}
          >
            Delete class
          </button>
        </div>
        <p className="muted small">Closing hides the class from students and stops new joins, keeping everything for your records.</p>
      </section>
      {isAdmin && <TeacherAdmin />}
    </div>
  );
}

function TeacherAdmin() {
  const [list, setList] = useState<Awaited<ReturnType<typeof learnApi.teachers>> | null>(null);
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const load = () => learnApi.teachers().then(setList, (e) => setError((e as Error).message));
  useEffect(() => {
    void load();
  }, []);
  return (
    <section className="lx-panel">
      <h3>Teachers (site admin)</h3>
      <p className="muted small">
        Admins can always create classes. So can these people
        {list?.fromSettings.length ? <>, and anyone matching TEACHER_EMAILS ({list.fromSettings.join(", ")})</> : null}.
      </p>
      <ul className="lx-teacher-list">
        {list?.teachers.map((t) => (
          <li key={t.id}>
            {t.name} <span className="muted">{t.email}</span>{" "}
            <button className="lx-link small danger" onClick={async () => (await learnApi.removeTeacher(t.id), load())}>
              Remove
            </button>
          </li>
        ))}
      </ul>
      <form
        className="lx-row"
        onSubmit={async (e) => {
          e.preventDefault();
          setError(null);
          try {
            await learnApi.addTeacher(email);
            setEmail("");
            void load();
          } catch (err) {
            setError((err as Error).message);
          }
        }}
      >
        <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="teacher@school.edu" aria-label="Teacher's email" />
        <button className="lx-btn ghost" disabled={!email}>
          Add teacher
        </button>
      </form>
      {error && <p className="error-text">{error}</p>}
    </section>
  );
}

function LessonPreview({ lesson, onClose }: { lesson: Lesson; onClose: () => void }) {
  return (
    <div className="lx-modal-back" role="dialog" aria-modal="true" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="lx-modal wide">
        <div className="lx-modal-title">
          {lesson.emoji} {lesson.title}
          <span className="spacer" />
          <button className="lx-icon" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>
        <div className="lx-preview">
          <p className="muted">{lesson.summary}</p>
          {lesson.story && <p className="lx-story-text">{lesson.story}</p>}
          {lesson.steps.length > 0 && (
            <>
              <h4>Steps</h4>
              <ol>
                {lesson.steps.map((s) => (
                  <li key={s.id}>
                    <strong>{s.title}</strong> {s.levels && <span className="lx-bonus">Challenge only</span>}
                    <div>{s.goal}</div>
                    {s.how.length > 0 && <div className="muted small">Starter clicks: {s.how.join(" ")}</div>}
                    <div className="muted small">Hint: {s.hint}</div>
                  </li>
                ))}
              </ol>
            </>
          )}
          {lesson.quiz.length > 0 && (
            <>
              <h4>Quiz</h4>
              <ol>
                {lesson.quiz.map((q) => (
                  <li key={q.id}>
                    <strong>{q.prompt}</strong> <span className="muted small">({q.concept})</span>
                    <ul>
                      {q.options.map((o, i) => (
                        <li key={i} className={i === q.answer ? "lx-right" : ""}>
                          {o}
                          {i === q.answer ? " ✓" : q.misconceptions?.[i] ? <span className="muted small"> · {q.misconceptions[i]}</span> : null}
                        </li>
                      ))}
                    </ul>
                  </li>
                ))}
              </ol>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
