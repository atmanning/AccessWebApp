/**
 * Sign in (and sign up) with Google: the OpenID Connect authorization-code flow.
 *
 *   GET /api/auth/google            → Google's account chooser (with a one-time state, in a cookie)
 *   GET /api/auth/google/callback   → back from Google: code → ID token → account → session → home
 *
 * An existing account with the same (verified) Google email is signed in and linked; otherwise a new
 * account is made, without a password, and asked to agree to the Usage Policy as it opens.
 * Off unless GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are set.
 */
import crypto from "node:crypto";
import { Router, type Request, type Response } from "express";
import type { DB } from "./db.js";
import { createSession, NO_PASSWORD, suspendedMessage } from "./auth.js";

export interface GoogleOptions {
  clientId: string;
  clientSecret: string;
  /** The site's address (https://…), for the redirect Google sends people back to; else from the request. */
  publicUrl?: string;
  /** For tests. */
  fetchImpl?: typeof fetch;
}

const STATE_COOKIE = "g_state";
const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";

interface IdClaims {
  iss: string;
  aud: string;
  sub: string;
  email?: string;
  email_verified?: boolean | string;
  name?: string;
  given_name?: string;
  nonce?: string;
  exp: number;
}

/** The ID token's claims. It came straight from Google's token endpoint over HTTPS, so (as Google's
 *  documentation allows for this flow) its contents are trusted after checking who it's for. */
function claimsOf(idToken: string): IdClaims {
  const part = idToken.split(".")[1];
  if (!part) throw new Error("no ID token");
  return JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as IdClaims;
}

export function googleRouter(db: DB, opts: GoogleOptions & { secureCookies: boolean; contact?: string | null }) {
  const router = Router();
  const doFetch = opts.fetchImpl ?? fetch;
  const redirectUri = (req: Request) => `${(opts.publicUrl ?? `${req.protocol}://${req.get("host")}`).replace(/\/$/, "")}/api/auth/google/callback`;
  /** Back to the app, with a message for the sign-in page when something went wrong. */
  const back = (res: Response, error?: string) => res.redirect(error ? `/?signin_error=${encodeURIComponent(error)}` : "/");

  router.get("/", (req, res) => {
    const state = crypto.randomBytes(24).toString("base64url");
    const nonce = crypto.randomBytes(24).toString("base64url");
    res.cookie(STATE_COOKIE, `${state}.${nonce}`, { httpOnly: true, sameSite: "lax", secure: opts.secureCookies, maxAge: 10 * 60_000, path: "/api/auth/google" });
    const params = new URLSearchParams({
      client_id: opts.clientId,
      redirect_uri: redirectUri(req),
      response_type: "code",
      scope: "openid email profile",
      state,
      nonce,
      prompt: "select_account",
    });
    res.redirect(`${AUTH_URL}?${params}`);
  });

  router.get("/callback", async (req, res) => {
    const [state, nonce] = String(req.cookies?.[STATE_COOKIE] ?? "").split(".");
    res.clearCookie(STATE_COOKIE, { path: "/api/auth/google" });
    if (req.query.error) return back(res, req.query.error === "access_denied" ? "Google sign-in was cancelled." : "Google sign-in didn't work. Please try again.");
    if (!state || req.query.state !== state || typeof req.query.code !== "string") return back(res, "That Google sign-in had expired. Please try again.");

    let claims: IdClaims;
    try {
      const r = await doFetch(TOKEN_URL, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ code: req.query.code, client_id: opts.clientId, client_secret: opts.clientSecret, redirect_uri: redirectUri(req), grant_type: "authorization_code" }),
        signal: AbortSignal.timeout(15_000),
      });
      const body = (await r.json()) as { id_token?: string; error?: string; error_description?: string };
      if (!r.ok || !body.id_token) throw new Error(body.error_description ?? body.error ?? `status ${r.status}`);
      claims = claimsOf(body.id_token);
    } catch (e) {
      console.error("Google sign-in failed", (e as Error).message);
      return back(res, "Google sign-in didn't work. Please try again.");
    }
    const issuerOk = claims.iss === "https://accounts.google.com" || claims.iss === "accounts.google.com";
    if (!issuerOk || claims.aud !== opts.clientId || claims.exp * 1000 < Date.now() || claims.nonce !== nonce) return back(res, "Google sign-in couldn't be checked. Please try again.");
    const email = claims.email?.trim().toLowerCase();
    if (!email || !(claims.email_verified === true || claims.email_verified === "true")) return back(res, "Your Google account's email isn't verified, so it can't be used to sign in.");

    type Row = { id: string; suspended_at: string | null; google_sub: string | null };
    let user = (db.prepare("SELECT id, suspended_at, google_sub FROM users WHERE google_sub = ?").get(claims.sub) as Row | undefined) ?? (db.prepare("SELECT id, suspended_at, google_sub FROM users WHERE email = ?").get(email) as Row | undefined);
    if (user?.google_sub && user.google_sub !== claims.sub) return back(res, "That email is linked to a different Google account.");
    if (user?.suspended_at) return back(res, suspendedMessage(opts.contact ?? null));
    if (user && !user.google_sub) db.prepare("UPDATE users SET google_sub = ? WHERE id = ?").run(claims.sub, user.id);
    (req as Request & { googleSignIn?: "new" | "existing" }).googleSignIn = user ? "existing" : "new";
    if (!user) {
      const id = crypto.randomUUID();
      const name = (claims.name || claims.given_name || email.split("@")[0]).slice(0, 100);
      // Agreeing to the Usage Policy happens as the app opens (policy_version is left empty).
      db.prepare("INSERT INTO users (id, email, name, password_hash, created_at, google_sub) VALUES (?, ?, ?, ?, ?, ?)").run(id, email, name, NO_PASSWORD, new Date().toISOString(), claims.sub);
      user = { id, suspended_at: null, google_sub: claims.sub };
    }
    createSession(db, res, user.id, opts.secureCookies);
    res.locals.activityUser = user.id;
    back(res);
  });

  return router;
}
