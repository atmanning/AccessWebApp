import { describe, expect, it } from "vitest";
import request from "supertest";
import os from "node:os";
import path from "node:path";
import { createApp } from "../src/app.js";
import { openDatabase } from "../src/db.js";
import { createExporter } from "../src/export.js";
import { createImporter } from "../src/accessImport.js";
import { createSecretBox } from "../src/mysql.js";
import { LESSONS, LESSON_BY_ID } from "../../shared/learn/curriculum.js";
import { buildStarter } from "../../shared/learn/starter.js";
import { evaluateCheck } from "../../shared/learn/checks.js";
import { checkProjectIntegrity, projectDocSchema, type ProjectDoc } from "../../shared/model.js";

const javaTool = { javaBin: "java", jarPath: "none.jar", timeoutMs: 1000, maxConcurrent: 1, maxHeap: "64m" };
const makeApp = () =>
  createApp({
    connections: { secrets: createSecretBox(path.join(os.tmpdir(), `aw-learn-${process.pid}`), "s"), allowPrivateHosts: true },
    db: openDatabase(":memory:"),
    exportAccdb: createExporter(javaTool),
    importAccess: createImporter(javaTool),
    secureCookies: false,
    teacherEmails: ["*@school.edu"],
  });
const signUp = async (app: ReturnType<typeof makeApp>, email: string, name = email.split("@")[0]) => {
  const agent = request.agent(app);
  await agent.post("/api/auth/register").send({ email, name, password: "correct horse", acceptPolicy: true });
  return agent;
};

describe("curriculum", () => {
  it("has unique ids and valid starter databases", () => {
    const ids = new Set<string>();
    const qids = new Set<string>();
    for (const l of LESSONS) {
      expect(ids.has(l.id), l.id).toBe(false);
      ids.add(l.id);
      const steps = new Set<string>();
      for (const s of l.steps) {
        expect(steps.has(s.id), `${l.id}/${s.id}`).toBe(false);
        steps.add(s.id);
      }
      for (const q of l.quiz) {
        expect(qids.has(q.id), q.id).toBe(false);
        qids.add(q.id);
        expect(q.answer).toBeLessThan(q.options.length);
      }
    }
    for (const stage of ["basics", "volunteers", "adoptions", "related", "queries"] as const) {
      const doc = buildStarter(stage);
      expect(() => projectDocSchema.parse(doc)).not.toThrow();
      expect(checkProjectIntegrity(doc)).toEqual([]);
    }
  });

  it("starter databases don't already satisfy the steps students must do", () => {
    for (const l of LESSONS) {
      if (!l.starter) continue;
      const doc = buildStarter(l.starter);
      for (const s of l.steps) {
        if (s.check.kind === "ui") continue;
        expect(evaluateCheck(s.check, doc).ok, `${l.id}/${s.id} is already done in the starter`).toBe(false);
      }
    }
  });

  it("checks queries in Design View and SQL View", () => {
    const doc = buildStarter("related");
    const check = LESSON_BY_ID.get("l6-first-query")!.steps.find((s) => s.id === "save")!.check;
    expect(evaluateCheck(check, doc).message).toMatch(/no query named "Available Dogs"/);
    doc.queries.push({
      id: "q1",
      name: "Available Dogs",
      mode: "sql",
      sql: 'SELECT [Animals].[Name], [Animals].[Species] FROM [Animals] WHERE [Animals].[Species] = "Dog" ORDER BY [Animals].[Name];',
    });
    expect(evaluateCheck(check, doc)).toEqual({ ok: true });
    const sort = LESSON_BY_ID.get("l6-first-query")!.steps.find((s) => s.id === "sort")!.check;
    expect(evaluateCheck(sort, doc).ok).toBe(true);
    doc.queries[doc.queries.length - 1] = {
      id: "q1",
      name: "Available Dogs",
      mode: "design",
      sql: "",
      design: { tables: ["Animals"], columns: [{ table: "Animals", field: "Species", show: true, sort: "", criteria: "Cat" }] },
    };
    expect(evaluateCheck(check, doc).message).toMatch(/criteria on Species/);
  });
});

