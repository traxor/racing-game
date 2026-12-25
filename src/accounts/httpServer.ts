/// <reference types="node" />
// The accounts service's HTTP side: /healthz, the sign-in routes (handed to the auth library) and the /v1 API.
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { BUILD_INFO } from "../buildInfo";
import { whenFree } from "./db";
import { applyChanges, importSave, loadSave } from "./playerData";

export const AUTH_PATH = "/api/auth";

const MAX_BODY_BYTES = 256 * 1024;
/** Requests one player may make in a minute: far above what the game needs. */
const MAX_PER_MINUTE = 120;

/** What the service needs from the sign-in library; the checks use a stand-in. */
export interface AccountsAuth {
  /** Answers a request under AUTH_PATH. The body is still unread. */
  handle(req: IncomingMessage, res: ServerResponse): Promise<void>;
  /** The signed-in user's id, or null. May renew the session's cookie on `res`. */
  userOf(req: IncomingMessage, res: ServerResponse): Promise<string | null>;
}

export interface AccountsServerOptions {
  db: DatabaseSync;
  auth: AccountsAuth;
  playOrigin: string;
  /** Sign-in providers that are set up. */
  providers: readonly string[];
}

/** Counts requests per key in fixed one-minute windows. */
class MinuteLimit {
  private window = 0;
  private readonly counts = new Map<string, number>();

  allows(key: string, now = Date.now()): boolean {
    const window = Math.floor(now / 60_000);
    if (window !== this.window) this.counts.clear();
    this.window = window;
    const n = (this.counts.get(key) ?? 0) + 1;
    this.counts.set(key, n);
    return n <= MAX_PER_MINUTE;
  }
}

/** The JSON body, or undefined when it is not JSON. Its length was checked before. */
async function readJson(req: IncomingMessage): Promise<unknown> {
  if (!/^application\/json\b/i.test(req.headers["content-type"] ?? "")) return undefined;
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch {
    return undefined;
  }
}

function json(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(text) });
  res.end(text);
}

const under = (path: string, prefix: string): boolean => path === prefix || path.startsWith(`${prefix}/`);

async function route(
  req: IncomingMessage,
  res: ServerResponse,
  opts: AccountsServerOptions,
  limit: MinuteLimit,
): Promise<void> {
  const { db, auth, playOrigin } = opts;
  const path = (req.url ?? "/").split("?")[0]!;
  const method = req.method ?? "GET";
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");

  if (path === "/healthz" && method === "GET") {
    try {
      // a real table, not `SELECT 1`: a database that lost its schema must fail
      db.prepare("SELECT user_id FROM player LIMIT 1").get();
    } catch (e) {
      console.error("[accounts] health check failed", e);
      return json(res, 503, { ok: false });
    }
    return json(res, 200, { ok: true, version: BUILD_INFO.version, commit: BUILD_INFO.commit });
  }

  const isAuth = under(path, AUTH_PATH);
  if (!isAuth && !under(path, "/v1")) return json(res, 404, { error: "notFound" });

  const fromGame = req.headers.origin === playOrigin;
  res.setHeader("Vary", "Origin");
  if (fromGame) {
    res.setHeader("Access-Control-Allow-Origin", playOrigin);
    res.setHeader("Access-Control-Allow-Credentials", "true");
  }
  if (method === "OPTIONS") {
    if (!fromGame) return json(res, 403, { error: "origin" });
    res.writeHead(204, {
      "Access-Control-Allow-Methods": "GET, POST",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Max-Age": "600",
    });
    res.end();
    return;
  }
  // SameSite cookies do not stop another subdomain of our own domain: every change must come from the game itself.
  if (method !== "GET") {
    if (!fromGame) return json(res, 403, { error: "origin" });
    // a length up front, so nobody can stream without end
    const length = Number(req.headers["content-length"] ?? NaN);
    if (!(length <= MAX_BODY_BYTES)) return json(res, 413, { error: "bodySize" });
  }
  if (isAuth) return auth.handle(req, res);
  if (path === "/v1/providers" && method === "GET") return json(res, 200, opts.providers);

  const userId = await auth.userOf(req, res);
  if (userId === null) return json(res, 401, { error: "signedOut" });
  if (!limit.allows(userId)) return json(res, 429, { error: "tooMany" });
  const wanted = { "/v1/me": "GET", "/v1/sync": "POST", "/v1/import": "POST" }[path];
  if (!wanted) return json(res, 404, { error: "notFound" });
  if (method !== wanted) return json(res, 405, { error: "method" });
  if (path === "/v1/me") return json(res, 200, await whenFree(() => loadSave(db, userId)));

  const body = await readJson(req);
  if (typeof body !== "object" || body === null) return json(res, 400, { error: "json" });
  // another tab may have signed in as someone else since: never write one player's changes into another's save
  if ((body as { account?: unknown }).account !== userId) return json(res, 409, { error: "otherAccount" });
  if (path === "/v1/sync") {
    const done = await whenFree(() => applyChanges(db, userId, body));
    return done ? json(res, 200, done) : json(res, 400, { error: "changes" });
  }
  const save = await whenFree(() => importSave(db, userId, (body as { save?: unknown }).save));
  return save ? json(res, 200, { save }) : json(res, 409, { error: "notEmpty" });
}

export function createAccountsServer(opts: AccountsServerOptions): Server {
  const limit = new MinuteLimit();
  const server = createServer((req, res) => {
    route(req, res, opts, limit).catch((e: unknown) => {
      // path only: a callback's query string holds a sign-in code
      console.error(`[accounts] ${req.method} ${(req.url ?? "").split("?")[0]} failed`, e);
      if (res.headersSent) res.destroy();
      else json(res, 500, { error: "internal" });
    });
  });
  server.headersTimeout = 10_000;
  server.requestTimeout = 30_000;
  return server;
}
