/**
 * Learn: classes, lesson progress, quizzes and the teacher's dashboard.
 *
 * Students do each lesson in a database of their own (a copy of the lesson's starter, shared
 * view-only with their teacher). Steps that check the database are re-checked here against the
 * saved copy before they count; steps about clicking around are reported by the browser.
 */
import { Router, type Request } from "express";
import crypto from "node:crypto";
import { z } from "zod";
import type { DB } from "./db.js";
import { requireUser } from "./auth.js";
import { httpError } from "./projects.js";
import type { ProjectDoc, UserInfo } from "../../shared/model.js";
import { classSettingsSchema, DIFFICULTIES, uiEventSchema, type ClassSettings, type Difficulty, type Lesson } from "../../shared/learn/types.js";
import { defaultLessonIds, LESSON_BY_ID, LESSONS, QUESTION_INDEX } from "../../shared/learn/curriculum.js";
import { buildStarter } from "../../shared/learn/starter.js";
import { evaluateCheck } from "../../shared/learn/checks.js";
import { earnedBadges, isLessonComplete, lessonXp, stepsFor, streakFrom, type LessonProgress, type StepState } from "../../shared/learn/progress.js";
import type { Dashboard, DashboardQuestion, DashboardStudent, LearnHome, QuizResult, StudentLesson, StudentView } from "../../shared/learn/api.js";

export interface LearnOptions {
  isAdmin: (u: UserInfo) => boolean;
  /** Who may create classes besides admins and people an admin named: emails, or "*@school.edu". */
  teacherEmails: string[];
}

interface ClassRow {
  id: string;
  teacher_id: string;
  name: string;
  join_code: string;
  settings: string;
  created_at: string;
  archived_at: string | null;
}

interface ProgressRow {
  class_id: string;
  user_id: string;
  lesson_id: string;
  project_id: string | null;
  steps: string;
  step_hints: string;
  hints: number;
  started_at: string;
  completed_at: string | null;
  updated_at: string;
}

const MAX_CLASSES = 50;
const MAX_PROJECTS_PER_USER = 200;

export function defaultSettings(): ClassSettings {
  return { difficulty: "core", lessons: defaultLessonIds(), hints: true, sequential: true, retakes: true, passMark: 70, leaderboard: false };
}

/** Readable join codes: no 0/O or 1/I/L. */
function newCode(): string {
  const chars = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  return Array.from(crypto.randomBytes(6), (b) => chars[b % chars.length]).join("");
}

const today = () => new Date().toISOString().slice(0, 10);

