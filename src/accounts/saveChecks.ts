/// <reference types="node" />
// Checks of what a device may change in its save, the guest import and the backups (part of npm run accounts:check).
import { readdirSync, utimesSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { TUNING } from "../config/tuning";
import { CUPS } from "../race/cups";
import { newCupRun } from "../race/cup";
import { backupDatabase, nightlyBackup } from "./backup";
import { openDatabase } from "./db";
import { createAccountsServer } from "./httpServer";
import { loadSave } from "./playerData";
import { maxCupAward, maxRaceAward } from "./saveModel";
import type { EventResult, PlayerSave } from "./saveModel";

type Check = (name: string, ok: boolean, detail?: unknown) => void;
type Answer = { status: number; save: PlayerSave; results: EventResult[] };

const PLAY = "http://localhost:5173";
const COST = TUNING.cash.stageCost;
const pay = (id: string, amount: number) => ({ kind: "award", id, lines: [{ id: "finish", label: "Finish", amount }] });
const buy = (n: number, toStage: number) => ({
  kind: "buy",
  id: `buy:${n}`,
  carClass: "wasp",
  part: "engine",
  toStage,
});

export async function saveChecks(dir: string, check: Check, freshDb: (path?: string) => DatabaseSync): Promise<void> {
  const db = freshDb();
  for (const id of ["a", "b", "c", "d", "busy"]) db.exec(`INSERT INTO user VALUES ('${id}')`);
  const server = createAccountsServer({
    db,
    auth: {
      handle: () => Promise.resolve(),
      userOf: (req) => Promise.resolve(/^user=(\w+)$/.exec(req.headers.cookie ?? "")?.[1] ?? null),
    },
    playOrigin: PLAY,
    providers: [],
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const send = async (user: string, path: string, body: unknown, type = "application/json"): Promise<Answer> => {
    const r = await fetch(base + path, {
      method: "POST",
      headers: { cookie: `user=${user}`, origin: PLAY, "content-type": type },
      body: JSON.stringify(body),
    });
    return { status: r.status, ...((await r.json()) as object) } as Answer;
  };
  const sync = (user: string, body: unknown) => send(user, "/v1/sync", { account: user, ...(body as object) });
  const verdicts = (a: Answer): string => a.results.map((r) => (r.ok ? "ok" : r.reason)).join();
  try {
    let a = await sync("a", { events: [pay("race:x:1", 1500), pay("race:x:1", 1500)] });
    check("award: twice in one request pays once", a.save.progress.cash === 1500 && verdicts(a) === "ok,ok", a);
    a = await sync("a", { events: [pay("race:x:1", 1500)] });
    check("award: a resend pays nothing", a.save.progress.cash === 1500 && a.save.progress.races === 1, a.save);
    a = await sync("a", { events: [buy(1, 1), buy(2, 1), buy(3, 2)] });
    check("buy: the same stage from two devices charges once", verdicts(a) === "ok,stage,cash", verdicts(a));
    check("buy: the service sets the price", a.save.progress.cash === 1500 - COST[0]!, a.save.progress);
    check("buy: the stage is saved", a.save.progress.tunes.wasp?.engine === 1);
    a = await sync("a", { events: [pay("race:x:2", 1e9), pay("cup:r", 1e9)] });
    check(
      "award: pay above the game's maximum is cut",
      a.save.progress.cash === 1500 - COST[0]! + maxRaceAward() + maxCupAward(),
      a.save.progress,
    );
    const nonsense = [
      null,
      {},
      pay("gift:1", 5),
      pay("race:x:3", -5),
      pay("race:x:3", NaN),
      buy(4, 4),
      { ...buy(4, 2), part: "wings" },
      { kind: "record", id: "record:race:x:1", key: "../x", total: 1, lap: 1 },
      { kind: "record", id: "record:race:x:1", key: "x:3", total: 0, lap: 1 },
      { kind: "import", id: "import" },
    ];
    a = await sync("a", { events: nonsense });
    check(
      "events: nonsense is refused",
      a.status === 200 && a.results.every((r) => !r.ok && r.reason === "invalid"),
      verdicts(a),
    );

    const lap = (n: number, total: number, best: number, carClass: string) => ({
      kind: "record",
      id: `record:race:x:${n}`,
      key: "pinewood-ridge:3",
      total,
      lap: best,
      carClass,
    });
    a = await sync("a", { events: [lap(1, 90, 30, "wasp"), lap(2, 95, 28, "lance")] });
    const rec = a.save.records["pinewood-ridge:3"];
    check(
      "record: best race and best lap apart",
      JSON.stringify(rec) === '{"bestTotal":90,"bestLap":28,"bestClass":"wasp"}',
      rec,
    );
    const cup = (n: number, points: number, place: number) => ({
      kind: "cup",
      id: `cupResult:r${n}`,
      key: "rookie:hard",
      points,
      place,
      carClass: "wasp",
    });
    a = await sync("a", { events: [cup(1, 40, 1), cup(2, 30, 3), cup(2, 30, 3)] });
    const won = a.save.cups["rookie:hard"];
    check(
      "cup: counted once each",
      won?.played === 2 && won.timesWon === 1 && won.bestPoints === 40 && won.bestPlace === 1,
      won,
    );

    a = await sync("a", {
      profile: { nickname: "  Ann\u202e Lee the very long name ", avatar: "nope" },
      settings: {
        botCount: 3,
        carClass: "lance",
        "carLooks.wasp": { finish: "matte" },
        "carLooks.tank": {},
        graphicsPreset: "low",
        tutorialDone: true,
        __proto__x: 1,
      },
    });
    check(
      "profile: the game's name rules",
      a.save.profile.nickname === "Ann Lee the very" && a.save.profile.avatar === "p01",
      a.save.profile,
    );
    check(
      "settings: only synced fields",
      Object.keys(a.save.settings).sort().join() === "botCount,carClass,carLooks.wasp,tutorialDone",
      a.save.settings,
    );
    a = await sync("a", { settings: { tutorialDone: false, botCount: 99 } });
    check(
      "settings: checked, and a finished tutorial stays",
      a.save.settings.tutorialDone === true && a.save.settings.botCount === 7 && a.save.settings.carClass === "lance",
      a.save.settings,
    );

    const run = newCupRun(CUPS[0]!, {
      runId: "r9",
      fieldSeed: 1,
      botNames: ["Bo"],
      difficulty: "hard",
      carClass: "wasp",
    });
    a = await sync("a", { cupRun: run });
    check("cup run: kept", a.save.cupRun?.runId === "r9");
    a = await sync("a", { cupRun: { runId: "junk" } });
    check("cup run: junk does not replace it", a.save.cupRun?.runId === "r9");
    a = await sync("a", { cupRun: null });
    check("cup run: cleared", a.save.cupRun === null);
    check("sync: the answer is what is stored", JSON.stringify(a.save) === JSON.stringify(loadSave(db, "a")));

    const guest = {
      profile: { nickname: "Bob", avatar: "p07" },
      settings: { carClass: "wasp", renderer: "webgl" },
      progress: { cash: 700, lifetime: 9000, races: 12, tunes: { wasp: { engine: 2, nitro: 9 }, tank: { engine: 1 } } },
      records: { "pinewood-ridge:3": { bestTotal: 80, bestLap: 25 }, "bad key": { bestTotal: 1, bestLap: 1 } },
      cups: { "rookie:hard": { bestPoints: 9, bestPlace: 2, timesWon: 0, played: 1 } },
      cupRun: run,
    };
    check("import: offered to a new account", loadSave(db, "b").canImport);
    const b = await send("b", "/v1/import", { account: "b", save: guest });
    check(
      "import: the guest save, cleaned",
      b.save.progress.cash === 700 &&
        JSON.stringify(b.save.progress.tunes) === '{"wasp":{"engine":2,"nitro":3}}' &&
        Object.keys(b.save.records).join() === "pinewood-ridge:3" &&
        Object.keys(b.save.settings).join() === "carClass" &&
        b.save.cupRun?.runId === "r9" &&
        b.save.profile.nickname === "Bob",
      b.save,
    );
    check(
      "import: once",
      !b.save.canImport && (await send("b", "/v1/import", { account: "b", save: guest })).status === 409,
    );
    check("import: not after playing", (await send("a", "/v1/import", { account: "a", save: guest })).status === 409);
    const c = await send("c", "/v1/import", { account: "c", save: {} });
    check("import: an empty one closes the offer", c.status === 200 && !c.save.canImport && c.save.progress.cash === 0);
    check("api: one player's changes stay theirs", loadSave(db, "d").progress.cash === 0);

    check("api: only JSON", (await send("a", "/v1/sync", {}, "text/plain")).status === 400);
    check("api: not a set of changes", (await send("a", "/v1/sync", null)).status === 400);
    check("api: changes for another account", (await sync("a", { account: "b" })).status === 409);
    const many = Array.from({ length: 101 }, (_, i) => pay(`race:m:${i}`, 1));
    check("api: too many events", (await sync("a", { events: many })).status === 400);
    const hits = await Promise.all(Array.from({ length: 125 }, () => sync("busy", {})));
    check("api: 120 requests a minute", hits.some((h) => h.status === 429) && hits[0]!.status === 200);

    const copies = join(dir, "copies");
    const day = (n: number): Date => new Date(Date.UTC(2026, 0, n, 12));
    await backupDatabase(db, copies, "before-update-from-1");
    utimesSync(join(copies, "before-update-from-1.db"), day(1), day(1));
    for (let n = 1; n <= 16; n++) await nightlyBackup(db, copies, day(n));
    const files = readdirSync(copies).sort();
    check("backup: the newest 14, nothing else", files.length === 14 && files[0] === "accounts-2026-01-03.db", files);
    await sync("d", { profile: { nickname: "Later" } });
    await nightlyBackup(db, copies, day(16));
    const restored = openDatabase(join(copies, files.at(-1)!));
    check(
      "backup: restores the save",
      JSON.stringify(loadSave(restored, "b")) === JSON.stringify(loadSave(db, "b")) &&
        loadSave(restored, "d").profile.nickname === "Player",
    );
    restored.close();
  } finally {
    server.closeAllConnections();
    server.close();
    db.close();
  }
}
