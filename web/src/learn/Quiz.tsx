import { useState } from "react";
import type { Lesson } from "../../../shared/learn/types";
import type { QuizResult, StudentView } from "../../../shared/learn/api";
import { learnApi } from "./learnApi";
import { FEELINGS, Ring } from "./ui";

const CONFIDENCE = [
  { v: 1, label: "Just guessing" },
  { v: 2, label: "Fairly sure" },
  { v: 3, label: "Certain" },
];

/**
 * "Check your understanding": one question at a time, with how sure the student is (which tells
 * the teacher a confident misconception from a lucky guess). Graded on the server.
 */
export function QuizRunner(props: {
  classId: string;
  lesson: Lesson;
  view: StudentView;
  onGraded: (r: QuizResult) => void;
  onClose?: () => void;
  compact?: boolean;
}) {
  const { lesson } = props;
  const [i, setI] = useState(0);
  const [answers, setAnswers] = useState<Record<string, { choice: number; confidence?: number }>>({});
  const [result, setResult] = useState<QuizResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const prior = props.view.lessons.find((l) => l.id === lesson.id)?.progress;
  const canRetake = props.view.settings.retakes || !prior?.quizAttempts;

  if (!canRetake && !result) {
    return (
      <div className="lx-quiz">
        <h3>Check your understanding</h3>
        <p>
          You scored <strong>{prior?.quizBest}%</strong> on this quiz. Your teacher has retakes turned off.
        </p>
        {props.onClose && <button className="lx-btn" onClick={props.onClose}>Back</button>}
      </div>
    );
  }

  if (result) return <QuizReview {...props} result={result} answers={answers} onRetake={canRetakeAfter(props.view, result) ? () => (setResult(null), setAnswers({}), setI(0)) : undefined} />;

  const q = lesson.quiz[i];
  const a = answers[q.id];
  const last = i === lesson.quiz.length - 1;
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await learnApi.quiz(
        props.classId,
        lesson.id,
        lesson.quiz.map((x) => ({ questionId: x.id, choice: answers[x.id].choice, ...(answers[x.id].confidence ? { confidence: answers[x.id].confidence } : {}) })),
      );
      setResult(r);
      props.onGraded(r);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={`lx-quiz ${props.compact ? "compact" : ""}`}>
      <div className="lx-quiz-top">
        <span className="lx-quiz-count">
          Question {i + 1} of {lesson.quiz.length}
        </span>
        <div className="lx-dots" aria-hidden="true">
          {lesson.quiz.map((x, n) => (
            <i key={x.id} className={n === i ? "on" : answers[x.id] ? "done" : ""} />
          ))}
        </div>
      </div>
      <h3 className="lx-quiz-q">{q.prompt}</h3>
      <div className="lx-options" role="radiogroup" aria-label="Answers">
        {q.options.map((o, n) => (
          <button
            key={n}
            role="radio"
            aria-checked={a?.choice === n}
            className={`lx-option ${a?.choice === n ? "picked" : ""}`}
            onClick={() => setAnswers((s) => ({ ...s, [q.id]: { ...s[q.id], choice: n } }))}
          >
            <span className="lx-option-letter">{String.fromCharCode(65 + n)}</span>
            {o}
          </button>
        ))}
      </div>
      {a && (
        <div className="lx-confidence">
          <span>How sure are you?</span>
          {CONFIDENCE.map((c) => (
            <button key={c.v} className={a.confidence === c.v ? "on" : ""} onClick={() => setAnswers((s) => ({ ...s, [q.id]: { ...s[q.id], confidence: c.v } }))}>
              {c.label}
            </button>
          ))}
        </div>
      )}
      {error && <p className="error-text">{error}</p>}
      <div className="lx-quiz-nav">
        {i > 0 && (
          <button className="lx-btn ghost" onClick={() => setI(i - 1)}>
            ← Back
          </button>
        )}
        <span className="spacer" />
        {props.onClose && (
          <button className="lx-btn ghost" onClick={props.onClose}>
            Later
          </button>
        )}
        {last ? (
          <button className="lx-btn primary" disabled={busy || lesson.quiz.some((x) => answers[x.id] === undefined)} onClick={submit}>
            {busy ? "Checking…" : "Submit answers"}
          </button>
        ) : (
          <button className="lx-btn primary" disabled={!a} onClick={() => setI(i + 1)}>
            Next →
          </button>
        )}
      </div>
    </div>
  );
}

