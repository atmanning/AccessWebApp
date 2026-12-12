import fs from "node:fs";
import Stripe from "stripe";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "./app.js";
import { openDatabase } from "./db.js";
import { createExporter, createLimiter } from "./export.js";
import { createImporter } from "./accessImport.js";
import { createSecretBox } from "./mysql.js";

const here = path.dirname(fileURLToPath(import.meta.url));
// Works from both server/src (tsx) and server/dist/server/src (compiled).
const repoRoot = path.resolve(here, here.includes(`${path.sep}dist${path.sep}`) ? "../../../.." : "../..");

const env = process.env;
const production = env.NODE_ENV === "production";
const port = Number(env.PORT ?? 3001);
const dataDir = env.DATA_DIR ?? path.join(repoRoot, "data");

const db = openDatabase(path.join(dataDir, "access-web.db"));
const javaTool = {
  javaBin: env.JAVA_BIN ?? "java",
  jarPath: env.EXPORTER_JAR ?? path.join(repoRoot, "exporter/target/access-exporter.jar"),
  timeoutMs: Number(env.EXPORT_TIMEOUT_MS ?? 60_000),
  maxConcurrent: Number(env.EXPORT_CONCURRENCY ?? 2),
  maxHeap: env.EXPORT_MAX_HEAP ?? "512m",
};
// Imports and exports both start Java, so they share one concurrency limit.
const javaLimit = createLimiter(javaTool.maxConcurrent);
const exportAccdb = createExporter(javaTool, javaLimit);
const importAccess = createImporter(javaTool, javaLimit);

// Written by `npm run build` (scripts/write-build-info.mjs); Render also says which commit it deployed.
let build: { commit?: string | null; builtAt?: string | null } = {};
try {
  build = JSON.parse(fs.readFileSync(path.join(repoRoot, "server/dist/build-info.json"), "utf8"));
} catch {
  /* development: not built */
}

const app = createApp({
  version: { commit: build.commit || env.RENDER_GIT_COMMIT || null, builtAt: build.builtAt ?? null, startedAt: new Date().toISOString() },
  db,
  // Pictures in Image fields, per database (default 200 MB).
  images: { maxBytesPerProject: Number(env.IMAGE_QUOTA_MB ?? 200) * 1024 * 1024 },
  exportAccdb,
  importAccess,
  connections: {
    secrets: createSecretBox(dataDir, env.CONNECTION_SECRET),
    // Self-hosted installs that need databases on their own network can turn this on.
    allowPrivateHosts: env.ALLOW_PRIVATE_DB_HOSTS === "true",
  },
  secureCookies: env.SECURE_COOKIES ? env.SECURE_COOKIES === "true" : production,
  staticDir: env.STATIC_DIR ?? path.join(repoRoot, "web/dist"),
  trustProxy: env.TRUST_PROXY === "true",
  // Who can open the admin page; when not set, the first account registered.
  adminEmails: (env.ADMIN_EMAILS ?? "").split(",").filter((e) => e.trim()),
  teacherEmails: (env.TEACHER_EMAILS ?? "").split(",").filter((e) => e.trim()),
  logDays: Number(env.ACTIVITY_LOG_DAYS ?? 90) || 90,
  // Shown in the Usage Policy as who to contact about it or to report misuse.
  contact: env.CONTACT_EMAIL?.trim() || null,
  // The Advanced plan's subscriptions; without a key, only the admin can turn advanced features on.
  billing: {
    stripe: env.STRIPE_SECRET_KEY ? new Stripe(env.STRIPE_SECRET_KEY) : null,
    webhookSecret: env.STRIPE_WEBHOOK_SECRET || null,
    priceId: env.STRIPE_PRICE_ID || null,
    mode: env.STRIPE_SECRET_KEY ? (/^(sk|rk)_live_/.test(env.STRIPE_SECRET_KEY) ? "live" : "test") : null,
  },
  // Sign in with Google; off unless both are set (Google Cloud Console → APIs & Services → Credentials).
  ...(env.GOOGLE_CLIENT_ID?.trim() && env.GOOGLE_CLIENT_SECRET?.trim()
    ? {
        google: {
          clientId: env.GOOGLE_CLIENT_ID.trim(),
          clientSecret: env.GOOGLE_CLIENT_SECRET.trim(),
          // Google sends people back to the address they signed in from (both must be in the console);
          // GOOGLE_REDIRECT_BASE fixes it when the server can't tell (behind an unusual proxy).
          publicUrl: env.GOOGLE_REDIRECT_BASE?.trim() || undefined,
        },
      }
    : {}),
  // The AI assistant (describe a query or a database); off without a key.
  ai: {
    apiKey: env.ANTHROPIC_API_KEY?.trim() || null,
    model: env.AI_MODEL?.trim() || "claude-sonnet-5-5",
    baseUrl: env.AI_API_URL?.trim() || undefined,
    dailyLimit: Number(env.AI_DAILY_LIMIT ?? 50) || 50,
  },
});

// HOST=127.0.0.1 accepts connections from this computer only (the local launchers set it).
const host = env.HOST?.trim() || undefined;
// On Render the server runs inside Render's container on port 10000; people reach it at the site's
// public address (RENDER_EXTERNAL_URL), so that's the one to show, not localhost.
const publicUrl = env.RENDER_EXTERNAL_URL?.trim() || env.PUBLIC_URL?.trim();
const onListening = () =>
  console.log(
    publicUrl
      ? `Access Web is running. Open it at ${publicUrl} (port ${port} inside the server).`
      : `Access Web listening on http://${host && host !== "0.0.0.0" ? host : "localhost"}:${port}`,
  );
const server = host ? app.listen(port, host, onListening) : app.listen(port, onListening);
const shutdown = () => server.close(() => { db.close(); process.exit(0); });
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
