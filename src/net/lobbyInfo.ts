// Sanitisers for what the server sends the menu: the lobby state and a race result. The client can be pointed at any
// server (`?server=`, the address field), and the menu indexes these blindly (CAR_CLASS_INFO[carClass], color[0],
// standings rows), so a malformed message must never throw inside a state listener. Pure and DOM-free; a well-formed
// message comes out structurally identical (same keys, same order, same values).
import { isBotDifficulty } from "../ai/types";
import type { RaceResult, RecordInfo, Standing, StandingStats } from "../app/AppState";
import type { RacerDamageStats } from "../race/DamageLedger";
import { DEFAULT_CAR_CLASS, isCarClassId } from "../vehicle/CarClass";
import { MAX_PLAYERS } from "./protocol";
import type { LobbyInfo, LobbyPlayer } from "./protocol";

/** Display names are at most this many characters (the server's own limit, server/validate.ts). */
export const LOBBY_NAME_MAX = 16;
/** Result rows carry display names too ("You", driver names); a little more room than a lobby name. */
const RESULT_NAME_MAX = 24;
/** More rows than any real lobby can hold (MAX_PLAYERS seats plus players waiting for the next race): a DOM bound only. */
const MAX_LOBBY_ROWS = MAX_PLAYERS * 4;
/** Linear albedo of the paint shown for a player whose colour is missing or malformed. */
export const LOBBY_DEFAULT_COLOR: readonly [number, number, number] = [0.2, 0.2, 0.2];

type Obj = Record<string, unknown>;

const isObj = (x: unknown): x is Obj => typeof x === "object" && x !== null && !Array.isArray(x);
const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const num = (x: unknown, fallback: number): number => (isNum(x) ? x : fallback);
const numOrNull = (x: unknown): number | null => (isNum(x) ? x : null);

/** A string of at most `max` characters (code points); numbers and booleans are stringified, anything else -> `fallback`. */
function text(x: unknown, max: number, fallback: string): string {
  const s = typeof x === "string" ? x : typeof x === "number" || typeof x === "boolean" ? String(x) : fallback;
  const chars = Array.from(s);
  return chars.length > max ? chars.slice(0, max).join("") : s;
}

function color(x: unknown): [number, number, number] {
  if (Array.isArray(x) && x.length === 3 && x.every(isNum))
    return [x[0], x[1], x[2]].map((v: number) => Math.min(1, Math.max(0, v))) as [number, number, number];
  return [...LOBBY_DEFAULT_COLOR];
}

function lobbyPlayer(x: unknown): LobbyPlayer | null {
  if (!isObj(x) || !isNum(x.id)) return null;
  const p: LobbyPlayer = {
    id: x.id,
    name: text(x.name, LOBBY_NAME_MAX, "Player"),
    inRace: typeof x.inRace === "boolean" ? x.inRace : true,
    carClass: isCarClassId(x.carClass) ? x.carClass : DEFAULT_CAR_CLASS,
    color: color(x.color),
  };
  if (isBotDifficulty(x.bot)) p.bot = x.bot;
  if (isNum(x.rttMs) && x.rttMs >= 0) p.rttMs = x.rttMs;
  return p;
}

/**
 * The lobby state from a server `lobby` message, safe for the menu: null when it has no player list at all. Rows that
 * are not objects or have no numeric id are dropped; a bad name, class or colour falls back (name "Player", the default
 * class, a grey paint); an unknown bot difficulty or a bad ping is left out; hostId -1 (nobody), laps 3, phase "lobby"
 * and mapId "" (the menu shows the default map) replace bad values.
 */
export function sanitizeLobby(msg: unknown): LobbyInfo | null {
  if (!isObj(msg) || !Array.isArray(msg.players)) return null;
  const players: LobbyPlayer[] = [];
  for (const row of msg.players) {
    if (players.length >= MAX_LOBBY_ROWS) break;
    const p = lobbyPlayer(row);
    if (p) players.push(p);
  }
  return {
    players,
    hostId: isNum(msg.hostId) ? msg.hostId : -1,
    mapId: typeof msg.mapId === "string" ? msg.mapId : "",
    laps: isNum(msg.laps) && msg.laps >= 1 ? msg.laps : 3,
    phase: msg.phase === "race" ? "race" : "lobby",
  };
}

function standingStats(x: unknown): StandingStats | null {
  if (!isObj(x) || !isNum(x.dealt) || !isNum(x.wrecks) || !isNum(x.taken) || !isNum(x.hits)) return null;
  return x as unknown as StandingStats;
}

function standing(x: Obj, index: number): Standing {
  const s: Standing = {
    ...(x as unknown as Standing),
    name: text(x.name, RESULT_NAME_MAX, "Driver"),
    isPlayer: x.isPlayer === true,
    position: num(x.position, index + 1),
    finished: x.finished === true,
    totalTime: numOrNull(x.totalTime),
    bestLap: numOrNull(x.bestLap),
    lapsCompleted: num(x.lapsCompleted, 0),
    gap: text(x.gap, RESULT_NAME_MAX, ""),
  };
  if ("stats" in x) {
    const st = standingStats(x.stats);
    if (st) s.stats = st;
    else delete s.stats;
  }
  return s;
}

function recordInfo(x: unknown): RecordInfo | null {
  if (!isObj(x)) return null;
  return {
    ...(x as unknown as RecordInfo),
    previousBest: numOrNull(x.previousBest),
    previousBestLap: numOrNull(x.previousBestLap),
    previousBestClass: isCarClassId(x.previousBestClass) ? x.previousBestClass : null,
    isNewRecord: x.isNewRecord === true,
    isNewBestLap: x.isNewBestLap === true,
  };
}

function damageStats(x: unknown): RacerDamageStats | null {
  if (!isObj(x)) return null;
  for (const k of ["dealt", "blocked", "hits", "wrecks", "taken", "selfDamage", "wrecked"] as const)
    if (!isNum(x[k])) return null;
  if (!isObj(x.byWeapon) || !Object.values(x.byWeapon).every(isNum)) return null;
  return x as unknown as RacerDamageStats;
}

/**
 * A race result from a server `result` message, safe for the results screen: null when it is not an object. Bad numbers
 * fall back (0, position 1, null times), non-object standings rows are dropped, an unknown car class, a malformed
 * record / damage block or an out-of-range `mostDamage` is left out.
 */
export function sanitizeRaceResult(raw: unknown): RaceResult | null {
  if (!isObj(raw)) return null;
  const standings = Array.isArray(raw.standings) ? raw.standings.filter(isObj).map(standing) : [];
  const r: RaceResult = {
    ...(raw as unknown as RaceResult),
    mapId: typeof raw.mapId === "string" ? raw.mapId : "",
    laps: num(raw.laps, 0),
    totalTime: num(raw.totalTime, 0),
    lapTimes: Array.isArray(raw.lapTimes) ? raw.lapTimes.filter(isNum) : [],
    bestLap: num(raw.bestLap, 0),
    position: num(raw.position, 1),
    standings,
  };
  if ("carClass" in raw && !isCarClassId(raw.carClass)) delete r.carClass;
  if ("record" in raw) {
    const rec = recordInfo(raw.record);
    if (rec) r.record = rec;
    else delete r.record;
  }
  if ("myStats" in raw && !damageStats(raw.myStats)) delete r.myStats;
  if ("mostDamage" in raw) {
    const m = raw.mostDamage;
    if (!(isNum(m) && Number.isInteger(m) && m >= 0 && m < standings.length)) delete r.mostDamage;
  }
  return r;
}