const canRetakeAfter = (view: StudentView, r: QuizResult) => view.settings.retakes && r.score < 100;

function QuizReview(props: {
  classId: string;
  lesson: Lesson;
  view: StudentView;
  result: QuizResult;
  answers: Record<string, { choice: number; confidence?: number }>;
  onRetake?: () => void;
  onClose?: () => void;
  compact?: boolean;
}) {
  const { result, lesson } = props;
  const message = result.score === 100 ? "Perfect score! 💯" : result.passed ? "Nice work! You passed. 🎉" : "Not quite yet. Read the explanations and try again. 💪";
  return (
    <div className={`lx-quiz ${props.compact ? "compact" : ""}`}>
      <div className="lx-quiz-result">
        <Ring pct={result.score} size={props.compact ? 64 : 84} />
        <div>
          <h3>{message}</h3>
          <p className="muted">
            {result.results.filter((r) => r.correct).length} of {result.results.length} correct
            {result.attempt > 1 ? ` · attempt ${result.attempt}` : ""} · pass mark {props.view.settings.passMark}%
          </p>
        </div>
      </div>
      <ol className="lx-review">
        {lesson.quiz.map((q) => {
          const r = result.results.find((x) => x.questionId === q.id)!;
          return (
            <li key={q.id} className={r.correct ? "right" : "wrong"}>
              <div className="lx-review-q">
                <span aria-hidden="true">{r.correct ? "✅" : "❌"}</span> {q.prompt}
              </div>
              {!r.correct && (
                <div className="lx-review-a">
                  You answered: <s>{q.options[r.choice]}</s>
                </div>
              )}
              <div className="lx-review-a">
                Answer: <strong>{q.options[q.answer]}</strong>
              </div>
              <div className="lx-review-why">{q.explain}</div>
            </li>
          );
        })}
      </ol>
      <div className="lx-quiz-nav">
        {props.onRetake && (
          <button className="lx-btn ghost" onClick={props.onRetake}>
            ↻ Try again
          </button>
        )}
        <span className="spacer" />
        {props.onClose && (
          <button className="lx-btn primary" onClick={props.onClose}>
            Continue
          </button>
        )}
      </div>
    </div>
  );
}

/** "How did that go?": a feeling and what's still fuzzy, for the teacher's planning. */
export function Reflection(props: { classId: string; lessonId: string; onDone: () => void; compact?: boolean }) {
  const [feeling, setFeeling] = useState<number | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = async () => {
    if (!feeling) return;
    setBusy(true);
    try {
      await learnApi.reflect(props.classId, props.lessonId, feeling, text);
      props.onDone();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <div className={`lx-reflect ${props.compact ? "compact" : ""}`}>
      <h3>How did this lesson feel?</h3>
      <div className="lx-feelings" role="radiogroup" aria-label="How it felt">
        {FEELINGS.map((f) => (
          <button key={f.v} role="radio" aria-checked={feeling === f.v} className={feeling === f.v ? "on" : ""} onClick={() => setFeeling(f.v)}>
            <span className="lx-feel-emoji">{f.emoji}</span>
            <span>{f.label}</span>
          </button>
        ))}
      </div>
      <label className="lx-label">
        What's still confusing or fuzzy? <span className="muted">(optional, only your teacher sees this)</span>
        <textarea value={text} maxLength={600} rows={3} onChange={(e) => setText(e.target.value)} placeholder="e.g. I'm not sure when to use Number vs Short Text" />
      </label>
      {error && <p className="error-text">{error}</p>}
      <div className="lx-quiz-nav">
        <button className="lx-btn ghost" onClick={props.onDone}>
          Skip
        </button>
        <span className="spacer" />
        <button className="lx-btn primary" disabled={!feeling || busy} onClick={send}>
          Send to my teacher
        </button>
      </div>
    </div>
  );
}
