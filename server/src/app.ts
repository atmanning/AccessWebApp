import express, { type NextFunction, type Request, type Response } from "express";
import { publicReportsReadRouter, publicReportsRouter } from "./publicReports.js";
import cookieParser from "cookie-parser";
import helmet from "helmet";
import fs from "node:fs";
import path from "node:path";
import { ZodError } from "zod";
import type { DB } from "./db.js";
import { authRouter, loadUser } from "./auth.js";
import { activityMiddleware, createActivityLog } from "./activity.js";
import { adminCheck, adminRouter } from "./admin.js";
import { createPlans, planGate } from "./plans.js";
import { createBilling, type BillingOptions } from "./billing.js";
import { aiRouter, type AiOptions } from "./ai.js";
import { sheetsRouter, type SheetsOptions } from "./sheets.js";
import { googleRouter, type GoogleOptions } from "./google.js";
import { projectsRouter, publicRouter, type ImportAccess } from "./projects.js";
import { connectionsRouter, type ConnectionsOptions } from "./connections.js";
import { imagesRouter, publicImagesRouter, type ImageOptions } from "./images.js";
import type { ProjectDoc, VersionInfo } from "../../shared/model.js";

export interface AppOptions {
  db: DB;
  exportAccdb: (doc: ProjectDoc) => Promise<Buffer & { notes?: string[] }>;
  importAccess: ImportAccess;
  connections: ConnectionsOptions;
  images?: ImageOptions;
  secureCookies: boolean;
  /** Built web app to serve (web/dist). Omit in development; Vite serves it. */
  staticDir?: string;
  trustProxy?: boolean;
  /** Which build is running (GET /api/version). */
  version?: VersionInfo;
  /** Who can open the admin page (ADMIN_EMAILS); empty = the first account registered. */
  adminEmails?: string[];
  /** How long the activity log keeps lines (default 90 days). */
  logDays?: number;
  /** Who to contact about the Usage Policy or misuse (CONTACT_EMAIL), shown in the policy. */
  contact?: string | null;
  /** Stripe, for the Advanced plan (STRIPE_SECRET_KEY…); without it, only the admin can turn features on. */
  billing?: BillingOptions;
  /** Sign in with Google (GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET); off without them. */
  google?: GoogleOptions;
  /** The AI assistant (ANTHROPIC_API_KEY…); off without a key. */
  ai?: AiOptions;
  /** Reading Google Sheets shared with anyone with the link (tests pass a fake fetch). */
  sheets?: SheetsOptions;
}

const PERMISSIONS_POLICY = [
  "camera=(self)",
  "fullscreen=(self)",
  "clipboard-write=(self)",
  ...["microphone", "geolocation", "payment", "usb", "serial", "bluetooth", "midi", "magnetometer", "gyroscope", "accelerometer", "display-capture"].map((f) => `${f}=()`),
].join(", ");

/** Addresses the web app's page is served at. */
const APP_PAGES = /^\/(policy|admin|r\/[A-Za-z0-9_-]{16,64})?\/?$/;

/** The HTTP methods the app answers. */
const ALLOWED_METHODS = ["GET", "HEAD", "POST", "PUT", "DELETE"];

