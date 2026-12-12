/**
 * Learn: guided Access lessons inside the app, with classes, teachers and progress.
 *
 * Everything a lesson is (its steps, what each step checks, its quiz) is plain data here, so the
 * browser (the Coach panel, ticking steps off live) and the server (re-checking the saved database
 * before it records a step, and grading quizzes) work from exactly the same definitions.
 */
import { z } from "zod";
import type { FieldType } from "../model.js";

/** How much help students get. Teachers pick one for the class and can override it per student. */
export const DIFFICULTIES = ["starter", "core", "challenge"] as const;
export type Difficulty = (typeof DIFFICULTIES)[number];
export const DIFFICULTY_LABELS: Record<Difficulty, string> = {
  starter: "Starter: step-by-step clicks shown",
  core: "Core: goals, with \"show me how\" on request",
  challenge: "Challenge: goals only, plus bonus steps",
};
export const DIFFICULTY_SHORT: Record<Difficulty, string> = { starter: "Starter", core: "Core", challenge: "Challenge" };

/** Something the student did in the app's interface (the workspace reports these while a lesson is open). */
export type UiEvent =
  | { type: "ribbonTab"; tab: string }
  | { type: "command"; label: string }
  | { type: "view"; kind: string; view: string; name?: string }
  | { type: "backstage" }
  | { type: "navPane"; collapsed: boolean };

export const uiEventSchema = z.union([
  z.object({ type: z.literal("ribbonTab"), tab: z.string().max(40) }),
  z.object({ type: z.literal("command"), label: z.string().max(80) }),
  z.object({ type: z.literal("view"), kind: z.string().max(40), view: z.string().max(40), name: z.string().max(80).optional() }),
  z.object({ type: z.literal("backstage") }),
  z.object({ type: z.literal("navPane"), collapsed: z.boolean() }),
]);

type Value = string | number | boolean;

/**
 * What a step checks. "ui" checks look at what the student clicked (reported by the browser);
 * every other kind looks at the database itself, so the server can verify it from the saved copy.
 */
export type Check =
  | { kind: "ui"; event: Partial<Record<string, Value>> & { type: UiEvent["type"] }; label?: string }
  | { kind: "table"; table: string }
  | {
      kind: "field";
      table: string;
      field: string;
      type?: FieldType;
      primaryKey?: boolean;
      required?: boolean;
      /** Short Text field size, exactly. */
      size?: number;
      defaultValue?: string;
    }
  /** Records in a table: how many in all, or how many match `where` (field name → value). */
  | { kind: "rows"; table: string; where?: Record<string, Value>; /** Fields that must not be empty. */ filled?: string[]; min?: number; max?: number }
  | { kind: "relationship"; from: string; fromField: string; to: string; toField: string; enforce?: boolean; cascadeUpdate?: boolean }
  | {
      kind: "query";
      /** Saved under this name (any query when unset). */
      name?: string;
      tables?: string[];
      /** Shown in the results. */
      fields?: string[];
      /** A criteria cell (or the SQL's WHERE) on `field` matching `pattern` (a case-insensitive regular expression). */
      criteria?: { field: string; pattern: string; label: string }[];
      sort?: { field: string; dir: "ASC" | "DESC" };
    }
  | { kind: "form"; source?: string; titleIncludes?: string }
  | { kind: "report"; source?: string; groupBy?: string }
  | { kind: "all"; checks: Check[] };

export interface Step {
  id: string;
  title: string;
  /** What to achieve, in one or two sentences (all levels see this). */
  goal: string;
  /** The clicks, one per line (Starter shows them; Core on request; Challenge never). */
  how: string[];
  /** A nudge without giving the whole answer. */
  hint: string;
  check: Check;
  /** A short "why this matters" shown when the step is done. */
  why?: string;
  /** Only at these levels (bonus steps for Challenge). Unset = everyone. */
  levels?: Difficulty[];
}

export interface Question {
  id: string;
  /** The idea it tests, for the teacher's concept view (e.g. "Primary keys"). */
  concept: string;
  prompt: string;
  options: string[];
  answer: number;
  /** Shown after answering. */
  explain: string;
  /**
   * For wrong options: the misunderstanding that usually leads someone to pick it, written for the
   * teacher (shown in Discussion Insights as a talking point).
   */
  misconceptions?: Record<number, string>;
}

export type LessonKind = "guided" | "challenge" | "checkpoint";

export interface Lesson {
  id: string;
  unit: string;
  kind: LessonKind;
  title: string;
  emoji: string;
  summary: string;
  minutes: number;
  /** Shown at the top of the Coach panel. */
  story: string;
  /** Which version of the starter database a student gets for this lesson. */
  starter?: StarterStage;
  steps: Step[];
  quiz: Question[];
}

export interface Unit {
  id: string;
  title: string;
  emoji: string;
  blurb: string;
}

export type StarterStage = "basics" | "volunteers" | "adoptions" | "related" | "queries";

/** Class settings the teacher controls. */
export const classSettingsSchema = z.object({
  difficulty: z.enum(DIFFICULTIES),
  /** Lessons students see (ids). */
  lessons: z.array(z.string().max(40)).max(200),
  hints: z.boolean(),
  /** Lessons open one after another (the previous must be finished). */
  sequential: z.boolean(),
  /** Students may retake quizzes (the best score counts; the first attempt feeds Discussion Insights). */
  retakes: z.boolean(),
  /** Percent needed to pass a quiz. */
  passMark: z.number().int().min(0).max(100),
  /** Show a class leaderboard (first names and XP) to students. */
  leaderboard: z.boolean(),
});
export type ClassSettings = z.infer<typeof classSettingsSchema>;
