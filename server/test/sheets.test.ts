import { describe, expect, it } from "vitest";
import request from "supertest";
import os from "node:os";
import path from "node:path";
import { createApp } from "../src/app.js";
import { openDatabase } from "../src/db.js";
import { createExporter } from "../src/export.js";
import { createImporter } from "../src/accessImport.js";
import { createSecretBox } from "../src/mysql.js";
import type { SheetsOptions } from "../src/sheets.js";
import { parseSheetUrl, sheetCsvUrl } from "../../shared/sheets.js";

const javaTool = { javaBin: "java", jarPath: "none.jar", timeoutMs: 1000, maxConcurrent: 1, maxHeap: "64m" };
const SHEET = "https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz_0123456789/edit#gid=42";

function makeApp(fetchImpl: typeof fetch, extra: Partial<SheetsOptions> = {}) {
  return createApp({
    connections: { secrets: createSecretBox(path.join(os.tmpdir(), `aw-sh-${process.pid}`), "s"), allowPrivateHosts: true },
    db: openDatabase(":memory:"),
    exportAccdb: createExporter(javaTool),
    importAccess: createImporter(javaTool),
    secureCookies: false,
    sheets: { fetchImpl, ...extra },
  });
}

async function signedIn(app: ReturnType<typeof makeApp>) {
  const agent = request.agent(app);
  await agent.post("/api/auth/register").send({ email: "t@example.com", name: "T", password: "correct horse", acceptPolicy: true });
  return agent;
}

describe("Google Sheets addresses", () => {
  it("reads the sheet and tab from the usual address forms", () => {
    expect(parseSheetUrl(SHEET)).toEqual({ id: "1AbCdEfGhIjKlMnOpQrStUvWxYz_0123456789", gid: "42", published: false });
    expect(parseSheetUrl("https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/edit?usp=sharing")).toMatchObject({ gid: undefined });
    expect(parseSheetUrl("https://docs.google.com/spreadsheets/u/1/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/edit?gid=7#gid=7")?.gid).toBe("7");
    const pub = parseSheetUrl("https://docs.google.com/spreadsheets/d/e/2PACX-1vAbCdEfGhIjKl/pubhtml?gid=3")!;
    expect(sheetCsvUrl(pub)).toBe("https://docs.google.com/spreadsheets/d/e/2PACX-1vAbCdEfGhIjKl/pub?output=csv&gid=3");
    expect(sheetCsvUrl(parseSheetUrl(SHEET)!)).toBe("https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz_0123456789/export?format=csv&gid=42");
    // Only Google Sheets, over HTTPS.
    expect(parseSheetUrl("https://evil.example/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/edit")).toBeNull();
    expect(parseSheetUrl("http://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/edit")).toBeNull();
    expect(parseSheetUrl("https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/edit")).toBeNull();
    expect(parseSheetUrl("not a url")).toBeNull();
  });
});

describe("/api/sheets/csv", () => {
  it("reads a public sheet as CSV, with its name, and reuses it briefly", async () => {
    const asked: string[] = [];
    const app = makeApp((async (url: string) => {
      asked.push(url);
      return new Response("﻿Name,Age\nAnn,12\n", {
        status: 200,
        headers: { "content-type": "text/csv", "content-disposition": `attachment; filename="Class list - Sheet1.csv"; filename*=UTF-8''Class%20list%20-%20Sheet1.csv` },
      });
    }) as unknown as typeof fetch);
    const agent = await signedIn(app);
    const r = await agent.post("/api/sheets/csv").send({ url: SHEET });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ csv: "Name,Age\nAnn,12\n", title: "Class list - Sheet1" });
    await agent.post("/api/sheets/csv").send({ url: SHEET });
    expect(asked).toEqual(["https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz_0123456789/export?format=csv&gid=42"]);
    await agent.post("/api/sheets/csv").send({ url: SHEET, fresh: true });
    expect(asked).toHaveLength(2);
  });

  it("explains how to share a private sheet, and refuses other addresses", async () => {
    let fetched = 0;
    const app = makeApp((async () => {
      fetched++;
      return new Response("<html>Sign in</html>", { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
    }) as unknown as typeof fetch);
    const agent = await signedIn(app);
    const r = await agent.post("/api/sheets/csv").send({ url: SHEET });
    expect(r.status).toBe(403);
    expect(r.body.error).toMatch(/Anyone with the link/);
    const bad = await agent.post("/api/sheets/csv").send({ url: "https://127.0.0.1/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/edit" });
    expect(bad.status).toBe(400);
    expect(fetched).toBe(1);
  });

  it("needs a signed-in person, limits size and how often", async () => {
    const app = makeApp((async () => new Response("x".repeat(5000), { status: 200, headers: { "content-type": "text/csv" } })) as unknown as typeof fetch, { maxBytes: 1000, perMinute: 2 });
    expect((await request(app).post("/api/sheets/csv").set("X-Requested-With", "fetch").send({ url: SHEET })).status).toBe(401);
    const agent = await signedIn(app);
    expect((await agent.post("/api/sheets/csv").send({ url: SHEET })).status).toBe(413);
    expect((await agent.post("/api/sheets/csv").send({ url: SHEET })).status).toBe(413);
    expect((await agent.post("/api/sheets/csv").send({ url: SHEET })).status).toBe(429);
  });
});
