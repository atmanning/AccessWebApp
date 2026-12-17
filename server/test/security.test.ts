/**
 * Security tests: who can reach what. Each test signs in as several people (an owner, a stranger,
 * a viewer, an editor, an admin, no one) and checks that every route that touches a database, its
 * pictures, connections, public reports, sharing settings or the admin pages refuses the ones who
 * shouldn't get in — and that a refusal never carries the database's contents.
 */
import { beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import os from "node:os";
import path from "node:path";
import { createApp } from "../src/app.js";
import { openDatabase, type DB } from "../src/db.js";
import { createSecretBox } from "../src/mysql.js";

/** In every database's contents, so a leak shows up in any response body. */
const SECRET = "Top-Secret-Gradebook-7731";
const PNG = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000" + "1f15c4890000000d49444154789c6300010000050001" + "0d0a2db40000000049454e44ae426082", "hex");

type App = ReturnType<typeof createApp>;
type Agent = ReturnType<typeof request.agent>;

let db: DB;
let app: App;
const people: Record<"owner" | "stranger" | "viewer" | "editor" | "admin", Agent> = {} as never;
let projectId = "";
let imageId = "";
let strangerProject = "";

async function signUp(email: string) {
  const agent = request.agent(app);
  const r = await agent.post("/api/auth/register").send({ email, name: email.split("@")[0], password: "correct horse battery", acceptPolicy: true });
  expect(r.status).toBe(201);
  return agent;
}

const body = (r: request.Response) => (r.text ?? "") + (Buffer.isBuffer(r.body) ? r.body.toString("latin1") : "");
/** A refusal: 401/403/404, and nothing of the database in it. */
function refused(r: request.Response, what: string) {
  expect([401, 403, 404], `${what} → ${r.status} ${r.text?.slice(0, 120)}`).toContain(r.status);
  expect(body(r), what).not.toContain(SECRET);
}

beforeAll(async () => {
  db = openDatabase(":memory:");
  app = createApp({
    db,
    connections: { secrets: createSecretBox(path.join(os.tmpdir(), `aw-sec-${process.pid}`), "s"), allowPrivateHosts: false },
    exportAccdb: async (doc) => Buffer.from(JSON.stringify(doc)) as Buffer & { notes?: string[] },
    importAccess: async () => {
      throw new Error("not used");
    },
    secureCookies: false,
    adminEmails: ["admin@example.com"],
  });
  people.admin = await signUp("admin@example.com");
  people.owner = await signUp("owner@example.com");
  people.stranger = await signUp("stranger@example.com");
  people.viewer = await signUp("viewer@example.com");
  people.editor = await signUp("editor@example.com");

  const created = await people.owner.post("/api/projects").send({ name: "Grades", template: "blank" });
  projectId = created.body.project.id;
  const doc = created.body.project.doc;
  doc.tables.push({ id: "t1", name: "Grades", fields: [{ id: "f1", name: "Note", type: "ShortText", size: 255 }], rows: [{ _id: "r1", f1: SECRET }], nextAutoNumber: 1 });
  doc.reports.push({ id: "rep1", name: "Report", title: "Report", source: { kind: "table", id: "t1" }, columns: ["Note"] });
  expect((await people.owner.put(`/api/projects/${projectId}`).send({ baseRevision: created.body.project.revision, doc })).status).toBe(200);
  const img = await people.owner.post(`/api/projects/${projectId}/images`).set("Content-Type", "application/octet-stream").set("X-Requested-With", "fetch").send(PNG);
  expect(img.status).toBe(201);
  imageId = img.body.id;
  await people.owner.put(`/api/projects/${projectId}/shares`).send({ email: "viewer@example.com", permission: "view" });
  await people.owner.put(`/api/projects/${projectId}/shares`).send({ email: "editor@example.com", permission: "edit" });
  strangerProject = (await people.stranger.post("/api/projects").send({ name: "Mine", template: "blank" })).body.project.id;
});

const revision = async () => (await people.owner.get(`/api/projects/${projectId}`)).body.project.revision as number;
const currentDoc = async () => (await people.owner.get(`/api/projects/${projectId}`)).body.project.doc;

describe("someone else's database", () => {
  it("can't be read, changed, copied, exported, shared or deleted by a stranger", async () => {
    const s = people.stranger;
    const id = projectId;
    const rev = await revision();
    const doc = await currentDoc();
    const checks: [string, () => request.Test][] = [
      ["open", () => s.get(`/api/projects/${id}`)],
      ["revision", () => s.get(`/api/projects/${id}/revision`)],
      ["save", () => s.put(`/api/projects/${id}`).send({ baseRevision: rev, doc: { ...doc, tables: [] } })],
      ["rename", () => s.put(`/api/projects/${id}`).send({ baseRevision: rev, name: "Hacked" })],
      ["copy", () => s.post(`/api/projects/${id}/copy`).send({ name: "Stolen" })],
      ["export", () => s.get(`/api/projects/${id}/export.accdb`)],
      ["support copy", () => s.post(`/api/projects/${id}/support`).send({})],
      ["see shares", () => s.get(`/api/projects/${id}/shares`)],
      ["share with self", () => s.put(`/api/projects/${id}/shares`).send({ email: "stranger@example.com", permission: "edit" })],
      ["remove a share", () => s.delete(`/api/projects/${id}/shares/whoever`).set("X-Requested-With", "fetch")],
      ["open to link", () => s.put(`/api/projects/${id}/link-access`).send({ linkAccess: "edit" })],
      ["make public", () => s.put(`/api/projects/${id}/public-access`).send({ publicView: true })],
      ["picture", () => s.get(`/api/projects/${id}/images/${imageId}`)],
      ["add picture", () => s.post(`/api/projects/${id}/images`).set("Content-Type", "application/octet-stream").set("X-Requested-With", "fetch").send(PNG)],
      ["connections", () => s.get(`/api/projects/${id}/connections`)],
      ["add connection", () => s.post(`/api/projects/${id}/connections`).send({ name: "x", host: "db.example.com", port: 3306, database: "d", user: "u", password: "p", ssl: false })],
      ["public reports", () => s.get(`/api/projects/${id}/public-reports`)],
      ["publish report", () => s.put(`/api/projects/${id}/public-reports/rep1`).send({ snapshot: {} })],
      ["unpublish report", () => s.delete(`/api/projects/${id}/public-reports/rep1`).set("X-Requested-With", "fetch")],
      ["public view (not published)", () => s.get(`/api/public/${id}`)],
      ["public picture (not published)", () => s.get(`/api/public/${id}/images/${imageId}`)],
      ["delete", () => s.delete(`/api/projects/${id}`).set("X-Requested-With", "fetch")],
    ];
    for (const [what, req] of checks) refused(await req(), what);
    // Nothing changed, and it isn't in the stranger's list.
    const after = await people.owner.get(`/api/projects/${id}`);
    expect(after.status).toBe(200);
    expect(after.body.project.name).toBe("Grades");
    expect(JSON.stringify(after.body.project.doc)).toContain(SECRET);
    expect((await people.owner.get(`/api/projects/${id}/shares`)).body.shares.map((x: { email: string }) => x.email).sort()).toEqual(["editor@example.com", "viewer@example.com"]);
    const list = await s.get("/api/projects");
    expect(body(list)).not.toContain(id);
  });

  it("gives the same answer for a database that exists and one that doesn't", async () => {
    const real = await people.stranger.get(`/api/projects/${projectId}`);
    const fake = await people.stranger.get(`/api/projects/00000000-0000-4000-8000-000000000000`);
    expect([real.status, real.body]).toEqual([fake.status, fake.body]);
  });

  it("won't copy its pictures into the stranger's own database", async () => {
    const r = await people.stranger.post(`/api/projects/${strangerProject}/images/copy`).send({ from: projectId, ids: [imageId] });
    refused(r, "copy pictures");
    refused(await people.stranger.get(`/api/projects/${strangerProject}/images/${imageId}`), "copied picture");
  });

  it("needs a session for everything", async () => {
    const anon = request(app);
    for (const r of [
      await anon.get("/api/projects"),
      await anon.get(`/api/projects/${projectId}`),
      await anon.get(`/api/projects/${projectId}/export.accdb`),
      await anon.get(`/api/projects/${projectId}/images/${imageId}`),
      await anon.put(`/api/projects/${projectId}`).send({ baseRevision: 1, name: "x" }),
      await anon.post("/api/sheets/csv").send({ url: "https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/edit" }),
    ])
      refused(r, `anonymous ${r.req.method} ${r.req.path}`);
  });
});

describe("sharing", () => {
  it("lets a viewer read and copy, but not change, share, publish or delete", async () => {
    const v = people.viewer;
    expect((await v.get(`/api/projects/${projectId}`)).status).toBe(200);
    expect((await v.get(`/api/projects/${projectId}/images/${imageId}`)).status).toBe(200);
    const rev = await revision();
    const doc = await currentDoc();
    for (const [what, req] of [
      ["save", () => v.put(`/api/projects/${projectId}`).send({ baseRevision: rev, doc: { ...doc, tables: [] } })],
      ["rename", () => v.put(`/api/projects/${projectId}`).send({ baseRevision: rev, name: "x" })],
      ["share", () => v.put(`/api/projects/${projectId}/shares`).send({ email: "stranger@example.com", permission: "edit" })],
      ["see shares", () => v.get(`/api/projects/${projectId}/shares`)],
      ["link", () => v.put(`/api/projects/${projectId}/link-access`).send({ linkAccess: "edit" })],
      ["public", () => v.put(`/api/projects/${projectId}/public-access`).send({ publicView: true })],
      ["add picture", () => v.post(`/api/projects/${projectId}/images`).set("Content-Type", "application/octet-stream").set("X-Requested-With", "fetch").send(PNG)],
      ["add connection", () => v.post(`/api/projects/${projectId}/connections`).send({ name: "x", host: "db.example.com", port: 3306, database: "d", user: "u", password: "p", ssl: false })],
      ["publish report", () => v.put(`/api/projects/${projectId}/public-reports/rep1`).send({ snapshot: {} })],
      ["support copy", () => v.post(`/api/projects/${projectId}/support`).send({})],
    ] as const)
      expect([403, 404], what).toContain((await req()).status);
    // "Delete" only takes it off the viewer's own list.
    const del = await v.delete(`/api/projects/${projectId}`).set("X-Requested-With", "fetch");
    expect(del.body.removedOnly).toBe(true);
    expect((await people.owner.get(`/api/projects/${projectId}`)).status).toBe(200);
    expect((await v.get(`/api/projects/${projectId}`)).status).toBe(404);
    await people.owner.put(`/api/projects/${projectId}/shares`).send({ email: "viewer@example.com", permission: "view" });
  });

  it("lets an editor save, but not manage sharing or delete the database", async () => {
    const e = people.editor;
    const rev = await revision();
    const doc = await currentDoc();
    expect((await e.put(`/api/projects/${projectId}`).send({ baseRevision: rev, doc })).status).toBe(200);
    for (const [what, req] of [
      ["rename", () => e.put(`/api/projects/${projectId}`).send({ baseRevision: rev + 1, name: "x" })],
      ["share", () => e.put(`/api/projects/${projectId}/shares`).send({ email: "stranger@example.com", permission: "edit" })],
      ["link", () => e.put(`/api/projects/${projectId}/link-access`).send({ linkAccess: "edit" })],
      ["public", () => e.put(`/api/projects/${projectId}/public-access`).send({ publicView: true })],
      ["first publish of a report", () => e.put(`/api/projects/${projectId}/public-reports/rep1`).send({ snapshot: {} })],
    ] as const)
      expect([403, 404], what).toContain((await req()).status);
    await e.delete(`/api/projects/${projectId}`).set("X-Requested-With", "fetch");
    expect((await people.owner.get(`/api/projects/${projectId}`)).status).toBe(200);
    await people.owner.put(`/api/projects/${projectId}/shares`).send({ email: "editor@example.com", permission: "edit" });
  });

  it("stops access the moment a share is removed", async () => {
    const shares = (await people.owner.get(`/api/projects/${projectId}/shares`)).body.shares as { userId: string; email: string }[];
    const viewer = shares.find((x) => x.email === "viewer@example.com")!;
    await people.owner.delete(`/api/projects/${projectId}/shares/${viewer.userId}`).set("X-Requested-With", "fetch");
    refused(await people.viewer.get(`/api/projects/${projectId}`), "after unshare");
    await people.owner.put(`/api/projects/${projectId}/shares`).send({ email: "viewer@example.com", permission: "view" });
  });

  it("view links let signed-in people read only; public viewing shows only the database, read-only", async () => {
    await people.owner.put(`/api/projects/${projectId}/link-access`).send({ linkAccess: "view" });
    expect((await people.stranger.get(`/api/projects/${projectId}`)).status).toBe(200);
    const rev = await revision();
    expect((await people.stranger.put(`/api/projects/${projectId}`).send({ baseRevision: rev, name: "x" })).status).toBe(403);
    await people.owner.put(`/api/projects/${projectId}/link-access`).send({ linkAccess: "none" });
    refused(await people.stranger.get(`/api/projects/${projectId}`), "after link off");

    await people.owner.put(`/api/projects/${projectId}/public-access`).send({ publicView: true });
    const anon = request(app);
    expect((await anon.get(`/api/public/${projectId}`)).status).toBe(200);
    expect((await anon.get(`/api/public/${projectId}/images/${imageId}`)).status).toBe(200);
    // The rest still needs an account with access.
    refused(await anon.get(`/api/projects/${projectId}/export.accdb`), "public export");
    refused(await anon.put(`/api/projects/${projectId}`).send({ baseRevision: 1, name: "x" }), "public save");
    refused(await people.stranger.get(`/api/projects/${projectId}/export.accdb`), "public export, signed in");
    // Editors' names aren't public.
    expect((await anon.get(`/api/public/${projectId}`)).body.project.updatedByName).toBeUndefined();
    await people.owner.put(`/api/projects/${projectId}/public-access`).send({ publicView: false });
    refused(await anon.get(`/api/public/${projectId}`), "after unpublishing");
    refused(await anon.get(`/api/public/${projectId}/images/${imageId}`), "picture after unpublishing");
  });
});

describe("admin pages", () => {
  const routes: [string, string][] = [
    ["get", "/api/admin/overview"],
    ["get", "/api/admin/users"],
    ["get", "/api/admin/support"],
    ["get", "/api/admin/plans"],
    ["get", "/api/admin/activity"],
    ["get", "/api/admin/activity.csv"],
    ["get", "/api/admin/users/x"],
    ["post", "/api/admin/users/x/suspend"],
    ["post", "/api/admin/users/x/unsuspend"],
    ["post", "/api/admin/users/x/errors-seen"],
    ["post", "/api/admin/support/x/open"],
    ["get", "/api/admin/support/x/export.accdb"],
    ["delete", "/api/admin/support/x"],
    ["put", "/api/admin/plans/settings"],
    ["post", "/api/admin/plans/grant"],
  ];
  it("are closed to everyone but admins", async () => {
    for (const [method, url] of routes) {
      for (const who of [people.owner, people.stranger, request(app)]) {
        const r = await (who as Agent)[method as "get"](url).set("X-Requested-With", "fetch").send({});
        expect([401, 404], `${method} ${url} → ${r.status}`).toContain(r.status);
      }
    }
    expect((await people.admin.get("/api/admin/overview")).status).toBe(200);
  });

  it("never show the contents of people's tables", async () => {
    const users = (await people.admin.get("/api/admin/users")).body;
    const owner = (users.users as { id: string; email: string }[]).find((u) => u.email === "owner@example.com")!;
    const page = await people.admin.get(`/api/admin/users/${owner.id}`);
    expect(page.status).toBe(200);
    expect(body(page)).not.toContain(SECRET);
    expect(body(await people.admin.get("/api/admin/activity"))).not.toContain(SECRET);
  });
});

describe("sessions", () => {
  it("signing out ends the session, cookie or bearer token", async () => {
    const a = await signUp("leaver@example.com");
    const reg = await request(app).post("/api/auth/login").send({ email: "leaver@example.com", password: "correct horse battery" });
    const sid = /sid=([^;]+)/.exec(String(reg.headers["set-cookie"]))![1];
    expect((await request(app).get("/api/projects").set("Authorization", `Bearer ${sid}`)).status).toBe(200);
    // Signing out with the bearer token ends that session too.
    await request(app).post("/api/auth/logout").set("Authorization", `Bearer ${sid}`).set("X-Requested-With", "fetch");
    expect((await request(app).get("/api/projects").set("Authorization", `Bearer ${sid}`)).status).toBe(401);
    // The browser session is separate, and ends when it signs out.
    expect((await a.get("/api/projects")).status).toBe(200);
    await a.post("/api/auth/logout").set("X-Requested-With", "fetch");
    expect((await a.get("/api/projects")).status).toBe(401);
  });

  it("a suspended account's sessions stop working, and its shared databases close", async () => {
    const victim = await signUp("suspended@example.com");
    const pid = (await victim.post("/api/projects").send({ name: "S", template: "blank" })).body.project.id;
    await victim.put(`/api/projects/${pid}/link-access`).send({ linkAccess: "view" });
    await victim.put(`/api/projects/${pid}/public-access`).send({ publicView: true });
    const pic = (await victim.post(`/api/projects/${pid}/images`).set("Content-Type", "application/octet-stream").set("X-Requested-With", "fetch").send(PNG)).body.id;
    expect((await request(app).get(`/api/public/${pid}/images/${pic}`)).status).toBe(200);
    expect((await people.stranger.get(`/api/projects/${pid}`)).status).toBe(200);
    const id = (db.prepare("SELECT id FROM users WHERE email = ?").get("suspended@example.com") as { id: string }).id;
    expect((await people.admin.post(`/api/admin/users/${id}/suspend`).send({ reason: "test" })).status).toBe(200);
    expect((await victim.get("/api/projects")).status).toBe(401);
    refused(await people.stranger.get(`/api/projects/${pid}`), "suspended owner's database");
    refused(await request(app).get(`/api/public/${pid}`), "suspended owner's public database");
    refused(await request(app).get(`/api/public/${pid}/images/${pic}`), "suspended owner's public picture");
    expect((await request(app).post("/api/auth/login").send({ email: "suspended@example.com", password: "correct horse battery" })).status).toBe(403);
  });

  it("expired sessions don't work", async () => {
    const a = await signUp("expired@example.com");
    db.prepare("UPDATE sessions SET expires_at = ? WHERE user_id = (SELECT id FROM users WHERE email = ?)").run("2000-01-01T00:00:00.000Z", "expired@example.com");
    expect((await a.get("/api/projects")).status).toBe(401);
  });

  it("session cookies are httpOnly and SameSite", async () => {
    const r = await request(app).post("/api/auth/login").send({ email: "owner@example.com", password: "correct horse battery" });
    const cookie = String(r.headers["set-cookie"]);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
  });

  it("limits password guessing for an account, whatever address the guesses come from", async () => {
    let last = 0;
    for (let i = 0; i < 12; i++) {
      last = (await request(app).post("/api/auth/login").set("X-Forwarded-For", `10.0.0.${i}`).send({ email: "editor@example.com", password: `wrong ${i}` })).status;
    }
    expect(last).toBe(429);
    // Other accounts aren't affected.
    expect((await request(app).post("/api/auth/login").send({ email: "viewer@example.com", password: "correct horse battery" })).status).toBe(200);
  });
});

describe("bad input", () => {
  it("rejects malformed and hostile requests without crashing or leaking", async () => {
    const o = people.owner;
    const rev = await revision();
    const cases: [string, () => request.Test][] = [
      ["broken JSON", () => o.put(`/api/projects/${projectId}`).set("Content-Type", "application/json").send('{"baseRevision": 1, "doc": {')],
      ["doc of the wrong shape", () => o.put(`/api/projects/${projectId}`).send({ baseRevision: rev, doc: { tables: "nope" } })],
      ["SQL in an id", () => o.get(`/api/projects/${encodeURIComponent("' OR 1=1 --")}`)],
      ["path tricks in an id", () => o.get(`/api/projects/..%2F..%2Fadmin%2Foverview`)],
      ["SQL in a picture id", () => o.get(`/api/projects/${projectId}/images/${encodeURIComponent("img_1' OR '1'='1")}`)],
      ["SQL in an email", () => o.put(`/api/projects/${projectId}/shares`).send({ email: "x@example.com' OR '1'='1", permission: "edit" })],
      ["unknown permission", () => o.put(`/api/projects/${projectId}/shares`).send({ email: "stranger@example.com", permission: "owner" })],
      ["huge name", () => o.post("/api/projects").send({ name: "x".repeat(100_000), template: "blank" })],
      ["non-image upload", () => o.post(`/api/projects/${projectId}/images`).set("Content-Type", "application/octet-stream").set("X-Requested-With", "fetch").send(Buffer.from("<script>alert(1)</script>"))],
      ["array instead of object", () => o.post("/api/auth/login").send([1, 2, 3])],
      ["SQL in login", () => request(app).post("/api/auth/login").send({ email: "' OR 1=1 --@x.com", password: "' OR '1'='1" })],
      ["private address for MySQL", () => o.post(`/api/projects/${projectId}/connections/test`).send({ host: "127.0.0.1", port: 3306, database: "d", user: "u", password: "p", ssl: false })],
      ["metadata address for MySQL", () => o.post(`/api/projects/${projectId}/connections/test`).send({ host: "169.254.169.254", port: 80, database: "d", user: "u", password: "p", ssl: false })],
      ["non-Google sheet", () => o.post("/api/sheets/csv").send({ url: "https://169.254.169.254/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/edit" })],
    ];
    for (const [what, req] of cases) {
      const r = await req();
      expect(r.status, `${what} → ${r.status} ${r.text?.slice(0, 160)}`).toBeGreaterThanOrEqual(400);
      expect(r.status, `${what} → ${r.text?.slice(0, 160)}`).toBeLessThan(500);
      expect(r.text ?? "", what).not.toMatch(/at \w+ \(|node_modules|SQLITE_|stack/i);
    }
    // The private-address checks got a clear "not allowed", and nothing reached the database.
    // __proto__ keys are ignored (the save is a no-op), and nothing leaks into every object.
    const rev2 = await revision();
    const polluted = await o.put(`/api/projects/${projectId}`).send(JSON.parse(`{"baseRevision": ${rev2}, "__proto__": {"admin": true}, "constructor": {"prototype": {"admin": true}}}`));
    expect(polluted.status).toBeLessThan(500);
    expect(({} as Record<string, unknown>).admin).toBeUndefined();
    expect((await o.get("/api/auth/me")).body.user?.admin).toBeFalsy();
    expect((await o.get(`/api/projects/${projectId}`)).body.project.name).toBe("Grades");
  });

  it("stores script-looking text as text", async () => {
    const r = await people.owner.post("/api/projects").send({ name: "<img src=x onerror=alert(1)>", template: "blank" });
    expect(r.status).toBe(201);
    expect(r.headers["content-type"]).toMatch(/application\/json/);
  });

  it("refuses a body bigger than the limit", async () => {
    const big = { baseRevision: 1, name: "x".repeat(26 * 1024 * 1024) };
    const r = await people.owner.put(`/api/projects/${projectId}`).send(big);
    expect(r.status).toBe(413);
  });
});