describe("Learn API", () => {
  it("runs a class: join, lesson steps checked on the server, quiz, dashboard", async () => {
    const app = makeApp();
    await signUp(app, "admin@example.com");
    const teacher = await signUp(app, "ms.lee@school.edu", "Ms Lee");
    const student = await signUp(app, "sam@example.com", "Sam Student");
    const outsider = await signUp(app, "pat@example.com");

    expect((await outsider.post("/api/learn/classes").send({ name: "Nope" })).status).toBe(403);
    expect((await teacher.get("/api/learn/home")).body.teacher).toBe(true);
    const created = await teacher.post("/api/learn/classes").send({ name: "Period 3" });
    expect(created.status).toBe(201);
    const { id, code } = created.body;

    expect((await student.get(`/api/learn/classes/${id}/me`)).status).toBe(404);
    expect((await student.post("/api/learn/join").send({ code: "WRONG1" })).status).toBe(404);
    expect((await student.post("/api/learn/join").send({ code: code.toLowerCase() })).status).toBe(201);
    const view = (await student.get(`/api/learn/classes/${id}/me`)).body;
    expect(view.class.teacherName).toBe("Ms Lee");
    expect(view.lessons[0]).toMatchObject({ id: "l1-tour", status: "available" });
    expect(view.lessons[1].status).toBe("locked");
    expect((await student.post(`/api/learn/classes/${id}/lessons/l2-datasheet/start`).send({})).status).toBe(409);

    // Lesson 1 is all clicking around: the browser reports the events.
    const start = await student.post(`/api/learn/classes/${id}/lessons/l1-tour/start`).send({});
    expect(start.status).toBe(200);
    const projectId = start.body.projectId;
    const db = (await student.get(`/api/projects/${projectId}`)).body.project;
    expect(db.doc.tables.map((t: { name: string }) => t.name)).toEqual(["Animals", "Adopters"]);
    // The teacher can view (not edit) the student's lesson database.
    expect((await teacher.get(`/api/projects/${projectId}`)).body.project.role).toBe("view");

    const step = (stepId: string, events: unknown[] = []) => student.post(`/api/learn/classes/${id}/lessons/l1-tour/steps`).send({ stepId, events });
    expect((await step("file")).status).toBe(409);
    await student.post(`/api/learn/classes/${id}/lessons/l1-tour/hint`).send({ stepId: "file" });
    expect((await step("file", [{ type: "backstage" }])).status).toBe(200);
    expect((await step("relationships", [{ type: "view", kind: "relationships", view: "relationships" }])).status).toBe(404); // Challenge only
    await step("create-tab", [{ type: "ribbonTab", tab: "create" }]);
    await step("other-tabs", [{ type: "ribbonTab", tab: "external" }, { type: "ribbonTab", tab: "tools" }]);
    await step("navpane", [{ type: "navPane", collapsed: true }, { type: "navPane", collapsed: false }]);
    await step("open-table", [{ type: "view", kind: "table", view: "datasheet", name: "Animals" }]);
    await step("design-view", [{ type: "view", kind: "table", view: "design", name: "animals" }]);
    const last = await step("other-objects", [{ type: "view", kind: "query", view: "datasheet" }, { type: "view", kind: "form", view: "form" }, { type: "view", kind: "report", view: "report" }]);
    expect(last.body.view.lessons[0]).toMatchObject({ stepsDone: 7, stepsTotal: 7, status: "started" });

    // The quiz: every question answered; scored on the server.
    const quiz = LESSON_BY_ID.get("l1-tour")!.quiz;
    const answers = quiz.map((q, i) => ({ questionId: q.id, choice: i === 0 ? (q.answer + 1) % q.options.length : q.answer, confidence: 3 }));
    expect((await student.post(`/api/learn/classes/${id}/lessons/l1-tour/quiz`).send({ answers: answers.slice(1) })).status).toBe(400);
    const graded = await student.post(`/api/learn/classes/${id}/lessons/l1-tour/quiz`).send({ answers });
    expect(graded.body).toMatchObject({ score: 75, passed: true, attempt: 1 });
    expect(graded.body.view.lessons[0].status).toBe("complete");
    expect(graded.body.view.lessons[1].status).toBe("available");
    expect(graded.body.view.badges).toContain("first-step");
    expect(graded.body.view.xp).toBeGreaterThan(80);
    await student.post(`/api/learn/classes/${id}/lessons/l1-tour/reflection`).send({ feeling: 2, text: "The ribbon tabs are a lot to remember" });

    // Lesson 2: database steps are checked against the saved copy.
    const l2 = await student.post(`/api/learn/classes/${id}/lessons/l2-datasheet/start`).send({});
    const p2 = (await student.get(`/api/projects/${l2.body.projectId}`)).body.project;
    const fix = await student.post(`/api/learn/classes/${id}/lessons/l2-datasheet/steps`).send({ stepId: "fix" });
    expect(fix.status).toBe(409);
    expect(fix.body.error).toMatch(/Whiskrs/);
    const doc = p2.doc as ProjectDoc;
    doc.tables[0].rows = doc.tables[0].rows.map((r) => (r.an_name === "Whiskrs" ? { ...r, an_name: "Whiskers" } : r));
    expect((await student.put(`/api/projects/${p2.id}`).send({ doc, baseRevision: p2.revision })).status).toBe(200);
    expect((await student.post(`/api/learn/classes/${id}/lessons/l2-datasheet/steps`).send({ stepId: "fix" })).status).toBe(200);

    // The teacher's dashboard: progress, first-attempt answers and reflections.
    expect((await student.get(`/api/learn/classes/${id}/dashboard`)).status).toBe(404);
    const dash = (await teacher.get(`/api/learn/classes/${id}/dashboard`)).body;
    expect(dash.class.code).toBe(code);
    expect(dash.students).toHaveLength(1);
    expect(dash.students[0].progress["l1-tour"]).toMatchObject({ quizBest: 75, quizFirst: 75, hintsUsed: 1 });
    expect(dash.students[0].progress["l1-tour"].steps.file.hints).toBe(1);
    const q1 = dash.questions.find((q: { questionId: string }) => q.questionId === quiz[0].id);
    expect(q1).toMatchObject({ answered: 1, correct: 0, confidentWrong: 1, wrongBy: ["Sam Student"] });
    expect(dash.reflections[0]).toMatchObject({ name: "Sam Student", feeling: 2 });

    // Settings: per-student difficulty, retakes off.
    expect((await teacher.put(`/api/learn/classes/${id}/students/${dash.students[0].id}`).send({ difficulty: "challenge" })).status).toBe(200);
    const settings = { ...dash.class.settings, retakes: false };
    expect((await teacher.put(`/api/learn/classes/${id}`).send({ settings })).status).toBe(200);
    const again = await student.post(`/api/learn/classes/${id}/lessons/l1-tour/quiz`).send({ answers });
    expect(again.status).toBe(409);
    const me = (await student.get(`/api/learn/classes/${id}/me`)).body;
    expect(me.difficulty).toBe("challenge");
    // At Challenge level lesson 1 has a bonus step, so it isn't complete any more.
    expect(me.lessons[0]).toMatchObject({ stepsTotal: 8, status: "started" });

    const csv = await teacher.get(`/api/learn/classes/${id}/export.csv`);
    expect(csv.text).toContain("Sam Student");

    // Reset a lesson.
    await teacher.post(`/api/learn/classes/${id}/students/${dash.students[0].id}/reset`).send({ lessonId: "l1-tour" });
    expect((await student.get(`/api/learn/classes/${id}/me`)).body.lessons[0].progress).toBeNull();

    // Admins can make teachers.
    await outsider.get("/api/learn/home");
    const admin = request.agent(app);
    await admin.post("/api/auth/login").send({ email: "admin@example.com", password: "correct horse" });
    expect((await admin.post("/api/learn/teachers").send({ email: "pat@example.com" })).status).toBe(201);
    expect((await outsider.get("/api/learn/home")).body.teacher).toBe(true);
  });
});
