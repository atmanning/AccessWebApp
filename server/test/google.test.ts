import { describe, expect, it } from "vitest";
import request from "supertest";
import os from "node:os";
import path from "node:path";
import { createApp } from "../src/app.js";
import { openDatabase } from "../src/db.js";
import { createExporter } from "../src/export.js";
import { createImporter } from "../src/accessImport.js";
import { createSecretBox } from "../src/mysql.js";

const javaTool = { javaBin: "java", jarPath: "none.jar", timeoutMs: 1000, maxConcurrent: 1, maxHeap: "64m" };
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");

function makeApp(claims: (nonce: string) => Record<string, unknown>) {
  let nonce = "";
  const fetchImpl = (async (_url: string, init: { body: URLSearchParams }) => {
    expect(init.body.get("client_secret")).toBe("secret");
    return new Response(JSON.stringify({ id_token: `${b64({ alg: "RS256" })}.${b64(claims(nonce))}.sig` }), { status: 200 });
  }) as unknown as typeof fetch;
  const app = createApp({
    connections: { secrets: createSecretBox(path.join(os.tmpdir(), `aw-g-${process.pid}`), "s"), allowPrivateHosts: true },
    db: openDatabase(":memory:"),
    exportAccdb: createExporter(javaTool),
    importAccess: createImporter(javaTool),
    secureCookies: false,
    google: { clientId: "cid.apps.googleusercontent.com", clientSecret: "secret", fetchImpl },
  });
  /** Goes to Google and back, as the browser would. */
  const signIn = async (agent = request.agent(app)) => {
    const go = await agent.get("/api/auth/google");
    expect(go.status).toBe(302);
    const url = new URL(go.headers.location);
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(url.searchParams.get("redirect_uri")).toMatch(/\/api\/auth\/google\/callback$/);
    nonce = url.searchParams.get("nonce")!;
    const back = await agent.get(`/api/auth/google/callback?code=abc&state=${url.searchParams.get("state")}`);
    return { agent, back };
  };
  return { app, signIn };
}

const good = (nonce: string) => ({ iss: "https://accounts.google.com", aud: "cid.apps.googleusercontent.com", sub: "g-123", email: "Ann@Gmail.com", email_verified: true, name: "Ann Lee", nonce, exp: Date.now() / 1000 + 600 });

describe("Sign in with Google", () => {
  it("makes an account on the first sign-in, then signs the same account in", async () => {
    const { app, signIn } = makeApp(good);
    expect((await request(app).get("/api/auth/policy")).body.google).toBe(true);
    const { agent, back } = await signIn();
    expect(back.status).toBe(302);
    expect(back.headers.location).toBe("/");
    const me = (await agent.get("/api/auth/me")).body.user;
    expect(me).toMatchObject({ email: "ann@gmail.com", name: "Ann Lee", needsPolicy: true });
    const again = await signIn();
    expect((await again.agent.get("/api/auth/me")).body.user.id).toBe(me.id);
    // No password to sign in with.
    const pw = await request(app).post("/api/auth/login").send({ email: "ann@gmail.com", password: "whatever123" });
    expect(pw.status).toBe(401);
    expect(pw.body.code).toBe("google");
  });

  it("links an account made with the same email", async () => {
    const { app, signIn } = makeApp(good);
    const reg = await request(app).post("/api/auth/register").send({ name: "Ann", email: "ann@gmail.com", password: "correct horse", acceptPolicy: true });
    const { agent } = await signIn();
    expect((await agent.get("/api/auth/me")).body.user).toMatchObject({ id: reg.body.user.id, name: "Ann" });
    // The password still works too.
    expect((await request(app).post("/api/auth/login").send({ email: "ann@gmail.com", password: "correct horse" })).status).toBe(200);
  });

  it("refuses unverified emails, other apps' tokens and stale or forged returns", async () => {
    const unverified = await makeApp((n) => ({ ...good(n), email_verified: false })).signIn();
    expect(decodeURIComponent(unverified.back.headers.location)).toMatch(/signin_error=.*isn't verified/);
    const otherApp = await makeApp((n) => ({ ...good(n), aud: "someone-else" })).signIn();
    expect(otherApp.back.headers.location).toMatch(/signin_error=/);
    const replay = await makeApp((n) => ({ ...good(n), nonce: n + "x" })).signIn();
    expect(replay.back.headers.location).toMatch(/signin_error=/);
    const { app } = makeApp(good);
    const forged = await request(app).get("/api/auth/google/callback?code=abc&state=guess");
    expect(decodeURIComponent(forged.headers.location)).toMatch(/expired/);
    expect((await replay.agent.get("/api/auth/me")).body.user).toBeNull();
  });
});
