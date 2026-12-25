/// <reference types="node" />
// A player's saved game in the database: read whole, changed by what a device sends (rules: saveModel.ts).
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { DEFAULT_AVATAR } from "../race/avatars";
import { sanitizeCupRun } from "../race/cup";
import type { CarClassId } from "../vehicle/CarClass";
import type { CupRecord, MapRecord } from "../app/Records";
import { transaction } from "./db";
import { MAX_EVENTS, applyEvent, cleanProfile, cleanSave, cleanSettings, mergeSettings, parseEvent } from "./saveModel";
import type { EventResult, PlayerSave, SaveChanges, SaveData } from "./saveModel";

const bestClass = (v: unknown): { bestClass?: CarClassId } =>
  typeof v === "string" ? { bestClass: v as CarClassId } : {};

/** Reads the whole save inside a transaction. The first call for an account creates its player. */
function read(db: DatabaseSync, userId: string, now: number): PlayerSave {
  db.prepare(
    "INSERT INTO player (user_id, nickname, avatar, updated_at) VALUES (?, 'Player', ?, ?) ON CONFLICT DO NOTHING",
  ).run(userId, DEFAULT_AVATAR, now);
  const rows = (sql: string) => db.prepare(sql).all(userId);
  const p = db.prepare("SELECT * FROM player WHERE user_id = ?").get(userId)!;

  const tunes: PlayerSave["progress"]["tunes"] = {};
  for (const r of rows("SELECT car_class, part, stage FROM player_tune WHERE user_id = ?"))
    tunes[r.car_class as CarClassId] = { ...tunes[r.car_class as CarClassId], [String(r.part)]: Number(r.stage) };

  const run = db.prepare("SELECT run FROM player_cup_run WHERE user_id = ?").get(userId);
  return {
    id: userId,
    canImport: p.imported_at === null && rows("SELECT 1 FROM player_event WHERE user_id = ? LIMIT 1").length === 0,
    profile: { nickname: String(p.nickname), avatar: String(p.avatar) },
    progress: { cash: Number(p.cash), lifetime: Number(p.lifetime), races: Number(p.races), tunes },
    settings: Object.fromEntries(
      rows("SELECT key, value FROM player_setting WHERE user_id = ?").map((r) => [
        String(r.key),
        JSON.parse(String(r.value)) as unknown,
      ]),
    ),
    records: Object.fromEntries(
      rows("SELECT * FROM player_record WHERE user_id = ?").map((r) => [
        String(r.record_key),
        { bestTotal: Number(r.best_total), bestLap: Number(r.best_lap), ...bestClass(r.best_class) },
      ]),
    ),
    cups: Object.fromEntries(
      rows("SELECT * FROM player_cup WHERE user_id = ?").map((r) => [
        String(r.cup_key),
        {
          bestPoints: Number(r.best_points),
          bestPlace: Number(r.best_place),
          timesWon: Number(r.times_won),
          played: Number(r.played),
          ...bestClass(r.best_class),
        },
      ]),
    ),
    cupRun: run ? sanitizeCupRun(JSON.parse(String(run.run))) : null,
  };
}

/** Writes one user's rows inside a transaction. */
function writer(db: DatabaseSync, userId: string, now: number) {
  const run = (sql: string, ...values: SQLInputValue[]): void => void db.prepare(sql).run(userId, ...values);
  return {
    player: ({ profile, progress: p }: SaveData): void =>
      void db
        .prepare(
          "UPDATE player SET nickname = ?, avatar = ?, cash = ?, lifetime = ?, races = ?, updated_at = ? WHERE user_id = ?",
        )
        .run(profile.nickname, profile.avatar, p.cash, p.lifetime, p.races, now, userId),
    setting: (key: string, value: unknown): void =>
      run("INSERT OR REPLACE INTO player_setting VALUES (?, ?, ?, ?)", key, JSON.stringify(value), now),
    tune: (cls: string, part: string, stage: number): void =>
      run("INSERT OR REPLACE INTO player_tune VALUES (?, ?, ?, ?)", cls, part, stage),
    record: (key: string, r: MapRecord): void =>
      run(
        "INSERT OR REPLACE INTO player_record VALUES (?, ?, ?, ?, ?)",
        key,
        r.bestTotal,
        r.bestLap,
        r.bestClass ?? null,
      ),
    cup: (key: string, r: CupRecord): void =>
      run(
        "INSERT OR REPLACE INTO player_cup VALUES (?, ?, ?, ?, ?, ?, ?)",
        key,
        r.bestPoints,
        r.bestPlace,
        r.timesWon,
        r.played,
        r.bestClass ?? null,
      ),
    cupRun: (cup: SaveData["cupRun"]): void => {
      if (cup) run("INSERT OR REPLACE INTO player_cup_run VALUES (?, ?, ?)", JSON.stringify(cup), now);
      else run("DELETE FROM player_cup_run WHERE user_id = ?");
    },
    event: (id: string, kind: string, cashDelta: number, data: unknown): void =>
      run("INSERT INTO player_event VALUES (?, ?, ?, ?, ?, ?)", id, kind, cashDelta, JSON.stringify(data), now),
  };
}

