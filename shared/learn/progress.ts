/** XP, levels and badges: worked out from stored progress (never stored themselves), so they can't drift. */
import { LESSON_BY_ID } from "./curriculum.js";
import type { Difficulty, Lesson, Step } from "./types.js";

export interface StepState {
  at: string;
  /** Hints (and "show me how") opened before finishing the step. */
  hints: number;
  /** Seconds since the previous step was finished (or the lesson started), capped at an hour. */
  secs?: number;
}

export interface LessonProgress {
  lessonId: string;
  projectId: string | null;
  steps: Record<string, StepState>;
  /** Hints opened on steps that aren't finished yet are counted here too. */
  hintsUsed: number;
  /** Best quiz score (0-100), first attempt's score, and how many attempts. */
  quizBest: number | null;
  quizFirst: number | null;
  quizAttempts: number;
  startedAt: string;
  completedAt: string | null;
  /** Last time anything happened in this lesson. */
  updatedAt: string;
}

/** The steps a student at this level does (bonus steps only at Challenge). */
export function stepsFor(lesson: Lesson, difficulty: Difficulty): Step[] {
  return lesson.steps.filter((s) => !s.levels || s.levels.includes(difficulty));
}

/** Steps done and the quiz taken. */
export function isLessonComplete(lesson: Lesson, p: LessonProgress | undefined, difficulty: Difficulty): boolean {
  if (!p) return false;
  const stepsDone = stepsFor(lesson, difficulty).every((s) => p.steps[s.id]);
  const quizDone = lesson.quiz.length === 0 || p.quizAttempts > 0;
  return stepsDone && quizDone;
}

export const LEVELS: { xp: number; title: string; emoji: string }[] = [
  { xp: 0, title: "Data Rookie", emoji: "🐣" },
  { xp: 100, title: "Table Tinkerer", emoji: "🔧" },
  { xp: 250, title: "Field Agent", emoji: "🕶️" },
  { xp: 450, title: "Key Keeper", emoji: "🔑" },
  { xp: 700, title: "Query Quester", emoji: "🔎" },
  { xp: 1000, title: "Relationship Wrangler", emoji: "🤠" },
  { xp: 1350, title: "Report Ranger", emoji: "📊" },
  { xp: 1750, title: "Access Ace", emoji: "🏆" },
];

export function levelFor(xp: number) {
  let i = 0;
  while (i + 1 < LEVELS.length && xp >= LEVELS[i + 1].xp) i++;
  const next = LEVELS[i + 1];
  return { index: i + 1, ...LEVELS[i], next: next ?? null, toNext: next ? next.xp - xp : 0, progress: next ? (xp - LEVELS[i].xp) / (next.xp - LEVELS[i].xp) : 1 };
}

export const XP = { step: 10, stepWithHints: 6, lesson: 25, challenge: 50, checkpoint: 20, perQuestion: 5, perfectQuiz: 15 } as const;

export function lessonXp(lesson: Lesson, p: LessonProgress | undefined, difficulty: Difficulty): number {
  if (!p) return 0;
  let xp = 0;
  for (const s of stepsFor(lesson, difficulty)) {
    const st = p.steps[s.id];
    if (st) xp += st.hints > 0 ? XP.stepWithHints : XP.step;
  }
  if (p.quizBest !== null) {
    xp += Math.round((p.quizBest / 100) * lesson.quiz.length) * XP.perQuestion;
    if (p.quizBest === 100) xp += XP.perfectQuiz;
  }
  if (isLessonComplete(lesson, p, difficulty)) xp += lesson.kind === "challenge" ? XP.challenge : lesson.kind === "checkpoint" ? XP.checkpoint : XP.lesson;
  return xp;
}

export interface Badge {
  id: string;
  emoji: string;
  title: string;
  description: string;
}

export const BADGES: Badge[] = [
  { id: "first-step", emoji: "👣", title: "First Steps", description: "Finish your first step" },
  { id: "tidy", emoji: "🧹", title: "Neat Freak", description: "Finish Tidy Up the Records" },
  { id: "architect", emoji: "🧱", title: "Architect", description: "Design your first table" },
  { id: "connector", emoji: "🔗", title: "Connector", description: "Finish Connect the Adoptions" },
  { id: "detective", emoji: "🔎", title: "Detective", description: "Build your first query" },
  { id: "presenter", emoji: "📊", title: "Presenter", description: "Finish A Report for the Board" },
  { id: "perfect", emoji: "💯", title: "Perfect Score", description: "Get 100% on any quiz" },
  { id: "owl", emoji: "🦉", title: "Wise Owl", description: "Finish a project without any hints" },
  { id: "challenger", emoji: "🏆", title: "Challenger", description: "Finish a challenge project" },
  { id: "streak3", emoji: "🔥", title: "On Fire", description: "Learn on 3 days in a row" },
  { id: "halfway", emoji: "✨", title: "Halfway There", description: "Finish half of your lessons" },
  { id: "graduate", emoji: "🎓", title: "Graduate", description: "Finish every assigned lesson" },
];

const LESSON_BADGES: Record<string, string> = { "l2-datasheet": "tidy", "l3-design": "architect", "l5-relationships": "connector", "l6-first-query": "detective", "l9-reports": "presenter" };

export function earnedBadges(progress: LessonProgress[], assigned: string[], difficulty: Difficulty, streak: number): string[] {
  const out = new Set<string>();
  const done = progress.filter((p) => {
    const l = LESSON_BY_ID.get(p.lessonId);
    return l && isLessonComplete(l, p, difficulty);
  });
  if (progress.some((p) => Object.keys(p.steps).length > 0)) out.add("first-step");
  for (const p of done) {
    const l = LESSON_BY_ID.get(p.lessonId)!;
    if (LESSON_BADGES[l.id]) out.add(LESSON_BADGES[l.id]);
    if (l.kind === "challenge") out.add("challenger");
    if (l.kind !== "checkpoint" && p.hintsUsed === 0) out.add("owl");
  }
  if (progress.some((p) => p.quizBest === 100)) out.add("perfect");
  if (streak >= 3) out.add("streak3");
  const assignedDone = done.filter((p) => assigned.includes(p.lessonId)).length;
  if (assigned.length && assignedDone * 2 >= assigned.length) out.add("halfway");
  if (assigned.length && assignedDone === assigned.length) out.add("graduate");
  return BADGES.filter((b) => out.has(b.id)).map((b) => b.id);
}

/** Days in a row, ending today or yesterday, from a list of YYYY-MM-DD days. */
export function streakFrom(days: string[], today: string): number {
  const set = new Set(days);
  const d = new Date(`${today}T00:00:00Z`);
  if (!set.has(today)) d.setUTCDate(d.getUTCDate() - 1);
  let n = 0;
  while (set.has(d.toISOString().slice(0, 10))) {
    n++;
    d.setUTCDate(d.getUTCDate() - 1);
  }
  return n;
}
