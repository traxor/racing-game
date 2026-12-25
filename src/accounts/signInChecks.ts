/// <reference types="node" />
// The real sign-in library against stand-ins for Google and Discord: `fetch` calls to the providers are answered here.
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { openDatabase } from "./db";
import { startAccounts } from "./main";
import type { PlayerSave } from "./saveModel";

type Check = (name: string, ok: boolean, detail?: unknown) => void;

const PLAY = "http://localhost:5173";
const TOKEN = "provider-token-must-not-be-stored";
const b64 = (v: unknown): string => Buffer.from(JSON.stringify(v)).toString("base64url");

/** One browser: keeps its cookies. */
class Browser {
  private static count = 0;
  private readonly jar = new Map<string, string>();
  private readonly address = `198.51.100.${++Browser.count}`;
  lastCookies: string[] = [];
  constructor(private readonly base: string) {}

  async call(path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Response> {
    const r = await fetch(path.startsWith("http") ? path : this.base + path, {
      redirect: "manual",
      headers: {
        origin: PLAY,
        "cf-connecting-ip": this.address,
        cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join("; "),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...headers,
      },
      ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
    });
    this.lastCookies = r.headers.getSetCookie();
    for (const c of this.lastCookies) {
      const [k = "", v = ""] = c.split(";")[0]!.split(/=(.*)/s);
      if (v === "" || /max-age=0/i.test(c)) this.jar.delete(k);
      else this.jar.set(k, v);
    }
    return r;
  }

  /** Goes through a provider's sign-in; returns where the browser ends up. */
  async through(provider: string, route = "sign-in/social"): Promise<{ to: string; asked: URL }> {
    const start = await this.call(`/api/auth/${route}`, { provider, callbackURL: `${PLAY}/` });
    const { url } = (await start.json()) as { url: string };
    const asked = new URL(url);
    const state = encodeURIComponent(asked.searchParams.get("state") ?? "");
    const back = await this.call(`/api/auth/callback/${provider}?code=c&state=${state}`);
    return { to: back.headers.get("location") ?? "", asked };
  }

  me = async (): Promise<{ status: number; save: PlayerSave }> => {
    const r = await this.call("/v1/me");
    return { status: r.status, save: (await r.json()) as PlayerSave };
  };
}

export async function signInChecks(dir: string, check: Check): Promise<void> {
  const dbPath = join(dir, "sign-in.db");
  const env = {
    PORT: "0",
    DB_PATH: dbPath,
    BASE_URL: "http://localhost:8790",
    BETTER_AUTH_SECRET: randomBytes(32).toString("hex"),
    GOOGLE_CLIENT_ID: "google-id",
    GOOGLE_CLIENT_SECRET: "google-secret",
    DISCORD_CLIENT_ID: "discord-id",
    DISCORD_CLIENT_SECRET: "discord-secret",
    TRUST_CF_CONNECTING_IP: "1",
  };
  // who is signed in at each provider right now
  const google = { sub: "g1", email: "ann@example.com", email_verified: true };
  const discord = { id: "111222333444555666", email: "ann@example.com", verified: true };
  const realFetch = globalThis.fetch;
  const unexpected: string[] = [];
  const answer = (v: unknown): Response =>
    new Response(JSON.stringify(v), { headers: { "content-type": "application/json" } });
  globalThis.fetch = (input, init) => {
    const url = decodeURIComponent(input instanceof Request ? input.url : String(input));
    if (/^http:\/\/(127\.0\.0\.1|localhost):/.test(url)) return realFetch(input, init);
    const token = { access_token: TOKEN, refresh_token: TOKEN, token_type: "Bearer", expires_in: 3600 };
    const now = Math.floor(Date.now() / 1000);
    const claims = {
      ...google,
      name: "Ann Real Name",
      picture: "https://pic",
      aud: "google-id",
      iat: now,
      exp: now + 600,
    };
    if (url.startsWith("https://oauth2.googleapis.com/token"))
      return Promise.resolve(
        answer({
          ...token,
          id_token: `${b64({ alg: "RS256" })}.${b64({ ...claims, iss: "https://accounts.google.com" })}.x`,
        }),
      );
    if (url.startsWith("https://discord.com/api/oauth2/token")) return Promise.resolve(answer(token));
    if (url.startsWith("https://discord.com/api/users/@me"))
      return Promise.resolve(
        answer({ ...discord, username: "ann", global_name: "Ann Real Name", avatar: null, discriminator: "0" }),
      );
    unexpected.push(url);
    return Promise.reject(new Error(`no network in checks: ${url}`));
  };
  const realLog = console.log;
  const quiet = <T>(run: () => Promise<T>): Promise<T> => {
    const { error, warn } = console;
    console.error = console.warn = () => {}; // refusals that a check provokes
    return run().finally(() => Object.assign(console, { error, warn }));
  };
  console.log = () => {};
  let service = await startAccounts(env).finally(() => (console.log = realLog));
  let base = `http://127.0.0.1:${service.port}`;
  const look = openDatabase(dbPath);
  const count = (table: string): number => Number(look.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n);
  try {
    const ann = new Browser(base);
    const g = await ann.through("google");
    const cookie = ann.lastCookies.find((c) => c.includes("session_token")) ?? "";
    check("sign-in: Google ends at the game", g.to === `${PLAY}/`, g.to);
    check(
      "sign-in: callback address",
      g.asked.searchParams.get("redirect_uri") === "http://localhost:8790/api/auth/callback/google",
      g.asked.href,
    );
    check("sign-in: asks for the least", g.asked.searchParams.get("scope") === "openid", g.asked.href);
    check(
      "sign-in: cookie",
      /HttpOnly/i.test(cookie) && /SameSite=Lax/i.test(cookie) && !/Domain=/i.test(cookie),
      cookie,
    );
    check("sign-in: /v1/me answers", (await ann.me()).status === 200);

    await service.close();
    console.log = () => {};
    service = await startAccounts(env).finally(() => (console.log = realLog));
    base = `http://127.0.0.1:${service.port}`;
    const again = (path: string) => ann.call(base + path);
    check("sign-in: a restart keeps the session", (await again("/v1/me")).status === 200);

    look.exec("UPDATE session SET expiresAt = datetime('now', '+20 days'), updatedAt = datetime('now', '-10 days')");
    await again("/v1/me");
    check(
      "sign-in: a session in use is renewed",
      ann.lastCookies.some((c) => c.includes("session_token")),
      ann.lastCookies,
    );

    const other = new Browser(base);
    const separate = await other.through("discord");
    check(
      "sign-in: Discord asks for the least",
      separate.asked.searchParams.get("scope") === "identify",
      separate.asked.href,
    );
    check("sign-in: another provider is another account", (await other.me()).status === 200 && count("user") === 2);
    await other.call("/api/auth/delete-user", {});

    const annNow = new Browser(base);
    await annNow.through("google");
    const linked = await annNow.through("discord", "link-social");
    check("link: a second provider", linked.to === `${PLAY}/` && count("account") === 2, linked.to);
    check(
      "link: then either provider signs in",
      (await other.through("discord")).to === `${PLAY}/` && count("user") === 1,
    );

    // the same address as Ann's: it must not matter
    Object.assign(discord, { id: "999888777666555444", verified: false });
    const bob = new Browser(base);
    await bob.through("discord");
    check("sign-in: a second player", (await bob.me()).status === 200 && count("user") === 2);

    const dump = JSON.stringify(["user", "account", "session"].map((t) => look.prepare(`SELECT * FROM ${t}`).all()));
    for (const secret of [
      TOKEN,
      "example.com",
      "Ann Real Name",
      "https://pic",
      "eyJ",
      "cdn.discordapp",
      "127.0.0.1",
      '"node"',
    ])
      check(`privacy: ${secret} is not stored`, !dump.includes(secret), dump);

    const linkedNow = (await (await annNow.call("/api/auth/list-accounts")).json()) as {
      id: string;
      providerId: string;
    }[];
    check(
      "account screen: linked providers",
      linkedNow
        .map((a) => a.providerId)
        .sort()
        .join() === "discord,google",
      linkedNow,
    );
    const unlink = (id: string) => annNow.call("/api/auth/unlink-account", { accountId: id });
    const first = await unlink(linkedNow.find((a) => a.providerId === "discord")!.id);
    const last = await quiet(() => unlink(linkedNow.find((a) => a.providerId === "google")!.id));
    check("account screen: unlink, but never the last", first.status === 200 && last.status === 400, last.status);

    Object.assign(discord, { id: "111222333444555666" });
    const removed = new Browser(base);
    await removed.through("discord");
    check(
      "account screen: a removed provider does not lead back",
      (await removed.me()).status === 200 && (await removed.me()).save.id !== (await annNow.me()).save.id,
    );

    const cross = await bob.call("/api/auth/sign-out", {}, { origin: "http://evil.localhost" });
    check("sign-out: not from another site", cross.status === 403 && (await bob.me()).status === 200);
    const away = await quiet(() =>
      bob.call("/api/auth/sign-in/social", { provider: "google", callbackURL: "https://evil.example/" }),
    );
    check("sign-in: never returns to another site", away.status === 403, away.status);
    const huge = await bob.call("/api/auth/sign-out", { x: "x".repeat(300_000) });
    check("http: a huge body is refused", huge.status === 413);
    await bob.call("/api/auth/sign-out", {});
    check("sign-out: works", (await bob.me()).status === 401);

    const cat = new Browser(base);
    Object.assign(discord, { id: "555", email: "cat@example.com", verified: true });
    await cat.through("discord");
    await cat.call("/v1/sync", {
      account: (await cat.me()).save.id,
      profile: { nickname: "Cat" },
      events: [{ kind: "buy", id: "buy:x" }],
    });
    look.exec("UPDATE session SET createdAt = datetime('now', '-3 days')");
    const stale = await quiet(() => cat.call("/api/auth/delete-user", {}));
    check("delete: not with an old sign-in", stale.status === 400 && (await cat.me()).save.profile.nickname === "Cat");
    await cat.through("discord");
    const users = count("user");
    const gone = await cat.call("/api/auth/delete-user", {});
    const catRows = Number(look.prepare("SELECT count(*) AS n FROM player WHERE nickname = 'Cat'").get()?.n);
    check(
      "delete: account and save are gone",
      gone.status === 200 && count("user") === users - 1 && catRows === 0 && (await cat.me()).status === 401,
      [gone.status, catRows],
    );

    // the library's open transactions and the game's own must not trip over each other
    const crowd = await Promise.all(
      Array.from({ length: 12 }, async () => {
        const b = new Browser(base);
        await b.through("google");
        return (await b.me()).status;
      }),
    );
    check(
      "sign-in: many at once",
      crowd.every((s) => s === 200),
      crowd,
    );

    const hit = (ip: string) =>
      new Browser(base).call(
        "/api/auth/sign-in/social",
        { provider: "google", callbackURL: `${PLAY}/` },
        { "cf-connecting-ip": ip, "x-accounts-client": `10.0.0.${Math.floor(Math.random() * 250)}` },
      );
    const burst = (await Promise.all(Array.from({ length: 25 }, () => hit("203.0.113.7")))).map((r) => r.status);
    check("rate limit: 20 a minute", burst.filter((s) => s === 200).length === 20 && burst.includes(429), burst);
    check("rate limit: per address", (await hit("203.0.113.8")).status === 200);

    const id = String(look.prepare("SELECT userId FROM account WHERE accountId = 'g1'").get()?.userId);
    look.prepare("DELETE FROM user WHERE id = ?").run(id);
    const left = ["session", "account", "player"].filter((t) => {
      const column = t === "player" ? "user_id" : "userId";
      return look.prepare(`SELECT 1 FROM ${t} WHERE ${column} = ?`).get(id);
    });
    check("db: deleting a user ends the sessions too", left.length === 0, left);
    check("sign-in: no other network calls", unexpected.length === 0, unexpected);
  } finally {
    globalThis.fetch = realFetch;
    look.close();
    await service.close();
  }
}
