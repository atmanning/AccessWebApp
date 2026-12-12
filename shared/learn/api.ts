/** What the Learn API sends back (server/src/learn.ts) and the browser reads (web/src/learn). */
import type { ClassSettings, Difficulty } from "./types.js";
import type { LessonProgress } from "./progress.js";

export interface LearnHome {
  teacher: boolean;
  admin: boolean;
  teaching: { id: string; name: string; code: string; students: number; archived: boolean; createdAt: string }[];
  enrolled: { id: string; name: string; teacherName: string }[];
}

export type LessonStatus = "locked" | "available" | "started" | "complete";

export interface StudentLesson {
  id: string;
  status: LessonStatus;
  stepsDone: number;
  stepsTotal: number;
  xp: number;
  progress: LessonProgress | null;
  reflected: boolean;
}

export interface StudentView {
  class: { id: string; name: string; teacherName: string };
  settings: ClassSettings;
  difficulty: Difficulty;
  lessons: StudentLesson[];
  xp: number;
  badges: string[];
  streak: number;
  leaderboard?: { name: string; xp: number; you: boolean }[];
}

export interface QuizResult {
  score: number;
  passed: boolean;
  attempt: number;
  results: { questionId: string; choice: number; correct: boolean; answer: number }[];
  view: StudentView;
}

export interface DashboardStudent {
  id: string;
  name: string;
  email: string;
  difficulty: Difficulty | null;
  effective: Difficulty;
  joinedAt: string;
  lastActive: string | null;
  xp: number;
  badges: string[];
  streak: number;
  progress: Record<string, LessonProgress>;
}

export interface DashboardQuestion {
  questionId: string;
  lessonId: string;
  /** First attempts only: students' first thoughts are the most useful for discussion. */
  answered: number;
  correct: number;
  choices: number[];
  /** Wrong answers given with "certain" confidence: likely misconceptions rather than guesses. */
  confidentWrong: number;
  guessedRight: number;
  /** Who answered wrong on their first try (names), for small-group follow-up. */
  wrongBy: string[];
}

export interface Dashboard {
  class: { id: string; name: string; code: string; settings: ClassSettings; archived: boolean; createdAt: string };
  students: DashboardStudent[];
  questions: DashboardQuestion[];
  reflections: { studentId: string; name: string; lessonId: string; feeling: number; text: string; at: string }[];
}