export function learnRouter(db: DB, opts: LearnOptions) {
  const router = Router();
  router.use(requireUser);

  const patterns = opts.teacherEmails.map((e) => e.trim().toLowerCase()).filter(Boolean);
  const granted = db.prepare("SELECT 1 FROM teachers WHERE user_id = ?");
  const isTeacher = (u: UserInfo) =>
    opts.isAdmin(u) ||
    !!granted.get(u.id) ||
    patterns.some((p) => (p.startsWith("*@") ? u.email.toLowerCase().endsWith(p.slice(1)) : u.email.toLowerCase() === p));

  const settingsOf = (row: ClassRow): ClassSettings => {
    const parsed = classSettingsSchema.safeParse(JSON.parse(row.settings));
    return parsed.success ? parsed.data : defaultSettings();
  };

  const loadClass = (id: string) => {
    const row = db.prepare("SELECT * FROM classes WHERE id = ?").get(id) as ClassRow | undefined;
    if (!row) throw httpError(404, "That class doesn't exist.");
    return row;
  };
  /** The class, for its teacher (or an admin). */
  const teacherClass = (req: Request) => {
    const row = loadClass(String(req.params.id));
    if (row.teacher_id !== req.user!.id && !opts.isAdmin(req.user!)) throw httpError(404, "That class doesn't exist.");
    return row;
  };
  /** The class and the student's membership. */
  const studentClass = (req: Request) => {
    const row = loadClass(String(req.params.id));
    const member = db.prepare("SELECT difficulty FROM class_members WHERE class_id = ? AND user_id = ?").get(row.id, req.user!.id) as
      | { difficulty: Difficulty | null }
      | undefined;
    if (!member) throw httpError(404, "You're not in that class. Ask your teacher for the class code.");
    if (row.archived_at) throw httpError(410, "Your teacher has closed this class.");
    const settings = settingsOf(row);
    return { row, settings, difficulty: member.difficulty ?? settings.difficulty };
  };

  const toProgress = (r: ProgressRow, attempts: { attempt: number; score: number }[]): LessonProgress => ({
    lessonId: r.lesson_id,
    projectId: r.project_id,
    steps: JSON.parse(r.steps) as Record<string, StepState>,
    hintsUsed: r.hints,
    quizBest: attempts.length ? Math.max(...attempts.map((a) => a.score)) : null,
    quizFirst: attempts.find((a) => a.attempt === 1)?.score ?? null,
    quizAttempts: attempts.length,
    startedAt: r.started_at,
    completedAt: r.completed_at,
    updatedAt: r.updated_at,
  });

  /** Every lesson's progress for some students in a class, by student. */
  const progressFor = (classId: string, userIds?: string[]) => {
    const rows = db.prepare("SELECT * FROM learn_progress WHERE class_id = ?").all(classId) as ProgressRow[];
    const attempts = db.prepare("SELECT user_id, lesson_id, attempt, score FROM learn_attempts WHERE class_id = ?").all(classId) as {
      user_id: string;
      lesson_id: string;
      attempt: number;
      score: number;
    }[];
    const out = new Map<string, Map<string, LessonProgress>>();
    const want = userIds ? new Set(userIds) : null;
    for (const r of rows) {
      if (want && !want.has(r.user_id)) continue;
      const a = attempts.filter((x) => x.user_id === r.user_id && x.lesson_id === r.lesson_id);
      if (!out.has(r.user_id)) out.set(r.user_id, new Map());
      out.get(r.user_id)!.set(r.lesson_id, toProgress(r, a));
    }
    return out;
  };

  const daysOf = (userId: string) => (db.prepare("SELECT day FROM learn_days WHERE user_id = ?").all(userId) as { day: string }[]).map((d) => d.day);
  const markDay = (userId: string) => db.prepare("INSERT OR IGNORE INTO learn_days (user_id, day) VALUES (?, ?)").run(userId, today());

  const totalXp = (progress: Map<string, LessonProgress> | undefined, difficulty: Difficulty) => {
    let xp = 0;
    for (const p of progress?.values() ?? []) {
      const l = LESSON_BY_ID.get(p.lessonId);
      if (l) xp += lessonXp(l, p, difficulty);
    }
    return xp;
  };

  const assignedLessons = (settings: ClassSettings) => LESSONS.filter((l) => settings.lessons.includes(l.id));

  const studentView = (row: ClassRow, settings: ClassSettings, difficulty: Difficulty, userId: string): StudentView => {
    const mine = progressFor(row.id, [userId]).get(userId) ?? new Map<string, LessonProgress>();
    const reflected = new Set(
      (db.prepare("SELECT lesson_id FROM learn_reflections WHERE class_id = ? AND user_id = ?").all(row.id, userId) as { lesson_id: string }[]).map((r) => r.lesson_id),
    );
    const lessons: StudentLesson[] = [];
    let prevDone = true;
    for (const l of assignedLessons(settings)) {
      const p = mine.get(l.id) ?? null;
      const complete = isLessonComplete(l, p ?? undefined, difficulty);
      const steps = stepsFor(l, difficulty);
      const status = complete ? "complete" : p ? "started" : settings.sequential && !prevDone ? "locked" : "available";
      lessons.push({
        id: l.id,
        status,
        stepsDone: p ? steps.filter((s) => p.steps[s.id]).length : 0,
        stepsTotal: steps.length,
        xp: lessonXp(l, p ?? undefined, difficulty),
        progress: p,
        reflected: reflected.has(l.id),
      });
      prevDone = complete;
    }
    const streak = streakFrom(daysOf(userId), today());
    const xp = lessons.reduce((n, l) => n + l.xp, 0);
    const teacher = db.prepare("SELECT name FROM users WHERE id = ?").get(row.teacher_id) as { name: string } | undefined;
    const view: StudentView = {
      class: { id: row.id, name: row.name, teacherName: teacher?.name ?? "" },
      settings,
      difficulty,
      lessons,
      xp,
      badges: earnedBadges([...mine.values()], settings.lessons, difficulty, streak),
      streak,
    };
    if (settings.leaderboard) {
      const members = db.prepare("SELECT u.id, u.name, m.difficulty FROM class_members m JOIN users u ON u.id = m.user_id WHERE m.class_id = ?").all(row.id) as {
        id: string;
        name: string;
        difficulty: Difficulty | null;
      }[];
      const all = progressFor(row.id);
      view.leaderboard = members
        .map((m) => ({ name: m.name.split(/\s+/)[0], xp: totalXp(all.get(m.id), m.difficulty ?? settings.difficulty), you: m.id === userId }))
        .sort((a, b) => b.xp - a.xp)
        .slice(0, 10);
    }
    return view;
  };

  const lessonOf = (settings: ClassSettings, id: string): Lesson => {
    const l = LESSON_BY_ID.get(id);
    if (!l || !settings.lessons.includes(id)) throw httpError(404, "That lesson isn't part of this class.");
    return l;
  };

  const loadProgress = (classId: string, userId: string, lessonId: string) =>
    db.prepare("SELECT * FROM learn_progress WHERE class_id = ? AND user_id = ? AND lesson_id = ?").get(classId, userId, lessonId) as ProgressRow | undefined;

  /** A lesson can be started when it's open (sequential classes: the previous one is finished). */
  const ensureOpen = (view: StudentView, lessonId: string) => {
    const l = view.lessons.find((x) => x.id === lessonId);
    if (!l) throw httpError(404, "That lesson isn't part of this class.");
    if (l.status === "locked") throw httpError(409, "Finish the lesson before this one first.");
  };

  // ---- Home ----------------------------------------------------------------------------

  router.get("/home", (req, res) => {
    const u = req.user!;
    const teaching = (db.prepare("SELECT * FROM classes WHERE teacher_id = ? ORDER BY archived_at IS NOT NULL, created_at DESC").all(u.id) as ClassRow[]).map((c) => ({
      id: c.id,
      name: c.name,
      code: c.join_code,
      students: (db.prepare("SELECT COUNT(*) AS n FROM class_members WHERE class_id = ?").get(c.id) as { n: number }).n,
      archived: !!c.archived_at,
      createdAt: c.created_at,
    }));
    const enrolled = db
      .prepare("SELECT c.id, c.name, t.name AS teacher_name FROM class_members m JOIN classes c ON c.id = m.class_id JOIN users t ON t.id = c.teacher_id WHERE m.user_id = ? AND c.archived_at IS NULL ORDER BY m.joined_at DESC")
      .all(u.id) as { id: string; name: string; teacher_name: string }[];
    const home: LearnHome = {
      teacher: isTeacher(u),
      admin: opts.isAdmin(u),
      teaching,
      enrolled: enrolled.map((e) => ({ id: e.id, name: e.name, teacherName: e.teacher_name })),
    };
    res.json(home);
  });

  router.post("/join", (req, res) => {
    const code = z.object({ code: z.string().trim().toUpperCase().min(4).max(12) }).parse(req.body).code.replace(/[^A-Z0-9]/g, "");
    const row = db.prepare("SELECT * FROM classes WHERE join_code = ? AND archived_at IS NULL").get(code) as ClassRow | undefined;
    if (!row) throw httpError(404, "No open class has that code. Check it with your teacher.");
    if (row.teacher_id === req.user!.id) throw httpError(400, "That's your own class. Students join it with this code.");
    db.prepare("INSERT OR IGNORE INTO class_members (class_id, user_id, joined_at) VALUES (?, ?, ?)").run(row.id, req.user!.id, new Date().toISOString());
    res.status(201).json({ classId: row.id, name: row.name });
  });

  // ---- Students ------------------------------------------------------------------------

  router.get("/classes/:id/me", (req, res) => {
    const { row, settings, difficulty } = studentClass(req);
    res.json(studentView(row, settings, difficulty, req.user!.id));
  });

  /** Opens a lesson: its database (made now, the first time) and the progress so far. */
  router.post("/classes/:id/lessons/:lesson/start", (req, res) => {
    const { row, settings, difficulty } = studentClass(req);
    const userId = req.user!.id;
    const lesson = lessonOf(settings, String(req.params.lesson));
    ensureOpen(studentView(row, settings, difficulty, userId), lesson.id);
    const now = new Date().toISOString();
    let p = loadProgress(row.id, userId, lesson.id);
    if (!p) {
      db.prepare("INSERT INTO learn_progress (class_id, user_id, lesson_id, started_at, updated_at) VALUES (?, ?, ?, ?, ?)").run(row.id, userId, lesson.id, now, now);
      p = loadProgress(row.id, userId, lesson.id)!;
    }
    let projectId = p.project_id;
    const exists = projectId && db.prepare("SELECT 1 FROM projects WHERE id = ? AND user_id = ?").get(projectId, userId);
    if (lesson.steps.length && !exists) {
      const count = (db.prepare("SELECT COUNT(*) AS n FROM projects WHERE user_id = ?").get(userId) as { n: number }).n;
      if (count >= MAX_PROJECTS_PER_USER) throw httpError(400, `You have ${MAX_PROJECTS_PER_USER} databases already. Delete one to make room for this lesson.`);
      projectId = crypto.randomUUID();
      const doc = buildStarter(lesson.starter ?? "basics");
      const name = `Learn - ${lesson.title}`.replace(/[.!`[\]]/g, "").slice(0, 64);
      db.transaction(() => {
        db.prepare("INSERT INTO projects (id, user_id, name, doc, revision, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)").run(projectId, userId, name, JSON.stringify(doc), now, now);
        // The teacher can open the student's work (view only) from the dashboard.
        db.prepare("INSERT OR IGNORE INTO project_shares (project_id, user_id, permission, created_at) VALUES (?, ?, 'view', ?)").run(projectId, row.teacher_id, now);
        db.prepare("UPDATE learn_progress SET project_id = ?, updated_at = ? WHERE class_id = ? AND user_id = ? AND lesson_id = ?").run(projectId, now, row.id, userId, lesson.id);
      })();
    }
    markDay(userId);
    res.json({ projectId, view: studentView(row, settings, difficulty, userId) });
  });

  /** A hint (or "show me how") was opened on a step. */
  router.post("/classes/:id/lessons/:lesson/hint", (req, res) => {
    const { row, settings } = studentClass(req);
    const lesson = lessonOf(settings, String(req.params.lesson));
    const { stepId } = z.object({ stepId: z.string().max(40) }).parse(req.body);
    if (!lesson.steps.some((s) => s.id === stepId)) throw httpError(404, "No such step.");
    const p = loadProgress(row.id, req.user!.id, lesson.id);
    if (!p) throw httpError(409, "Start the lesson first.");
    const hints = JSON.parse(p.step_hints) as Record<string, number>;
    hints[stepId] = (hints[stepId] ?? 0) + 1;
    db.prepare("UPDATE learn_progress SET step_hints = ?, hints = hints + 1, updated_at = ? WHERE class_id = ? AND user_id = ? AND lesson_id = ?").run(
      JSON.stringify(hints),
      new Date().toISOString(),
      row.id,
      req.user!.id,
      lesson.id,
    );
    res.json({ ok: true });
  });

  /** A step is done: checked against the student's saved database (and what they clicked). */
  router.post("/classes/:id/lessons/:lesson/steps", (req, res) => {
    const { row, settings, difficulty } = studentClass(req);
    const userId = req.user!.id;
    const lesson = lessonOf(settings, String(req.params.lesson));
    const body = z.object({ stepId: z.string().max(40), events: z.array(uiEventSchema).max(500).default([]) }).parse(req.body);
    const step = stepsFor(lesson, difficulty).find((s) => s.id === body.stepId);
    if (!step) throw httpError(404, "No such step in this lesson.");
    const p = loadProgress(row.id, userId, lesson.id);
    if (!p?.project_id) throw httpError(409, "Start the lesson first.");
    const project = db.prepare("SELECT doc FROM projects WHERE id = ? AND user_id = ?").get(p.project_id, userId) as { doc: string } | undefined;
    if (!project) throw httpError(409, "This lesson's database was deleted. Start the lesson again to get a fresh copy.");
    const result = evaluateCheck(step.check, JSON.parse(project.doc) as ProjectDoc, body.events);
    if (!result.ok) {
      res.status(409).json({ error: result.message ?? "Not done yet.", code: "not-yet" });
      return;
    }
    const steps = JSON.parse(p.steps) as Record<string, StepState>;
    if (!steps[step.id]) {
      const hints = (JSON.parse(p.step_hints) as Record<string, number>)[step.id] ?? 0;
      // Time on the step: since the last step was finished (or the lesson started), capped at an hour.
      const last = Object.values(steps).reduce((m, s) => (s.at > m ? s.at : m), p.started_at);
      const secs = Math.min(3600, Math.max(0, Math.round((Date.now() - Date.parse(last)) / 1000)));
      steps[step.id] = { at: new Date().toISOString(), hints, secs };
      const now = new Date().toISOString();
      db.prepare("UPDATE learn_progress SET steps = ?, updated_at = ? WHERE class_id = ? AND user_id = ? AND lesson_id = ?").run(JSON.stringify(steps), now, row.id, userId, lesson.id);
      completeIfDone(row.id, userId, lesson, difficulty);
    }
    markDay(userId);
    res.json({ view: studentView(row, settings, difficulty, userId) });
  });

  const completeIfDone = (classId: string, userId: string, lesson: Lesson, difficulty: Difficulty) => {
    const p = loadProgress(classId, userId, lesson.id);
    if (!p || p.completed_at) return;
    const attempts = db.prepare("SELECT attempt, score FROM learn_attempts WHERE class_id = ? AND user_id = ? AND lesson_id = ?").all(classId, userId, lesson.id) as {
      attempt: number;
      score: number;
    }[];
    if (isLessonComplete(lesson, toProgress(p, attempts), difficulty)) {
      db.prepare("UPDATE learn_progress SET completed_at = ? WHERE class_id = ? AND user_id = ? AND lesson_id = ?").run(new Date().toISOString(), classId, userId, lesson.id);
    }
  };

  router.post("/classes/:id/lessons/:lesson/quiz", (req, res) => {
    const { row, settings, difficulty } = studentClass(req);
    const userId = req.user!.id;
    const lesson = lessonOf(settings, String(req.params.lesson));
    if (!lesson.quiz.length) throw httpError(400, "This lesson has no quiz.");
    ensureOpen(studentView(row, settings, difficulty, userId), lesson.id);
    const body = z
      .object({
        answers: z.array(z.object({ questionId: z.string().max(40), choice: z.number().int().min(0).max(9), confidence: z.number().int().min(1).max(3).optional() })).max(50),
      })
      .parse(req.body);
    const byId = new Map(body.answers.map((a) => [a.questionId, a]));
    if (lesson.quiz.some((q) => !byId.has(q.id))) throw httpError(400, "Answer every question first.");
    const prior = (db.prepare("SELECT COUNT(*) AS n FROM learn_attempts WHERE class_id = ? AND user_id = ? AND lesson_id = ?").get(row.id, userId, lesson.id) as { n: number }).n;
    if (prior > 0 && !settings.retakes) throw httpError(409, "You've already taken this quiz. Your teacher has retakes turned off.");
    const attempt = prior + 1;
    const now = new Date().toISOString();
    const results = lesson.quiz.map((q) => {
      const a = byId.get(q.id)!;
      return { questionId: q.id, choice: a.choice, correct: a.choice === q.answer, answer: q.answer, confidence: a.confidence ?? null };
    });
    const score = Math.round((100 * results.filter((r) => r.correct).length) / lesson.quiz.length);
    db.transaction(() => {
      if (!loadProgress(row.id, userId, lesson.id)) {
        db.prepare("INSERT INTO learn_progress (class_id, user_id, lesson_id, started_at, updated_at) VALUES (?, ?, ?, ?, ?)").run(row.id, userId, lesson.id, now, now);
      }
      const ins = db.prepare("INSERT INTO learn_answers (class_id, user_id, lesson_id, question_id, attempt, choice, correct, confidence, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
      for (const r of results) ins.run(row.id, userId, lesson.id, r.questionId, attempt, r.choice, r.correct ? 1 : 0, r.confidence, now);
      db.prepare("INSERT INTO learn_attempts (class_id, user_id, lesson_id, attempt, score, at) VALUES (?, ?, ?, ?, ?, ?)").run(row.id, userId, lesson.id, attempt, score, now);
      db.prepare("UPDATE learn_progress SET updated_at = ? WHERE class_id = ? AND user_id = ? AND lesson_id = ?").run(now, row.id, userId, lesson.id);
    })();
    completeIfDone(row.id, userId, lesson, difficulty);
    markDay(userId);
    const out: QuizResult = {
      score,
      passed: score >= settings.passMark,
      attempt,
      results: results.map(({ confidence: _, ...r }) => r),
      view: studentView(row, settings, difficulty, userId),
    };
    res.json(out);
  });

  router.post("/classes/:id/lessons/:lesson/reflection", (req, res) => {
    const { row, settings } = studentClass(req);
    const lesson = lessonOf(settings, String(req.params.lesson));
    const body = z.object({ feeling: z.number().int().min(1).max(4), text: z.string().trim().max(600) }).parse(req.body);
    db.prepare(
      "INSERT INTO learn_reflections (class_id, user_id, lesson_id, feeling, text, at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (class_id, user_id, lesson_id) DO UPDATE SET feeling = excluded.feeling, text = excluded.text, at = excluded.at",
    ).run(row.id, req.user!.id, lesson.id, body.feeling, body.text, new Date().toISOString());
    res.json({ ok: true });
  });

  // ---- Teachers ------------------------------------------------------------------------

  const requireTeacher = (req: Request) => {
    if (!isTeacher(req.user!)) throw httpError(403, "Only teachers can create classes. Ask the site admin to make you a teacher.");
  };

  router.post("/classes", (req, res) => {
    requireTeacher(req);
    const { name } = z.object({ name: z.string().trim().min(1, "Give the class a name").max(80) }).parse(req.body);
    const n = (db.prepare("SELECT COUNT(*) AS n FROM classes WHERE teacher_id = ? AND archived_at IS NULL").get(req.user!.id) as { n: number }).n;
    if (n >= MAX_CLASSES) throw httpError(400, `You can have up to ${MAX_CLASSES} open classes. Close one first.`);
    const id = crypto.randomUUID();
    let code = newCode();
    while (db.prepare("SELECT 1 FROM classes WHERE join_code = ?").get(code)) code = newCode();
    db.prepare("INSERT INTO classes (id, teacher_id, name, join_code, settings, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(
      id,
      req.user!.id,
      name,
      code,
      JSON.stringify(defaultSettings()),
      new Date().toISOString(),
    );
    res.status(201).json({ id, code });
  });

  router.get("/classes/:id/dashboard", (req, res) => {
    const row = teacherClass(req);
    const settings = settingsOf(row);
    const members = db
      .prepare("SELECT u.id, u.name, u.email, u.last_seen_at, m.joined_at, m.difficulty FROM class_members m JOIN users u ON u.id = m.user_id WHERE m.class_id = ? ORDER BY u.name COLLATE NOCASE")
      .all(row.id) as { id: string; name: string; email: string; last_seen_at: string | null; joined_at: string; difficulty: Difficulty | null }[];
    const all = progressFor(row.id);
    const students: DashboardStudent[] = members.map((m) => {
      const prog = all.get(m.id) ?? new Map<string, LessonProgress>();
      const effective = m.difficulty ?? settings.difficulty;
      const streak = streakFrom(daysOf(m.id), today());
      const lastActive = [...prog.values()].reduce<string | null>((x, p) => (!x || p.updatedAt > x ? p.updatedAt : x), null);
      return {
        id: m.id,
        name: m.name,
        email: m.email,
        difficulty: m.difficulty,
        effective,
        joinedAt: m.joined_at,
        lastActive,
        xp: totalXp(prog, effective),
        badges: earnedBadges([...prog.values()], settings.lessons, effective, streak),
        streak,
        progress: Object.fromEntries(prog),
      };
    });
    const names = new Map(members.map((m) => [m.id, m.name]));
    const answers = db.prepare("SELECT user_id, lesson_id, question_id, choice, correct, confidence FROM learn_answers WHERE class_id = ? AND attempt = 1").all(row.id) as {
      user_id: string;
      lesson_id: string;
      question_id: string;
      choice: number;
      correct: number;
      confidence: number | null;
    }[];
    const questions: DashboardQuestion[] = [];
    for (const [qid, { lesson, question }] of QUESTION_INDEX) {
      const rows = answers.filter((a) => a.question_id === qid && names.has(a.user_id));
      if (!rows.length) continue;
      const choices = question.options.map((_, i) => rows.filter((r) => r.choice === i).length);
      questions.push({
        questionId: qid,
        lessonId: lesson.id,
        answered: rows.length,
        correct: rows.filter((r) => r.correct).length,
        choices,
        confidentWrong: rows.filter((r) => !r.correct && r.confidence === 3).length,
        guessedRight: rows.filter((r) => r.correct && r.confidence === 1).length,
        wrongBy: rows.filter((r) => !r.correct).map((r) => names.get(r.user_id)!),
      });
    }
    const reflections = (
      db.prepare("SELECT user_id, lesson_id, feeling, text, at FROM learn_reflections WHERE class_id = ? ORDER BY at DESC LIMIT 300").all(row.id) as {
        user_id: string;
        lesson_id: string;
        feeling: number;
        text: string;
        at: string;
      }[]
    )
      .filter((r) => names.has(r.user_id))
      .map((r) => ({ studentId: r.user_id, name: names.get(r.user_id)!, lessonId: r.lesson_id, feeling: r.feeling, text: r.text, at: r.at }));
    const out: Dashboard = {
      class: { id: row.id, name: row.name, code: row.join_code, settings, archived: !!row.archived_at, createdAt: row.created_at },
      students,
      questions,
      reflections,
    };
    res.json(out);
  });

  router.put("/classes/:id", (req, res) => {
    const row = teacherClass(req);
    const body = z.object({ name: z.string().trim().min(1).max(80).optional(), settings: classSettingsSchema.optional(), archived: z.boolean().optional() }).parse(req.body);
    if (body.settings) body.settings.lessons = body.settings.lessons.filter((id) => LESSON_BY_ID.has(id));
    db.prepare("UPDATE classes SET name = COALESCE(?, name), settings = COALESCE(?, settings), archived_at = CASE WHEN ? IS NULL THEN archived_at WHEN ? = 1 THEN ? ELSE NULL END WHERE id = ?").run(
      body.name ?? null,
      body.settings ? JSON.stringify(body.settings) : null,
      body.archived === undefined ? null : 1,
      body.archived ? 1 : 0,
      new Date().toISOString(),
      row.id,
    );
    res.json({ ok: true });
  });

  router.post("/classes/:id/code", (req, res) => {
    const row = teacherClass(req);
    let code = newCode();
    while (db.prepare("SELECT 1 FROM classes WHERE join_code = ?").get(code)) code = newCode();
    db.prepare("UPDATE classes SET join_code = ? WHERE id = ?").run(code, row.id);
    res.json({ code });
  });

  router.delete("/classes/:id", (req, res) => {
    const row = teacherClass(req);
    db.prepare("DELETE FROM classes WHERE id = ?").run(row.id);
    res.json({ ok: true });
  });

  router.put("/classes/:id/students/:user", (req, res) => {
    const row = teacherClass(req);
    const { difficulty } = z.object({ difficulty: z.enum(DIFFICULTIES).nullable() }).parse(req.body);
    const r = db.prepare("UPDATE class_members SET difficulty = ? WHERE class_id = ? AND user_id = ?").run(difficulty, row.id, String(req.params.user));
    if (!r.changes) throw httpError(404, "That student isn't in this class.");
    res.json({ ok: true });
  });

  router.delete("/classes/:id/students/:user", (req, res) => {
    const row = teacherClass(req);
    const user = String(req.params.user);
    db.transaction(() => {
      db.prepare("DELETE FROM class_members WHERE class_id = ? AND user_id = ?").run(row.id, user);
      for (const t of ["learn_progress", "learn_attempts", "learn_answers", "learn_reflections"]) db.prepare(`DELETE FROM ${t} WHERE class_id = ? AND user_id = ?`).run(row.id, user);
    })();
    res.json({ ok: true });
  });

  /** Lets a student redo a lesson from scratch (progress, quiz and reflection; their database is kept). */
  router.post("/classes/:id/students/:user/reset", (req, res) => {
    const row = teacherClass(req);
    const { lessonId } = z.object({ lessonId: z.string().max(40) }).parse(req.body);
    const user = String(req.params.user);
    db.transaction(() => {
      for (const t of ["learn_progress", "learn_attempts", "learn_answers", "learn_reflections"]) db.prepare(`DELETE FROM ${t} WHERE class_id = ? AND user_id = ? AND lesson_id = ?`).run(row.id, user, lessonId);
    })();
    res.json({ ok: true });
  });

  /** Grades for a spreadsheet: one row per student, each lesson's progress and quiz score. */
  router.get("/classes/:id/export.csv", (req, res) => {
    const row = teacherClass(req);
    const settings = settingsOf(row);
    const lessons = assignedLessons(settings);
    const members = db.prepare("SELECT u.id, u.name, u.email, m.difficulty FROM class_members m JOIN users u ON u.id = m.user_id WHERE m.class_id = ? ORDER BY u.name COLLATE NOCASE").all(row.id) as {
      id: string;
      name: string;
      email: string;
      difficulty: Difficulty | null;
    }[];
    const all = progressFor(row.id);
    const esc = (v: unknown) => {
      const s = v === null || v === undefined ? "" : String(v);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const header = ["Name", "Email", "Level", "XP", "Lessons complete", ...lessons.flatMap((l) => (l.steps.length ? [`${l.title}: steps`, `${l.title}: quiz %`] : [`${l.title}: quiz %`]))];
    const lines = [header.map(esc).join(",")];
    for (const m of members) {
      const d = m.difficulty ?? settings.difficulty;
      const prog = all.get(m.id);
      const done = lessons.filter((l) => isLessonComplete(l, prog?.get(l.id), d)).length;
      const cells: unknown[] = [m.name, m.email, d, totalXp(prog, d), `${done}/${lessons.length}`];
      for (const l of lessons) {
        const p = prog?.get(l.id);
        const steps = stepsFor(l, d);
        if (l.steps.length) cells.push(`${p ? steps.filter((s) => p.steps[s.id]).length : 0}/${steps.length}`);
        cells.push(p?.quizBest ?? "");
      }
      lines.push(cells.map(esc).join(","));
    }
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${row.name.replace(/[^\w\- ]+/g, "_") || "Class"} progress.csv"`);
    res.send("﻿" + lines.join("\r\n"));
  });

  // ---- Admin: who can teach --------------------------------------------------------------

  const requireAdmin = (req: Request) => {
    if (!opts.isAdmin(req.user!)) throw httpError(404, "Not found.");
  };

  router.get("/teachers", (req, res) => {
    requireAdmin(req);
    const rows = db.prepare("SELECT u.id, u.name, u.email, t.granted_at FROM teachers t JOIN users u ON u.id = t.user_id ORDER BY u.name COLLATE NOCASE").all();
    res.json({ teachers: rows, fromSettings: patterns });
  });

  router.post("/teachers", (req, res) => {
    requireAdmin(req);
    const { email } = z.object({ email: z.string().trim().toLowerCase().email().max(254) }).parse(req.body);
    const u = db.prepare("SELECT id FROM users WHERE email = ?").get(email) as { id: string } | undefined;
    if (!u) throw httpError(404, "No one has registered with that email yet. Ask them to create an account first.");
    db.prepare("INSERT OR IGNORE INTO teachers (user_id, granted_at) VALUES (?, ?)").run(u.id, new Date().toISOString());
    res.status(201).json({ ok: true });
  });

  router.delete("/teachers/:user", (req, res) => {
    requireAdmin(req);
    db.prepare("DELETE FROM teachers WHERE user_id = ?").run(String(req.params.user));
    res.json({ ok: true });
  });

  return router;
}
