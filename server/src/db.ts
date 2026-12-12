import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";

export type DB = Database.Database;

/**
 * Schema migrations, applied in order. Add new entries at the end; never edit
 * one that has shipped. `PRAGMA user_version` records how many have run.
 */
const MIGRATIONS: string[] = [
  `
  CREATE TABLE users (
    id            TEXT PRIMARY KEY,
    email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name          TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    created_at    TEXT NOT NULL
  );
  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL
  );
  CREATE INDEX sessions_user ON sessions(user_id);
  CREATE TABLE projects (
    id         TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name       TEXT NOT NULL,
    doc        TEXT NOT NULL,
    revision   INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX projects_user ON projects(user_id, updated_at DESC);
  `,
  // 2: sharing
  `
  ALTER TABLE projects ADD COLUMN link_access TEXT NOT NULL DEFAULT 'none' CHECK (link_access IN ('none', 'view', 'edit'));
  ALTER TABLE projects ADD COLUMN updated_by TEXT;
  CREATE TABLE project_shares (
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    permission TEXT NOT NULL CHECK (permission IN ('view', 'edit')),
    created_at TEXT NOT NULL,
    PRIMARY KEY (project_id, user_id)
  );
  CREATE INDEX project_shares_user ON project_shares(user_id);
  -- Databases a user opened through an "anyone with the link" share, so they appear in Shared with me.
  CREATE TABLE project_opens (
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    opened_at  TEXT NOT NULL,
    PRIMARY KEY (user_id, project_id)
  );
  `,
  // 3: external MySQL connections (passwords encrypted with the server's connection key)
  `
  CREATE TABLE connections (
    id           TEXT PRIMARY KEY,
    project_id   TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name         TEXT NOT NULL,
    host         TEXT NOT NULL,
    port         INTEGER NOT NULL,
    database     TEXT NOT NULL,
    username     TEXT NOT NULL,
    password_enc TEXT NOT NULL,
    ssl          TEXT NOT NULL CHECK (ssl IN ('off', 'required', 'verify')),
    created_by   TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at   TEXT NOT NULL,
    updated_at   TEXT NOT NULL
  );
  CREATE INDEX connections_project ON connections(project_id);
  `,
  // 4: public viewing: anyone with the link, signed in or not, can view (no export or copy)
  `
  ALTER TABLE projects ADD COLUMN public_view INTEGER NOT NULL DEFAULT 0;
  `,
  // 5: pictures in Image fields, kept apart from the database document (it holds their ids)
  `
  CREATE TABLE images (
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    id         TEXT NOT NULL,
    mime       TEXT NOT NULL,
    size       INTEGER NOT NULL,
    data       BLOB NOT NULL,
    created_by TEXT,
    created_at TEXT NOT NULL,
    PRIMARY KEY (project_id, id)
  );
  `,
  // 6: public report links: a copy of one report's rows (only what it shows), readable by anyone with the link
  `
  CREATE TABLE public_reports (
    token      TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    report_id  TEXT NOT NULL,
    snapshot   TEXT NOT NULL,
    created_by TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (project_id, report_id)
  );
  `,
  // 7: the admin page: when each person was last active, and a log of actions (never table contents)
  `
  ALTER TABLE users ADD COLUMN last_seen_at TEXT;
  CREATE TABLE activity (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    at           TEXT NOT NULL,
    first_at     TEXT NOT NULL,
    count        INTEGER NOT NULL DEFAULT 1,
    user_id      TEXT,
    email        TEXT,
    action       TEXT NOT NULL,
    project_id   TEXT,
    project_name TEXT,
    detail       TEXT,
    ip           TEXT
  );
  CREATE INDEX activity_at ON activity(at);
  CREATE INDEX activity_user ON activity(user_id, id);
  CREATE INDEX activity_action ON activity(action, id);
  `,
  // 8: the Usage Policy (which version each person agreed to, and when) and suspended accounts
  `
  ALTER TABLE users ADD COLUMN policy_version TEXT;
  ALTER TABLE users ADD COLUMN policy_accepted_at TEXT;
  ALTER TABLE users ADD COLUMN suspended_at TEXT;
  ALTER TABLE users ADD COLUMN suspended_reason TEXT;
  `,
  // 9: plans: features the admin enabled for someone, their Stripe subscription, and site settings
  `
  ALTER TABLE users ADD COLUMN features TEXT;
  ALTER TABLE users ADD COLUMN stripe_customer_id TEXT;
  ALTER TABLE users ADD COLUMN stripe_subscription_id TEXT;
  ALTER TABLE users ADD COLUMN plan_status TEXT;
  ALTER TABLE users ADD COLUMN plan_renews_at TEXT;
  ALTER TABLE users ADD COLUMN plan_cancel_at_period_end INTEGER NOT NULL DEFAULT 0;
  CREATE INDEX users_stripe_customer ON users(stripe_customer_id);
  CREATE TABLE settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  `,
  // 10: the AI assistant: how many requests each person made each day (for the daily limit)
  `
  CREATE TABLE ai_usage (
    user_id TEXT NOT NULL,
    day     TEXT NOT NULL,
    count   INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, day)
  );
  `,
  // 11: the AI assistant's free requests for people without the plan (period: "all", or "2026-11" when monthly)
  `
  CREATE TABLE ai_free (
    user_id TEXT PRIMARY KEY,
    period  TEXT NOT NULL,
    used    INTEGER NOT NULL DEFAULT 0
  );
  `,
  // 12: when an admin last looked at someone's server errors (newer ones show in bright red)
  `
  CREATE TABLE admin_error_views (
    user_id TEXT PRIMARY KEY,
    seen_at TEXT NOT NULL
  );
  `,
  // 13: copies people sent to the site admins for support (with their agreement, after an error)
  `
  CREATE TABLE support_copies (
    id         TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    project_id TEXT,
    name       TEXT NOT NULL,
    doc        TEXT NOT NULL,
    error      TEXT,
    note       TEXT,
    created_at TEXT NOT NULL,
    opened_at  TEXT
  );
  CREATE INDEX support_copies_user ON support_copies (user_id, created_at);
  `,
  // 14: Sign in with Google: the Google account's id (an account made with Google has no password)
  `
  ALTER TABLE users ADD COLUMN google_sub TEXT;
  CREATE UNIQUE INDEX users_google_sub ON users (google_sub) WHERE google_sub IS NOT NULL;
  `,
  // 15: Learn: classes (a teacher and a join code), students' lesson progress, quiz answers and reflections
  `
  CREATE TABLE teachers (
    user_id    TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    granted_at TEXT NOT NULL
  );
  CREATE TABLE classes (
    id          TEXT PRIMARY KEY,
    teacher_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name        TEXT NOT NULL,
    join_code   TEXT NOT NULL UNIQUE,
    settings    TEXT NOT NULL,
    created_at  TEXT NOT NULL,
    archived_at TEXT
  );
  CREATE INDEX classes_teacher ON classes(teacher_id);
  CREATE TABLE class_members (
    class_id   TEXT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    joined_at  TEXT NOT NULL,
    -- The teacher's per-student difficulty (NULL = the class's).
    difficulty TEXT,
    PRIMARY KEY (class_id, user_id)
  );
  CREATE INDEX class_members_user ON class_members(user_id);
  CREATE TABLE learn_progress (
    class_id     TEXT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
    user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    lesson_id    TEXT NOT NULL,
    project_id   TEXT,
    -- Finished steps: { stepId: { at, hints, secs } }
    steps        TEXT NOT NULL DEFAULT '{}',
    -- Hints opened per step: { stepId: n }
    step_hints   TEXT NOT NULL DEFAULT '{}',
    hints        INTEGER NOT NULL DEFAULT 0,
    started_at   TEXT NOT NULL,
    completed_at TEXT,
    updated_at   TEXT NOT NULL,
    PRIMARY KEY (class_id, user_id, lesson_id)
  );
  CREATE TABLE learn_attempts (
    class_id  TEXT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
    user_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    lesson_id TEXT NOT NULL,
    attempt   INTEGER NOT NULL,
    score     INTEGER NOT NULL,
    at        TEXT NOT NULL,
    PRIMARY KEY (class_id, user_id, lesson_id, attempt)
  );
  CREATE TABLE learn_answers (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    class_id    TEXT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
    user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    lesson_id   TEXT NOT NULL,
    question_id TEXT NOT NULL,
    attempt     INTEGER NOT NULL,
    choice      INTEGER NOT NULL,
    correct     INTEGER NOT NULL,
    -- 1 guessing, 2 fairly sure, 3 certain
    confidence  INTEGER,
    at          TEXT NOT NULL
  );
  CREATE INDEX learn_answers_class ON learn_answers(class_id, question_id);
  CREATE TABLE learn_reflections (
    class_id  TEXT NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
    user_id   TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    lesson_id TEXT NOT NULL,
    feeling   INTEGER NOT NULL,
    text      TEXT NOT NULL,
    at        TEXT NOT NULL,
    PRIMARY KEY (class_id, user_id, lesson_id)
  );
  CREATE TABLE learn_days (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    day     TEXT NOT NULL,
    PRIMARY KEY (user_id, day)
  );
  `,
];

export function openDatabase(file: string): DB {
  if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");
  migrate(db);
  return db;
}

function migrate(db: DB) {
  const current = db.pragma("user_version", { simple: true }) as number;
  for (let i = current; i < MIGRATIONS.length; i++) {
    db.transaction(() => {
      db.exec(MIGRATIONS[i]);
      db.pragma(`user_version = ${i + 1}`);
    })();
  }
}
