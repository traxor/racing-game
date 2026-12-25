/// <reference types="node" />
// The accounts database: one SQLite file. The sign-in library owns `user` (and its sessions); the tables here hang off it
// and go with it when an account is deleted.
import { chmodSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

/**
 * Schema steps in order; `PRAGMA user_version` counts the ones done. Never edit a released step, only append, and only add
 * things: after a failed update the previous image runs on the newer database.
 */
const MIGRATIONS: readonly string[] = [
  `
  CREATE TABLE player (
    user_id     TEXT PRIMARY KEY REFERENCES user(id) ON DELETE CASCADE,
    nickname    TEXT NOT NULL,
    avatar      TEXT NOT NULL,
    cash        INTEGER NOT NULL DEFAULT 0 CHECK (cash >= 0),
    lifetime    INTEGER NOT NULL DEFAULT 0,
    races       INTEGER NOT NULL DEFAULT 0,
    imported_at INTEGER,
    updated_at  INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE player_setting (
    user_id    TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
    key        TEXT NOT NULL,
    value      TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, key)
  ) STRICT;
  CREATE TABLE player_tune (
    user_id   TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
    car_class TEXT NOT NULL,
    part      TEXT NOT NULL,
    stage     INTEGER NOT NULL CHECK (stage BETWEEN 1 AND 3),
    PRIMARY KEY (user_id, car_class, part)
  ) STRICT;
  CREATE TABLE player_event (
    user_id    TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
    event_id   TEXT NOT NULL,
    kind       TEXT NOT NULL,
    cash_delta INTEGER NOT NULL DEFAULT 0,
    data       TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, event_id)
  ) STRICT;
  CREATE TABLE player_record (
    user_id    TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
    record_key TEXT NOT NULL,
    best_total REAL NOT NULL,
    best_lap   REAL NOT NULL,
    best_class TEXT,
    PRIMARY KEY (user_id, record_key)
  ) STRICT;
  CREATE TABLE player_cup (
    user_id     TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
    cup_key     TEXT NOT NULL,
    best_points INTEGER NOT NULL,
    best_place  INTEGER NOT NULL,
    times_won   INTEGER NOT NULL,
    played      INTEGER NOT NULL,
    best_class  TEXT,
    PRIMARY KEY (user_id, cup_key)
  ) STRICT;
  CREATE TABLE player_cup_run (
    user_id    TEXT PRIMARY KEY REFERENCES user(id) ON DELETE CASCADE,
    run        TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  ) STRICT;
  `,
];

export const SCHEMA_VERSION = MIGRATIONS.length;

/** `wait`: how a connection meets a lock. Waiting blocks the whole process, so the game's own connection never does (`whenFree`). */
export function openDatabase(path: string, { wait = true } = {}): DatabaseSync {
  const onDisk = path !== ":memory:";
  if (onDisk) mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  if (onDisk) chmodSync(path, 0o600); // who plays, and their sessions: for this user only
  db.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  if (!wait) db.exec("PRAGMA busy_timeout = 0");
  return db;
}

const SQLITE_BUSY = 5;
const isBusy = (e: unknown): boolean => (((e as { errcode?: number } | null)?.errcode ?? 0) & 0xff) === SQLITE_BUSY;

/**
 * Runs `fn`, again a little later while another connection holds the write lock. The sign-in library keeps its transactions
 * open across awaits in this same process: a blocking wait for it would never end.
 */
export async function whenFree<T>(fn: () => T, timeoutMs = 5000): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    try {
      return fn();
    } catch (e) {
      if (!isBusy(e) || Date.now() >= until) throw e;
    }
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** Runs `fn` in one write transaction: all of it or nothing. */
export function transaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const out = fn();
    db.exec("COMMIT");
    return out;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

export function schemaVersion(db: DatabaseSync): number {
  return Number(db.prepare("PRAGMA user_version").get()?.user_version ?? 0);
}

/** Brings the game tables up to date. A database from a newer build is left alone. */
export function migrateGameTables(db: DatabaseSync): void {
  transaction(db, () => {
    const from = schemaVersion(db);
    if (from >= SCHEMA_VERSION) return;
    for (const step of MIGRATIONS.slice(from)) db.exec(step);
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
  });
}
