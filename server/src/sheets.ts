/**
 * /api/sheets — reads a Google Sheet that's shared with "anyone with the link" (or published to the
 * web) as CSV, for linked tables and imports. No Google sign-in is involved: only sheets anyone
 * could open are readable. Only docs.google.com addresses are fetched.
 *
 *   POST /api/sheets/csv { url } → { csv, title }
 */
import { Router } from "express";
import { z } from "zod";
import { requireUser } from "./auth.js";
import { parseSheetUrl, sheetCsvUrl, type SheetCsv } from "../../shared/sheets.js";

export interface SheetsOptions {
  /** For tests. */
  fetchImpl?: typeof fetch;
  maxBytes?: number;
  /** Seconds a sheet's data is reused (several queries in a row read it once). */
  cacheSeconds?: number;
  /** Reads per person per minute. */
  perMinute?: number;
}

export class SheetError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

const NOT_SHARED =
  "That sheet isn't shared publicly. In Google Sheets, choose Share → General access → \"Anyone with the link\" (Viewer), then try again.";

/** The download's file name, e.g. `attachment; filename="Class list - Sheet1.csv"; filename*=UTF-8''…`. */
function titleOf(disposition: string | null): string | null {
  if (!disposition) return null;
  const star = disposition.match(/filename\*=UTF-8''([^;]+)/i);
  let name: string | null = null;
  if (star) {
    try {
      name = decodeURIComponent(star[1]);
    } catch {
      /* fall through */
    }
  }
  name ??= disposition.match(/filename="([^"]+)"/i)?.[1] ?? null;
  return name ? name.replace(/\.csv$/i, "").trim().slice(0, 200) || null : null;
}

async function readCapped(r: globalThis.Response, max: number): Promise<string> {
  if (!r.body) return r.text();
  const reader = r.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      throw new SheetError(413, `That sheet is larger than ${Math.round(max / 1024 / 1024)} MB. Link or import a smaller tab, or download it as CSV and import the file.`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8").replace(/^﻿/, "");
}

export function sheetsRouter(opts: SheetsOptions = {}) {
  const router = Router();
  const doFetch = opts.fetchImpl ?? fetch;
  const max = opts.maxBytes ?? 10 * 1024 * 1024;
  const ttl = (opts.cacheSeconds ?? 60) * 1000;
  const perMinute = opts.perMinute ?? 60;
  const cache = new Map<string, { at: number; data: SheetCsv }>();
  const recent = new Map<string, number[]>();

  async function read(url: string): Promise<SheetCsv> {
    const ref = parseSheetUrl(url);
    if (!ref) throw new SheetError(400, "That isn't a Google Sheets address. Copy it from the address bar while the sheet is open (it starts https://docs.google.com/spreadsheets/).");
    const src = sheetCsvUrl(ref);
    const hit = cache.get(src);
    if (hit && Date.now() - hit.at < ttl) return hit.data;
    let r: globalThis.Response;
    try {
      r = await doFetch(src, { redirect: "follow", signal: AbortSignal.timeout(30_000), headers: { accept: "text/csv,*/*" } });
    } catch {
      throw new SheetError(502, "Google Sheets didn't answer. Please try again in a moment.");
    }
    if (r.status === 401 || r.status === 403) throw new SheetError(403, NOT_SHARED);
    if (r.status === 404) throw new SheetError(404, "That sheet wasn't found. It may have been deleted, or the address is incomplete.");
    if (r.status === 400 && ref.gid) throw new SheetError(404, "That tab wasn't found in the sheet. Open the tab you want and copy the address again.");
    if (!r.ok) throw new SheetError(502, `Google Sheets couldn't send that sheet (status ${r.status}). Please try again.`);
    const type = r.headers.get("content-type") ?? "";
    // A private sheet answers with Google's sign-in page rather than an error.
    if (/text\/html/i.test(type) || /accounts\.google\.com/.test(r.url)) {
      await r.body?.cancel().catch(() => {});
      throw new SheetError(403, NOT_SHARED);
    }
    const data: SheetCsv = { csv: await readCapped(r, max), title: titleOf(r.headers.get("content-disposition")) };
    cache.set(src, { at: Date.now(), data });
    if (cache.size > 200) for (const [k, v] of cache) if (Date.now() - v.at >= ttl || cache.size > 200) cache.delete(k);
    return data;
  }

  router.use(requireUser);
  router.post("/csv", async (req, res) => {
    const body = z.object({ url: z.string().max(2000), fresh: z.boolean().optional() }).safeParse(req.body);
    if (!body.success) return void res.status(400).json({ error: "Paste the sheet's address." });
    const id = req.user!.id;
    const now = Date.now();
    const times = (recent.get(id) ?? []).filter((t) => now - t < 60_000);
    if (times.length >= perMinute) return void res.status(429).json({ error: "That's a lot of sheet reads in a minute. Please wait a moment and try again." });
    times.push(now);
    recent.set(id, times);
    try {
      if (body.data.fresh) {
        const ref = parseSheetUrl(body.data.url);
        if (ref) cache.delete(sheetCsvUrl(ref));
      }
      res.json(await read(body.data.url));
    } catch (e) {
      if (e instanceof SheetError) return void res.status(e.status).json({ error: e.message });
      console.error("Reading a Google Sheet failed", e);
      res.status(500).json({ error: "Something went wrong reading that sheet. Please try again." });
    }
  });
  return router;
}