export function createApp(opts: AppOptions) {
  const app = express();
  if (opts.trustProxy) app.set("trust proxy", 1);
  app.disable("x-powered-by");
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          // sql.js runs SQLite as WebAssembly in the browser.
          "script-src": ["'self'", "'wasm-unsafe-eval'"],
          "img-src": ["'self'", "data:"],
          // Only force HTTPS sub-requests when the site is actually served over HTTPS.
          "upgrade-insecure-requests": opts.secureCookies ? [] : null,
        },
      },
    }),
  );
  // Only the methods the app uses. Everything else (OPTIONS, TRACE, PATCH, WebDAV…) is refused with
  // 405 before any route sees it. The app never answers cross-origin preflights, so OPTIONS isn't needed.
  app.use((req, res, next) => {
    if (ALLOWED_METHODS.includes(req.method)) return next();
    // OPTIONS is how clients ask which methods there are: refuse it without listing them.
    if (req.method !== "OPTIONS") res.set("Allow", req.path.startsWith("/api/") ? ALLOWED_METHODS.join(", ") : "GET, HEAD");
    res.status(405).json({ error: "Method not allowed." });
  });
  // Browser features: only the camera (Scan station), full screen and copying to the clipboard are used.
  app.use((_req, res, next) => {
    res.set("Permissions-Policy", PERMISSIONS_POLICY);
    next();
  });
  // Account and database data is never kept by a browser or proxy cache (routes that serve
  // fixed content, like pictures, set their own caching).
  app.use("/api", (_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  const logDays = opts.logDays ?? 90;
  const activityLog = createActivityLog(opts.db, { retentionDays: logDays });
  const isAdmin = adminCheck(opts.db, opts.adminEmails ?? []);
  const plans = createPlans(opts.db, isAdmin, opts.ai?.dailyLimit, !!opts.ai?.apiKey);
  const billingOpts: BillingOptions = opts.billing ?? { stripe: null, webhookSecret: null, priceId: null };
  const billing = createBilling(opts.db, plans, { ...billingOpts, log: activityLog, isAdmin });
  // Stripe signs the raw body, so its webhook comes before the JSON parser.
  app.use("/api/billing/webhook", billing.webhook);

  app.use(express.json({ limit: "25mb" }));
  app.use(cookieParser());
  app.use(loadUser(opts.db));
  app.use(activityMiddleware(opts.db, activityLog));

  // CSRF defence: state-changing API calls must be JSON or carry X-Requested-With. A cross-site
  // HTML form can do neither, and fetch() from another origin would need a CORS preflight we never grant.
  // Session cookies are also SameSite=Lax.
  app.use("/api", (req, res, next) => {
    const mutating = ["POST", "PUT", "DELETE", "PATCH"].includes(req.method);
    if (mutating && !req.is("application/json") && !req.get("X-Requested-With")) {
      res.status(415).json({ error: "Requests must be JSON." });
      return;
    }
    next();
  });

  app.get("/api/health", (_req, res) => res.json({ ok: true }));
  const version: VersionInfo = opts.version ?? { commit: null, builtAt: null, startedAt: new Date().toISOString() };
  app.get("/api/version", (_req, res) => res.json(version));
  if (opts.google) app.use("/api/auth/google", googleRouter(opts.db, { ...opts.google, secureCookies: opts.secureCookies, contact: opts.contact ?? null }));
  app.use("/api/auth", authRouter(opts.db, { secureCookies: opts.secureCookies, isAdmin, contact: opts.contact ?? null, google: !!opts.google }));
  app.use("/api/admin", adminRouter(opts.db, { isAdmin, logDays, log: activityLog, plans, billing: billingOpts, priceLabel: billing.price, exportAccdb: opts.exportAccdb }));
  app.use("/api/billing", billing.router);
  // Advanced features (sharing, public links, MySQL, Access files) for people whose plan has them.
  app.use("/api/ai", aiRouter(opts.db, plans, opts.ai ?? { apiKey: null, model: "", dailyLimit: 0 }));
  app.use(planGate(opts.db, plans));
  app.use("/api/sheets", sheetsRouter(opts.sheets));
  app.use("/api/projects/:id/connections", connectionsRouter(opts.db, opts.connections));
  app.use("/api/projects/:id/images", imagesRouter(opts.db, opts.images ?? { maxBytesPerProject: 200 * 1024 * 1024 }));
  app.use("/api/public/:id/images", publicImagesRouter(opts.db));
  app.use("/api/projects/:id/public-reports", publicReportsRouter(opts.db));
  app.use("/api/public-reports", publicReportsReadRouter(opts.db));
  app.use("/api/projects", projectsRouter(opts.db, opts.exportAccdb, opts.importAccess));
  app.use("/api/public", publicRouter(opts.db));
  app.use("/api", (_req, res) => res.status(404).json({ error: "That isn't something this server can do. Try reloading the page." }));

  if (opts.staticDir && fs.existsSync(opts.staticDir)) {
    app.use(express.static(opts.staticDir, { index: false, maxAge: "1h" }));
    // The app's own pages: home (?db=…), the Usage Policy, the admin page and public reports (/r/<token>).
    // Any other address (/.env, /docs, /metrics, a missing /assets/x.js…) is a plain 404 rather than
    // the app's page, so nothing looks like it's there when it isn't.
    app.get(APP_PAGES, (_req, res) => res.set("Cache-Control", "no-store").sendFile(path.join(opts.staticDir!, "index.html")));
    app.get(/^\/(?!api\/)/, (_req, res) => res.status(404).type("text/plain").send("Not found"));
    // The pages are only read.
    app.use((req, res, next) => {
      if (req.path.startsWith("/api/")) return next();
      res.set("Allow", "GET, HEAD").status(405).json({ error: "Method not allowed." });
    });
  }

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    // For the admin page's activity log (server errors only; the person sees a plain message).
    res.locals.errorMessage = err instanceof Error ? err.message : String(err);
    if (err instanceof ZodError) {
      res.status(400).json({ error: err.issues[0]?.message ?? "Something in that request wasn't right. Please try again." });
      return;
    }
    const status = (err as { status?: number }).status;
    // Errors from reading the request body (express), in plain words.
    const type = (err as { type?: string }).type;
    if (type === "entity.too.large") {
      res.status(413).json({ error: "That's too much to save at once (over 25 MB). Large pictures or imports are the usual cause; try removing some." });
      return;
    }
    if (type === "entity.parse.failed") {
      res.status(400).json({ error: "That request couldn't be read. Please reload the page and try again." });
      return;
    }
    if (status && status >= 400 && status < 500) {
      res.status(status).json({ error: (err as Error).message });
      return;
    }
    // Stripe answered with an error (a bad key, a deleted price…): say so plainly.
    if ((err as { type?: string }).type?.startsWith?.("Stripe")) {
      res.status(502).json({ error: `Stripe said: ${(err as Error).message}` });
      return;
    }
    console.error(err);
    // The details go to the server log; people get a plain message.
    res.status(500).json({ error: "Something went wrong on the server. Please try again in a moment; your work up to the last save is safe." });
  });

  return app;
}
