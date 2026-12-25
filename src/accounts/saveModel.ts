// A player's saved game and the rules that change it, shared by the accounts service and the game (docs/PLAN-v42-accounts.md).
// Pure: the service applies an event to its tables and the game replays its unsent ones with the same code, so they agree.
import { DEFAULT_SETTINGS } from "../app/AppState";
import type { UserSettings } from "../app/AppState";
import { parseProgress } from "../app/Progress";
import { cleanCupRecord, cleanMapRecord } from "../app/Records";
import type { CupRecord, MapRecord } from "../app/Records";
import { parseSettings } from "../app/Settings";
import { SETTING_SCOPE, deviceSettings, settingKeys } from "../app/settingScope";
import { TUNING } from "../config/tuning";
import { DEFAULT_AVATAR, isAvatarId } from "../race/avatars";
import { sanitizeCupRun } from "../race/cup";
import type { CupRun } from "../race/cup";
import { cupEarnings } from "../race/cupCash";
import { raceEarnings } from "../race/earnings";
import type { EarningLine } from "../race/earnings";
import { BOT_DIFFICULTIES } from "../ai/types";
import { sanitizeName } from "../server/validate";
import { isCarClassId } from "../vehicle/CarClass";
import type { CarClassId } from "../vehicle/CarClass";
import { MAX_TUNE_STAGE, TUNE_PARTS } from "../vehicle/carTune";
import type { TunePart } from "../vehicle/carTune";

export interface SaveProfile {
  nickname: string;
  avatar: string;
}

export interface SaveProgress {
  cash: number;
  lifetime: number;
  races: number;
  /** Stage per part per class; a part that is not listed is stock. */
  tunes: Partial<Record<CarClassId, Partial<Record<TunePart, number>>>>;
}

/** The parts of a save the player owns (what a guest save can bring along). */
export interface SaveData {
  profile: SaveProfile;
  progress: SaveProgress;
  /** Synced settings that were ever set; car looks are `carLooks.<class>`. */
  settings: Record<string, unknown>;
  records: Record<string, MapRecord>;
  cups: Record<string, CupRecord>;
  cupRun: CupRun | null;
}

/** `GET /v1/me`. */
export interface PlayerSave extends SaveData {
  id: string;
  /** Nothing was earned or moved in yet: this account can still take a guest save. */
  canImport: boolean;
}

// ------------------------------------------------------------------ settings

const LOOK_PREFIX = "carLooks.";
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** The synced fields of `s` as the save keeps them. */
export function syncedSettings(s: UserSettings): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of settingKeys("synced")) if (k !== "carLooks") out[k] = s[k];
  for (const [cls, look] of Object.entries(s.carLooks)) out[LOOK_PREFIX + cls] = look;
  return out;
}

/** The synced fields that differ between two settings. */
export function changedSettings(before: UserSettings, after: UserSettings): Record<string, unknown> {
  const was = syncedSettings(before);
  return Object.fromEntries(Object.entries(syncedSettings(after)).filter(([k, v]) => !same(v, was[k])));
}

/** A save's settings on this device. */
export function settingsFromSave(save: Pick<SaveData, "settings" | "profile">, device: UserSettings): UserSettings {
  const looks: Record<string, unknown> = {};
  const plain: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(save.settings))
    if (k.startsWith(LOOK_PREFIX)) looks[k.slice(LOOK_PREFIX.length)] = v;
    else plain[k] = v;
  const raw = { ...DEFAULT_SETTINGS, ...plain, ...deviceSettings(device), avatar: save.profile.avatar };
  return parseSettings(JSON.stringify({ ...raw, carLooks: looks, carLook: undefined, carColor: undefined }));
}

/** Keeps the synced fields, each through the game's own settings parser. */
export function cleanSettings(raw: unknown): Record<string, unknown> {
  if (!isObject(raw)) return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    const cls = k.startsWith(LOOK_PREFIX) ? k.slice(LOOK_PREFIX.length) : null;
    if (cls !== null) {
      if (!isCarClassId(cls) || !isObject(v)) continue;
      out[k] = parseSettings(JSON.stringify({ ...DEFAULT_SETTINGS, carLooks: { [cls]: v } })).carLooks[cls];
    } else if (
      k !== "carLooks" &&
      Object.hasOwn(SETTING_SCOPE, k) &&
      SETTING_SCOPE[k as keyof UserSettings] === "synced"
    )
      out[k] = parseSettings(JSON.stringify({ ...DEFAULT_SETTINGS, [k]: v }))[k as keyof UserSettings];
  }
  return out;
}