export function loadSave(db: DatabaseSync, userId: string, now = Date.now()): PlayerSave {
  return transaction(db, () => read(db, userId, now)); // one transaction, so the parts belong to the same moment
}

/** Applies what a device sends, each event once however often it arrives. Null when the events are not a short list. */
export function applyChanges(
  db: DatabaseSync,
  userId: string,
  changes: { [K in keyof SaveChanges]: unknown },
  now = Date.now(),
): { save: PlayerSave; results: EventResult[] } | null {
  const events: unknown = changes.events ?? [];
  if (!Array.isArray(events) || events.length > MAX_EVENTS) return null;
  return transaction(db, () => {
    const save = read(db, userId, now);
    const write = writer(db, userId, now);

    Object.assign(save.profile, cleanProfile(changes.profile));
    const patch = cleanSettings(changes.settings);
    save.settings = mergeSettings(save.settings, patch);
    for (const key of Object.keys(patch)) write.setting(key, save.settings[key]);
    if (changes.cupRun !== undefined) {
      const run = sanitizeCupRun(changes.cupRun);
      if (run || changes.cupRun === null) write.cupRun((save.cupRun = run));
    }

    const known = db.prepare("SELECT 1 FROM player_event WHERE user_id = ? AND event_id = ?");
    const results = events.map((x: unknown): EventResult => {
      const e = parseEvent(x);
      if (!e) return { id: String((x as { id?: unknown } | null)?.id), ok: false, reason: "invalid" };
      if (known.get(userId, e.id)) return { id: e.id, ok: true };
      const before = save.progress.cash;
      const result = applyEvent(save, e);
      if (!result.ok) return result;
      write.event(e.id, e.kind, save.progress.cash - before, e);
      if (e.kind === "buy") write.tune(e.carClass, e.part, e.toStage);
      else if (e.kind === "record") write.record(e.key, save.records[e.key]!);
      else if (e.kind === "cup") write.cup(e.key, save.cups[e.key]!);
      return result;
    });
    write.player(save);
    return { save: { ...save, canImport: save.canImport && !results.some((r) => r.ok) }, results };
  });
}

/** Moves a guest save into an account that has nothing yet. Null when it has. An empty `raw` starts it from zero for good. */
export function importSave(db: DatabaseSync, userId: string, raw: unknown, now = Date.now()): PlayerSave | null {
  return transaction(db, () => {
    if (!read(db, userId, now).canImport) return null;
    const save = cleanSave(raw);
    const write = writer(db, userId, now);
    write.player(save);
    for (const [k, v] of Object.entries(save.settings)) write.setting(k, v);
    for (const [cls, parts] of Object.entries(save.progress.tunes))
      for (const [part, stage] of Object.entries(parts)) write.tune(cls, part, stage);
    for (const [k, r] of Object.entries(save.records)) write.record(k, r);
    for (const [k, r] of Object.entries(save.cups)) write.cup(k, r);
    write.cupRun(save.cupRun);
    write.event("import", "import", save.progress.cash, save.progress);
    db.prepare("UPDATE player SET imported_at = ? WHERE user_id = ?").run(now, userId);
    return read(db, userId, now);
  });
}
