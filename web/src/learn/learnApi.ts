import { call } from "../api";
import type { ClassSettings, Difficulty, UiEvent } from "../../../shared/learn/types";
import type { Dashboard, LearnHome, QuizResult, StudentView } from "../../../shared/learn/api";

const base = "/api/learn";
const c = (id: string) => `${base}/classes/${encodeURIComponent(id)}`;
const l = (id: string, lesson: string) => `${c(id)}/lessons/${encodeURIComponent(lesson)}`;

export const learnApi = {
  home: () => call<LearnHome>("GET", `${base}/home`),
  join: (code: string) => call<{ classId: string; name: string }>("POST", `${base}/join`, { code }),
  me: (id: string) => call<StudentView>("GET", `${c(id)}/me`),
  start: (id: string, lesson: string) => call<{ projectId: string | null; view: StudentView }>("POST", `${l(id, lesson)}/start`, {}),
  hint: (id: string, lesson: string, stepId: string) => call<{ ok: true }>("POST", `${l(id, lesson)}/hint`, { stepId }),
  step: (id: string, lesson: string, stepId: string, events: UiEvent[]) => call<{ view: StudentView }>("POST", `${l(id, lesson)}/steps`, { stepId, events }),
  quiz: (id: string, lesson: string, answers: { questionId: string; choice: number; confidence?: number }[]) => call<QuizResult>("POST", `${l(id, lesson)}/quiz`, { answers }),
  reflect: (id: string, lesson: string, feeling: number, text: string) => call<{ ok: true }>("POST", `${l(id, lesson)}/reflection`, { feeling, text }),
  // Teachers
  createClass: (name: string) => call<{ id: string; code: string }>("POST", `${base}/classes`, { name }),
  dashboard: (id: string) => call<Dashboard>("GET", `${c(id)}/dashboard`),
  updateClass: (id: string, body: { name?: string; settings?: ClassSettings; archived?: boolean }) => call<{ ok: true }>("PUT", c(id), body),
  newCode: (id: string) => call<{ code: string }>("POST", `${c(id)}/code`, {}),
  deleteClass: (id: string) => call<{ ok: true }>("DELETE", c(id)),
  setDifficulty: (id: string, user: string, difficulty: Difficulty | null) => call<{ ok: true }>("PUT", `${c(id)}/students/${encodeURIComponent(user)}`, { difficulty }),
  removeStudent: (id: string, user: string) => call<{ ok: true }>("DELETE", `${c(id)}/students/${encodeURIComponent(user)}`),
  resetLesson: (id: string, user: string, lessonId: string) => call<{ ok: true }>("POST", `${c(id)}/students/${encodeURIComponent(user)}/reset`, { lessonId }),
  exportUrl: (id: string) => `${c(id)}/export.csv`,
  teachers: () => call<{ teachers: { id: string; name: string; email: string; granted_at: string }[]; fromSettings: string[] }>("GET", `${base}/teachers`),
  addTeacher: (email: string) => call<{ ok: true }>("POST", `${base}/teachers`, { email }),
  removeTeacher: (user: string) => call<{ ok: true }>("DELETE", `${base}/teachers/${encodeURIComponent(user)}`),
};