/** `patch` over `current`: the later value wins, but a finished tutorial stays finished. */
export function mergeSettings(
  current: Record<string, unknown>,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  const out = { ...current, ...patch };
  if (current.tutorialDone === true) out.tutorialDone = true;
  if (typeof current.tutorialSeenVersion === "number")
    out.tutorialSeenVersion = Math.max(current.tutorialSeenVersion, Number(out.tutorialSeenVersion) || 0);
  return out;
}

// ------------------------------------------------------------------ events

export type SaveEvent =
  /** `id` is the cash key: `race:...`, `arena:...` or `cup:<runId>`. */
  | { kind: "award"; id: string; lines: EarningLine[] }
  | { kind: "buy"; id: string; carClass: CarClassId; part: TunePart; toStage: number }
  /** `key` is a recordKey(). */
  | { kind: "record"; id: string; key: string; total: number; lap: number; carClass?: CarClassId }
  /** `key` is a cupRecordKey(). */
  | { kind: "cup"; id: string; key: string; points: number; place: number; carClass?: CarClassId };

export type Refusal = "invalid" | "stage" | "cash";
export type EventResult = { id: string; ok: true } | { id: string; ok: false; reason: Refusal };

/** Most events in one request. */
export const MAX_EVENTS = 100;
export const MAX_CASH = 1e9;
const RECORD_KEY = /^[a-z0-9-]{1,40}:[1-9]\d?$/;
const CUP_KEY = /^[a-z0-9-]{1,40}:[a-z]{1,10}(:stock)?$/;

/** The most a race can pay by the game's own rules. */
export function maxRaceAward(): number {
  const C = TUNING.cash;
  const best = { finished: true, position: 1, fieldSize: 8, dealt: 1e6, wrecks: 1e3, taken: 0 };
  const difficultyMult = Math.max(...Object.values(C.difficulty));
  return raceEarnings({ ...best, difficultyMult, lengthMult: C.length.max }).total;
}

export function maxCupAward(): number {
  return Math.max(...BOT_DIFFICULTIES.map((d) => cupEarnings(1, d).reduce((a, l) => a + l.amount, 0)));
}

function cleanLines(raw: unknown, cap: number): EarningLine[] {
  let room = cap;
  const out: EarningLine[] = [];
  for (const l of Array.isArray(raw) ? raw.slice(0, 20) : []) {
    if (!isObject(l) || typeof l.id !== "string" || typeof l.label !== "string" || typeof l.amount !== "number")
      continue;
    const amount = Math.min(room, Math.floor(l.amount));
    if (!(amount > 0)) continue;
    room -= amount;
    out.push({ id: l.id.slice(0, 24), label: l.label.slice(0, 40), amount });
  }
  return out;
}

/** An event from outside, or null when it makes no sense. Pay above the cap is cut. */
export function parseEvent(raw: unknown): SaveEvent | null {
  if (!isObject(raw) || typeof raw.id !== "string" || raw.id.length > 120) return null;
  const { id, kind } = raw;
  const carClass = isCarClassId(raw.carClass) ? raw.carClass : undefined;
  if (kind === "award") {
    const m = /^(race|arena|cup):./.exec(id);
    if (!m) return null;
    const lines = cleanLines(raw.lines, m[1] === "cup" ? maxCupAward() : maxRaceAward());
    return lines.length > 0 ? { kind, id, lines } : null;
  }
  if (kind === "buy") {
    const part = TUNE_PARTS.find((p) => p === raw.part);
    const toStage = raw.toStage;
    if (!id.startsWith("buy:") || !carClass || !part || typeof toStage !== "number") return null;
    return Number.isInteger(toStage) && toStage >= 1 && toStage <= MAX_TUNE_STAGE
      ? { kind, id, carClass, part, toStage }
      : null;
  }
  if (typeof raw.key !== "string") return null;
  const cls = carClass ? { carClass } : {};
  if (kind === "record") {
    const r = cleanMapRecord({ bestTotal: raw.total, bestLap: raw.lap });
    if (!id.startsWith("record:") || !RECORD_KEY.test(raw.key) || !r) return null;
    return { kind, id, key: raw.key, total: r.bestTotal, lap: r.bestLap, ...cls };
  }
  if (kind === "cup") {
    const r = cleanCupRecord({ bestPoints: raw.points, bestPlace: raw.place, timesWon: 0, played: 1 });
    if (!id.startsWith("cupResult:") || !CUP_KEY.test(raw.key) || !r) return null;
    return { kind, id, key: raw.key, points: r.bestPoints, place: r.bestPlace, ...cls };
  }
  return null;
}

