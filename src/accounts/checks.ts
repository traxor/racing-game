/// <reference types="node" />
// Checks of the accounts service on temporary databases: npm run accounts:check. The HTTP checks
// use a stand-in for sign-in (`Cookie: user=<id>`); signInChecks.ts runs the real library.
import { mkdtempSync, rmSync, statSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { parseAccountsConfig, parseOrigin } from "./config";
import { SCHEMA_VERSION, migrateGameTables, openDatabase, schemaVersion, transaction, whenFree } from "./db";
import { createAccountsServer } from "./httpServer";
import type { AccountsAuth } from "./httpServer";
import type { PlayerSave } from "./saveModel";
import { saveChecks } from "./saveChecks";
import { syncChecks } from "./syncChecks";
import { signInChecks } from "./signInChecks";

const PLAY = "http://localhost:5173";
let failed = 0;
let passed = 0;

function check(name: string, ok: boolean, detail: unknown = ""): void {
  if (ok) passed++;
  else {
    failed++;
    console.error(`FAIL ${name}`, detail);
  }
}

function errorOf(fn: () => unknown): string {
  try {
    fn();
    return "";
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

function freshDb(path = ":memory:"): DatabaseSync {
  const db = openDatabase(path);
  db.exec("CREATE TABLE IF NOT EXISTS user (id TEXT PRIMARY KEY)"); // the sign-in library's table
  migrateGameTables(db);
  return db;
}

function configChecks(): void {
  const secret = "s".repeat(32);
  const good = { BETTER_AUTH_SECRET: secret, GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "hush" };
  const c = parseAccountsConfig(good);
  check("config: local defaults", c.host === "127.0.0.1" && c.playOrigin === PLAY && c.baseUrl.endsWith(":8790"), c);
  check("config: only providers that are set up", Object.keys(c.providers).join() === "google");
  const bad = errorOf(() =>
    parseAccountsConfig({ ...good, BETTER_AUTH_SECRET: "tooshort", PLAY_ORIGIN: "*", GOOGLE_CLIENT_ID: "" }),
  );
  for (const word of ["BETTER_AUTH_SECRET", "PLAY_ORIGIN", "GOOGLE"])
    check(`config: names ${word}`, bad.includes(word), bad);
  check("config: never prints a secret", !bad.includes("tooshort") && !bad.includes("hush"), bad);
  check("config: needs a provider", errorOf(() => parseAccountsConfig({ BETTER_AUTH_SECRET: secret })) !== "");
  check("origin: https", parseOrigin("https://play.example.com/") === "https://play.example.com");
  for (const o of ["http://play.example.com", "https://play.example.com/x", "null", "*", "https://a@b.example"])
    check(`origin: refuses ${o}`, parseOrigin(o) === null);
}

async function databaseChecks(dir: string): Promise<void> {
  const file = join(dir, "deep", "accounts.db");
  let db = freshDb(file);
  check("db: file is private", (statSync(file).mode & 0o077) === 0);
  db.exec("INSERT INTO user VALUES ('a')");
  db.exec("INSERT INTO player (user_id, nickname, avatar, cash, updated_at) VALUES ('a', 'Ann', 'p02', 50, 1)");
  db.close();
  db = freshDb(file);
  check("db: survives a restart", db.prepare("SELECT cash FROM player").get()?.cash === 50);
  check("db: schema version", schemaVersion(db) === SCHEMA_VERSION);
  check("db: cash below zero refused", errorOf(() => db.exec("UPDATE player SET cash = -1")) !== "");
  const undone = errorOf(() =>
    transaction(db, () => {
      db.exec("UPDATE player SET cash = 99");
      throw new Error("stop");
    }),
  );
  check(
    "db: a failed transaction changes nothing",
    undone === "stop" && db.prepare("SELECT cash FROM player").get()?.cash === 50,
  );
  const eager = openDatabase(file, { wait: false });
  db.exec("BEGIN IMMEDIATE");
  setTimeout(() => db.exec("COMMIT"), 40);
  let tries = 0;
  await whenFree(() => (tries++, transaction(eager, () => eager.exec("UPDATE player SET cash = 60"))));
  check(
    "db: waits for another connection's lock",
    tries > 1 && db.prepare("SELECT cash FROM player").get()?.cash === 60,
  );
  eager.close();
  db.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
  migrateGameTables(db);
  check("db: a newer database is left alone", schemaVersion(db) === SCHEMA_VERSION + 1);
  db.close();
}

const SEED = `
  INSERT INTO player VALUES ('U', 'Ann', 'p02', 50, 900, 3, NULL, 1);
  INSERT INTO player_setting VALUES ('U', 'carClass', '"wasp"', 1);
  INSERT INTO player_tune VALUES ('U', 'wasp', 'engine', 2);
  INSERT INTO player_event VALUES ('U', 'race:x:1', 'award', 900, '[]', 1);
  INSERT INTO player_record VALUES ('U', 'pinewood-ridge:3', 90.5, 29.5, 'wasp');
  INSERT INTO player_cup VALUES ('U', 'rookie:hard', 40, 1, 1, 2, NULL);
  INSERT INTO player_cup_run VALUES ('U', '{"runId":"a run of an older game"}', 1);`;

async function httpChecks(): Promise<void> {
  const db = freshDb();
  db.exec("INSERT INTO user VALUES ('a'), ('b')");
  db.exec(SEED.replaceAll("'U'", "'a'"));
  let authCalls = 0;
  const auth: AccountsAuth = {
    handle: (_req, res) => {
      authCalls++;
      res.end("auth");
      return Promise.resolve();
    },
    userOf: (req) => Promise.resolve(/^user=(\w+)$/.exec(req.headers.cookie ?? "")?.[1] ?? null),
  };
  const server = createAccountsServer({ db, auth, playOrigin: PLAY, providers: ["google"] });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = (path: string, init: RequestInit = {}) => fetch(base + path, init);
  const as = (user: string) => ({ headers: { cookie: `user=${user}`, origin: PLAY } });
  try {
    check("http: healthy", (await call("/healthz")).status === 200);
    check("http: signed out", (await call("/v1/me")).status === 401);

    const mine = await call("/v1/me", as("a"));
    const a = (await mine.json()) as PlayerSave;
    check("http: not cached", mine.headers.get("cache-control") === "no-store");
    check("http: the game may read it", mine.headers.get("access-control-allow-origin") === PLAY);
    const want: PlayerSave = {
      id: "a",
      canImport: false,
      profile: { nickname: "Ann", avatar: "p02" },
      progress: { cash: 50, lifetime: 900, races: 3, tunes: { wasp: { engine: 2 } } },
      settings: { carClass: "wasp" },
      records: { "pinewood-ridge:3": { bestTotal: 90.5, bestLap: 29.5, bestClass: "wasp" } },
      cups: { "rookie:hard": { bestPoints: 40, bestPlace: 1, timesWon: 1, played: 2 } },
      cupRun: null,
    };
    check("http: the whole save", JSON.stringify(a) === JSON.stringify(want), JSON.stringify(a));

    const b = (await (await call("/v1/me", as("b"))).json()) as PlayerSave;
    const empty = [b.progress.tunes, b.settings, b.records, b.cups].every((o) => Object.keys(o).length === 0);
    check("http: another user sees none of it", b.progress.cash === 0 && empty && b.cupRun === null, b);

    const list = await call("/v1/providers", { headers: { origin: PLAY } });
    check("http: providers without signing in", (await list.text()) === '["google"]');

    const evil = { cookie: "user=a", origin: "http://evil.localhost:5173" };
    const read = await call("/v1/me", { headers: evil });
    check("http: another site may not read", read.headers.get("access-control-allow-origin") === null);
    check(
      "http: another site may not change",
      (await call("/v1/me", { method: "POST", headers: evil })).status === 403,
    );
    const bare = await call("/v1/me", { method: "POST", headers: { cookie: "user=a" } });
    check("http: a change needs an origin", bare.status === 403);
    check("http: /v1/me is read only", (await call("/v1/me", { ...as("a"), method: "POST" })).status === 405);
    const pre = await call("/v1/me", { method: "OPTIONS", headers: { origin: PLAY } });
    check("http: preflight", pre.status === 204 && pre.headers.get("access-control-allow-credentials") === "true");
    check("http: preflight, other site", (await call("/v1/me", { method: "OPTIONS", headers: evil })).status === 403);

    check("http: sign-in routes reach the library", (await (await call("/api/auth/x")).text()) === "auth");
    await call("/api/authx");
    check("http: and only those", authCalls === 1, authCalls);
    check("http: unknown path", (await call("/nope")).status === 404);

    db.exec("DELETE FROM user WHERE id = 'a'");
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE name GLOB 'player*' AND type = 'table'").all();
    const left = tables.filter((t) => db.prepare(`SELECT 1 FROM ${String(t.name)} WHERE user_id = 'a'`).get());
    check("db: deleting a user leaves no rows", tables.length === 7 && left.length === 0, left);

    const log = console.error;
    const lines: string[] = [];
    console.error = (...x: unknown[]) => void lines.push(x.join(" "));
    const gone = await call("/v1/me?code=topsecret", as("a"));
    db.exec("DROP TABLE player");
    const sick = await call("/healthz");
    console.error = log;
    check("http: an error is a plain 500", gone.status === 500 && (await gone.text()) === '{"error":"internal"}');
    check("http: a query string is not logged", lines.length > 0 && !lines.join().includes("topsecret"), lines);
    check("http: health fails without its tables", sick.status === 503);
  } finally {
    server.closeAllConnections();
    server.close();
    db.close();
  }
}

export default async function run(): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "accounts-check-"));
  try {
    configChecks();
    await databaseChecks(dir);
    await httpChecks();
    await saveChecks(dir, check, freshDb);
    await syncChecks(check, freshDb);
    await signInChecks(dir, check);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  console.log(`accounts: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
}
