import { useEffect, useMemo, useRef, useState } from "react";
import "./learn.css";
import type { UiEvent } from "../../../shared/learn/types";
import type { StudentView } from "../../../shared/learn/api";
import { LESSON_BY_ID } from "../../../shared/learn/curriculum";
import { docPart, evaluateCheck } from "../../../shared/learn/checks";
import { stepsFor } from "../../../shared/learn/progress";
import type { SidePanelContext } from "../workspace/Workspace";
import { ApiError } from "../api";
import { learnApi } from "./learnApi";
import { onUi } from "./events";
import { QuizRunner, Reflection } from "./Quiz";
import { useRewards, XpBar } from "./ui";

const storeKey = (classId: string, lessonId: string) => `learn-events:${classId}:${lessonId}`;

function loadEvents(classId: string, lessonId: string): UiEvent[] {
  try {
    return JSON.parse(sessionStorage.getItem(storeKey(classId, lessonId)) ?? "[]") as UiEvent[];
  } catch {
    return [];
  }
}

/**
 * The lesson beside the database: the story, the current step (ticked off automatically as soon
 * as it's done and saved), hints, then the quiz and a reflection for the teacher.
 */
export function CoachPanel(props: { classId: string; lessonId: string; ctx: SidePanelContext; onExit: () => void }) {
  const { classId, lessonId, ctx } = props;
  const lesson = LESSON_BY_ID.get(lessonId);
  const [view, setView] = useState<StudentView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState(() => window.matchMedia?.("(max-width: 760px)").matches ?? false);
  const [events, setEvents] = useState<UiEvent[]>(() => loadEvents(classId, lessonId));
  const [revealed, setRevealed] = useState<Record<string, { hint?: boolean; how?: boolean }>>({});
  const [feedback, setFeedback] = useState<string | null>(null);
  const [phase, setPhase] = useState<"steps" | "quiz" | "reflect" | "done">("steps");
  const [justDone, setJustDone] = useState<string | null>(null);
  const [storyOpen, setStoryOpen] = useState(true);
  const rewards = useRewards();
  const submitting = useRef(false);
  const failed = useRef<{ step: string; doc: unknown; events: number; saves: number } | null>(null);
  // Counts finished saves: a step the server said wasn't done yet is tried again after the next save
  // (it may have been checked a moment before the latest change reached the server).
  const saves = useRef(0);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (ctx.saveState === "saved") saves.current++;
  }, [ctx.saveState]);

  useEffect(() => {
    learnApi.me(classId).then(setView, (e) => setError((e as Error).message));
  }, [classId]);

  // Record what the student clicks while the lesson is open (kept for this browser tab).
  useEffect(
    () =>
      onUi((e) =>
        setEvents((list) => {
          const key = JSON.stringify(e);
          if (list.some((x) => JSON.stringify(x) === key)) return list;
          const next = [...list, e].slice(-300);
          try {
            sessionStorage.setItem(storeKey(classId, lessonId), JSON.stringify(next));
          } catch {
            /* storage full or blocked: the events still count for now */
          }
          return next;
        }),
      ),
    [classId, lessonId],
  );

  const mine = view?.lessons.find((l) => l.id === lessonId);
  const progress = mine?.progress ?? null;
  const steps = useMemo(() => (lesson && view ? stepsFor(lesson, view.difficulty) : []), [lesson, view]);
  const done = progress?.steps ?? {};
  const current = steps.find((s) => !done[s.id]);
  const local = current ? evaluateCheck(current.check, ctx.doc, events) : null;
  const allDone = !!view && steps.length > 0 && !current;

  // After the steps: the quiz (if not taken yet), then the reflection.
  useEffect(() => {
    if (!view || !lesson || phase !== "steps" || !allDone) return;
    if (!progress?.quizAttempts && lesson.quiz.length) setPhase("quiz");
  }, [allDone]); // eslint-disable-line react-hooks/exhaustive-deps

  // A step that looks done here is sent to the server, which checks the saved database too.
  useEffect(() => {
    if (!view || !current || !local?.ok || submitting.current) return;
    const needsSave = !!docPart(current.check);
    if (needsSave && ctx.saveState !== "saved") {
      if (ctx.saveState === "pending") ctx.save();
      return;
    }
    const f = failed.current;
    if (f && f.step === current.id && f.doc === ctx.doc && f.events === events.length && f.saves === saves.current) return;
    submitting.current = true;
    const before = view;
    const savesAtStart = saves.current;
    learnApi
      .step(classId, lessonId, current.id, events)
      .then((r) => {
        failed.current = null;
        setFeedback(null);
        setJustDone(current.id);
        setView(r.view);
        const finished = stepsFor(lesson!, r.view.difficulty).every((s) => r.view.lessons.find((l) => l.id === lessonId)?.progress?.steps[s.id]);
        rewards.celebrate(before, r.view, finished);
      })
      .catch((e: ApiError) => {
        failed.current = { step: current.id, doc: ctx.doc, events: events.length, saves: savesAtStart };
        if (e.body?.code !== "not-yet") setError(e.message);
      })
      .finally(() => {
        submitting.current = false;
        setTries((n) => n + 1);
      });
  }, [view, current?.id, local?.ok, ctx.saveState, ctx.doc, events.length, tries]); // eslint-disable-line react-hooks/exhaustive-deps

  const reveal = (stepId: string, what: "hint" | "how") => {
    if (revealed[stepId]?.[what]) return;
    setRevealed((r) => ({ ...r, [stepId]: { ...r[stepId], [what]: true } }));
    learnApi.hint(classId, lessonId, stepId).catch(() => undefined);
  };

  if (!lesson) return null;
  if (collapsed) {
    return (
      <aside className="lx-coach collapsed">
        <button className="lx-coach-tab" onClick={() => setCollapsed(false)} title="Show the lesson">
          <span aria-hidden="true">🎓</span>
          <span className="lx-coach-tab-text">
            Coach{view && steps.length ? ` · ${steps.filter((s) => done[s.id]).length}/${steps.length}` : ""}
          </span>
        </button>
        {rewards.ui}
      </aside>
    );
  }

  const difficulty = view?.difficulty ?? "core";
  const doneCount = steps.filter((s) => done[s.id]).length;

  return (
    <aside className="lx-coach" aria-label="Lesson coach">
      <header className="lx-coach-head">
        <button className="lx-link" onClick={props.onExit} title="Back to your lessons">
          ← Lessons
        </button>
        <span className="spacer" />
        <button className="lx-icon" onClick={() => setCollapsed(true)} title="Hide the coach" aria-label="Hide the coach">
          »
        </button>
      </header>
      <div className="lx-coach-title">
        <span className="lx-coach-emoji" aria-hidden="true">{lesson.emoji}</span>
        <div>
          <h2>{lesson.title}</h2>
          <div className="lx-coach-meta">
            {lesson.kind === "challenge" ? "Challenge project" : "Guided project"} · {difficulty[0].toUpperCase() + difficulty.slice(1)} level
          </div>
        </div>
      </div>
      {view && <XpBar xp={view.xp} compact />}
      <div className="lx-steps-progress" aria-label={`${doneCount} of ${steps.length} steps done`}>
        {steps.map((s) => (
          <i key={s.id} className={done[s.id] ? "done" : s.id === current?.id ? "now" : ""} />
        ))}
      </div>
      {error && (
        <div className="lx-alert">
          {error}{" "}
          <button className="lx-link" onClick={() => setError(null)}>
            Dismiss
          </button>
        </div>
      )}
      <div className="lx-coach-body">
        {phase === "steps" && (
          <>
            {lesson.story && (
              <div className={`lx-story ${storyOpen ? "" : "closed"}`}>
                <button className="lx-story-toggle" onClick={() => setStoryOpen((o) => !o)} aria-expanded={storyOpen}>
                  📖 The story {storyOpen ? "▴" : "▾"}
                </button>
                {storyOpen && <p>{lesson.story}</p>}
              </div>
            )}
            <ol className="lx-steplist">
              {steps.map((s, n) => {
                const isDone = !!done[s.id];
                const isNow = s.id === current?.id;
                const bonus = !!s.levels;
                if (isDone) {
                  return (
                    <li key={s.id} className={`lx-step done ${justDone === s.id ? "pop" : ""}`}>
                      <details open={justDone === s.id && !!s.why}>
                        <summary>
                          <span className="lx-check" aria-hidden="true">✓</span> {s.title}
                        </summary>
                        {s.why && <p className="lx-why">💡 {s.why}</p>}
                      </details>
                    </li>
                  );
                }
                if (!isNow) {
                  return (
                    <li key={s.id} className="lx-step later">
                      <span className="lx-num">{n + 1}</span> {s.title}
                      {bonus && <span className="lx-bonus">Bonus</span>}
                    </li>
                  );
                }
                const showHow = s.how.length > 0 && (difficulty === "starter" || revealed[s.id]?.how);
                return (
                  <li key={s.id} className="lx-step now">
                    <div className="lx-step-title">
                      <span className="lx-num">{n + 1}</span> {s.title}
                      {bonus && <span className="lx-bonus">Bonus</span>}
                    </div>
                    <p className="lx-goal">{s.goal}</p>
                    {showHow && (
                      <ol className="lx-how">
                        {s.how.map((h, k) => (
                          <li key={k}>{h}</li>
                        ))}
                      </ol>
                    )}
                    {revealed[s.id]?.hint && <p className="lx-hint">💡 {s.hint}</p>}
                    <div className="lx-step-actions">
                      {difficulty === "core" && s.how.length > 0 && !revealed[s.id]?.how && (
                        <button className="lx-chip" onClick={() => reveal(s.id, "how")}>
                          👣 Show me how
                        </button>
                      )}
                      {view?.settings.hints && !revealed[s.id]?.hint && (
                        <button className="lx-chip" onClick={() => reveal(s.id, "hint")}>
                          💡 Hint
                        </button>
                      )}
                      <button
                        className="lx-chip check"
                        onClick={() => {
                          if (local?.ok) {
                            failed.current = null;
                            setFeedback(ctx.saveState === "saved" ? "Looks done! Checking…" : "Looks done! Saving and checking…");
                            ctx.save();
                          } else setFeedback(local?.message ?? "Not yet.");
                        }}
                      >
                        ✔ Check my work
                      </button>
                    </div>
                    {feedback && <p className="lx-feedback">{feedback}</p>}
                    <p className="lx-auto muted small">This step ticks itself off when you've done it.</p>
                  </li>
                );
              })}
            </ol>
            {allDone && (
              <div className="lx-finish">
                <div className="lx-finish-emoji" aria-hidden="true">🎉</div>
                <h3>Project complete!</h3>
                {lesson.quiz.length > 0 && !progress?.quizAttempts ? (
                  <button className="lx-btn primary" onClick={() => setPhase("quiz")}>
                    Check your understanding →
                  </button>
                ) : (
                  <>
                    {progress?.quizBest !== null && progress?.quizBest !== undefined && <p>Quiz score: {progress.quizBest}%</p>}
                    <div className="lx-finish-actions">
                      {lesson.quiz.length > 0 && view?.settings.retakes && (progress?.quizBest ?? 0) < 100 && (
                        <button className="lx-btn ghost" onClick={() => setPhase("quiz")}>
                          Retake quiz
                        </button>
                      )}
                      <button className="lx-btn primary" onClick={props.onExit}>
                        Back to lessons
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}
          </>
        )}
        {phase === "quiz" && view && (
          <QuizRunner
            compact
            classId={classId}
            lesson={lesson}
            view={view}
            onGraded={(r) => {
              rewards.celebrate(view, r.view, r.passed);
              setView(r.view);
            }}
            onClose={() => setPhase(mine?.reflected || !view.lessons.find((l) => l.id === lessonId)?.progress?.quizAttempts ? "steps" : "reflect")}
          />
        )}
        {phase === "reflect" && (
          <Reflection
            compact
            classId={classId}
            lessonId={lessonId}
            onDone={() => {
              setPhase("done");
              learnApi.me(classId).then(setView, () => undefined);
            }}
          />
        )}
        {phase === "done" && (
          <div className="lx-finish">
            <div className="lx-finish-emoji" aria-hidden="true">🏅</div>
            <h3>Lesson done. Great work!</h3>
            <p className="muted">Your database is saved in My databases if you want to keep exploring it.</p>
            <div className="lx-finish-actions">
              <button className="lx-btn ghost" onClick={() => setPhase("steps")}>
                Keep exploring
              </button>
              <button className="lx-btn primary" onClick={props.onExit}>
                Next lesson →
              </button>
            </div>
          </div>
        )}
      </div>
      {rewards.ui}
    </aside>
  );
}