/** Applies one new event to `save` (changed in place), or says why not. The caller has checked that its id is new. */
export function applyEvent(save: Pick<SaveData, "progress" | "records" | "cups">, e: SaveEvent): EventResult {
  const p = save.progress;
  if (e.kind === "award") {
    const total = e.lines.reduce((a, l) => a + l.amount, 0);
    p.cash = Math.min(MAX_CASH, p.cash + total);
    p.lifetime = Math.min(MAX_CASH, p.lifetime + total);
    p.races += 1;
  } else if (e.kind === "buy") {
    const cost = TUNING.cash.stageCost[e.toStage - 1]!;
    // the stage must be the next one: two devices that bought the same stage offline pay once
    if ((p.tunes[e.carClass]?.[e.part] ?? 0) !== e.toStage - 1) return { id: e.id, ok: false, reason: "stage" };
    if (p.cash < cost) return { id: e.id, ok: false, reason: "cash" };
    p.cash -= cost;
    p.tunes[e.carClass] = { ...p.tunes[e.carClass], [e.part]: e.toStage };
  } else if (e.kind === "record") {
    const prev = save.records[e.key];
    const faster = !prev || e.total < prev.bestTotal;
    const bestClass = faster ? e.carClass : prev.bestClass;
    save.records[e.key] = {
      bestTotal: faster ? e.total : prev.bestTotal,
      bestLap: prev ? Math.min(prev.bestLap, e.lap) : e.lap,
      ...(bestClass ? { bestClass } : {}),
    };
  } else {
    const prev = save.cups[e.key];
    const better = !prev || e.points > prev.bestPoints;
    const bestClass = better ? e.carClass : prev.bestClass;
    save.cups[e.key] = {
      bestPoints: better ? e.points : prev.bestPoints,
      bestPlace: Math.min(prev?.bestPlace ?? e.place, e.place),
      timesWon: (prev?.timesWon ?? 0) + (e.place === 1 ? 1 : 0),
      played: (prev?.played ?? 0) + 1,
      ...(bestClass ? { bestClass } : {}),
    };
  }
  return { id: e.id, ok: true };
}

// ------------------------------------------------------------------ what a device sends

/** What a device has not sent yet, and the body of `POST /v1/sync`. */
export interface SaveChanges {
  profile?: Partial<SaveProfile>;
  settings?: Record<string, unknown>;
  /** Null: the cup is done or abandoned. */
  cupRun?: CupRun | null;
  events?: SaveEvent[];
}

export function cleanProfile(raw: unknown): Partial<SaveProfile> {
  if (!isObject(raw)) return {};
  return {
    ...(typeof raw.nickname === "string" ? { nickname: sanitizeName(raw.nickname) } : {}),
    ...(isAvatarId(raw.avatar) ? { avatar: raw.avatar } : {}),
  };
}

/** The save with a device's unsent changes on top: what the player sees until they are sent. */
export function withChanges<T extends SaveData>(save: T, changes: SaveChanges): T {
  const out = structuredClone(save);
  Object.assign(out.profile, changes.profile);
  out.settings = mergeSettings(out.settings, changes.settings ?? {});
  if (changes.cupRun !== undefined) out.cupRun = changes.cupRun;
  for (const e of changes.events ?? []) applyEvent(out, e); // one that no longer fits is refused by the service too
  return out;
}

/** A guest save (or one from the old address) from outside, every field through the game's own checks. */
export function cleanSave(raw: unknown): SaveData {
  const r = isObject(raw) ? raw : {};
  const p = parseProgress({ ...(isObject(r.progress) ? r.progress : {}), version: 1 });
  const tunes: SaveProgress["tunes"] = {};
  for (const [cls, tune] of Object.entries(p.tunes))
    tunes[cls as CarClassId] = Object.fromEntries(Object.entries(tune).filter(([, stage]) => stage > 0));
  const table = <T>(v: unknown, key: RegExp, clean: (x: unknown) => T | null): Record<string, T> => {
    const out: Record<string, T> = {};
    for (const [k, x] of isObject(v) ? Object.entries(v).slice(0, 500) : []) {
      const row = key.test(k) ? clean(x) : null;
      if (row) out[k] = row;
    }
    return out;
  };
  return {
    profile: { nickname: "Player", avatar: DEFAULT_AVATAR, ...cleanProfile(r.profile) },
    progress: { cash: p.cash, lifetime: p.lifetime, races: p.races, tunes },
    settings: cleanSettings(r.settings),
    records: table(r.records, RECORD_KEY, cleanMapRecord),
    cups: table(r.cups, CUP_KEY, cleanCupRecord),
    cupRun: sanitizeCupRun(r.cupRun),
  };
}

/** Whether a save holds anything a player would miss. */
export function hasProgress(s: SaveData): boolean {
  return (
    s.progress.lifetime > 0 ||
    s.progress.cash > 0 ||
    [s.progress.tunes, s.records, s.cups].some((t) => Object.keys(t).length > 0) ||
    s.cupRun !== null
  );
}
