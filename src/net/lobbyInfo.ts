// Sanitisers for what the server sends the menu: the lobby state and a race result. The client can be pointed at any
// server (`?server=`, the address field), and the menu indexes these blindly (CAR_CLASS_INFO[carClass], color[0],
// standings rows), so a malformed message must never throw inside a state listener. Pure and DOM-free; a well-formed
// message comes out structurally identical (same keys, same order, same values).
import { isBotDifficulty } from "../ai/types";
import { isAvatarId } from "../race/avatars";
import type { RaceResult, RecordInfo, Standing, StandingStats } from "../app/AppState";
import type { RacerDamageStats } from "../race/DamageLedger";
import { DEFAULT_CAR_CLASS, isCarClassId } from "../vehicle/CarClass";
import { getMap } from "../maps";
import { parseLookWire } from "../vehicle/carLook";
import { cleanChatText } from "../server/chat";
import { CHAT_HISTORY_LINES, MAX_PLAYERS } from "./protocol";
import type { ChatLine, LobbyInfo, LobbyPlayer, NetRacer } from "./protocol";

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
  const look = x.look === undefined ? null : parseLookWire(x.look);
  if (look) p.look = look;
  if (isAvatarId(x.av)) p.av = x.av;
  if (isBotDifficulty(x.bot)) p.bot = x.bot;
  if (isNum(x.rttMs) && x.rttMs >= 0) p.rttMs = x.rttMs;
  if (x.spectating === true) p.spectating = true;
  // v30: a vote counts only for a map this client knows (the menu looks it up)
  if (typeof x.vote === "string" && getMap(x.vote)) p.vote = x.vote;
  return p;
}

/** One chat line from the wire (`chat.line`, `chatHistory.lines[i]`), or null when it is not a usable line. The text is
 *  cleaned again (never trust the server), the name is cut to LOBBY_NAME_MAX characters. */
export function sanitizeChatLine(x: unknown): ChatLine | null {
  if (!isObj(x) || !isNum(x.id) || !Number.isInteger(x.id) || !isNum(x.from)) return null;
  const t = cleanChatText(x.t);
  if (t === null) return null;
  const name = cleanChatText(x.name);
  return {
    id: x.id,
    from: x.from,
    name: name === null ? "Player" : text(name, LOBBY_NAME_MAX, "Player"),
    t,
    at: isNum(x.at) ? x.at : 0,
  };
}

/** A `chatHistory` message's lines: usable ones only, oldest first, at most CHAT_HISTORY_LINES (the newest). */
export function sanitizeChatHistory(msg: unknown): ChatLine[] {
  if (!isObj(msg) || !Array.isArray(msg.lines)) return [];
  const out: ChatLine[] = [];
  for (const l of msg.lines) {
    const line = sanitizeChatLine(l);
    if (line) out.push(line);
  }
  return out.length > CHAT_HISTORY_LINES ? out.slice(out.length - CHAT_HISTORY_LINES) : out;
}

/**
 * The lobby state from a server `lobby` message, safe for the menu: null when it has no player list at all. Rows that
 * are not objects or have no numeric id are dropped; a bad name, class or colour falls back (name "Player", the default
 * class, a grey paint); an unknown bot difficulty, a bad ping or a `spectating` other than true is left out; hostId -1 (nobody), laps 3, phase "lobby"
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
    ...(isObj(msg.nextRace) && isNum(msg.nextRace.inMs) && msg.nextRace.inMs >= 0
      ? { nextRace: { inMs: Math.min(msg.nextRace.inMs, 600_000) } }
      : {}),
  };
}

/** A `raceStart` message, sanitised (see sanitizeRaceStart). */
export interface RaceStartInfo {
  mapId: string;
  laps: number;
  racers: NetRacer[];
  startTick: number;
  gridSeed: number;
  /** v31: the world events' seed (absent from an older server: the replica then shows no events). */
  worldSeed?: number;
  /** The answer to a `spectate` request (the receiver is no racer). */
  spectate?: true;
}

function netRacer(x: unknown): NetRacer | null {
  if (!isObj(x) || !isNum(x.index) || !Number.isInteger(x.index) || !isNum(x.playerId)) return null;
  const r: NetRacer = {
    index: x.index,
    playerId: x.playerId,
    name: text(x.name, LOBBY_NAME_MAX, "Driver"),
    color: color(x.color),
    carClass: isCarClassId(x.carClass) ? x.carClass : DEFAULT_CAR_CLASS,
  };
  const look = x.look === undefined ? null : parseLookWire(x.look);
  if (look) r.look = look;
  if (isAvatarId(x.av)) r.av = x.av;
  if (isBotDifficulty(x.bot)) r.bot = x.bot;
  return r;
}

/**
 * A `raceStart` message (a racer's, or a spectator's with `spectate: true`), safe for the replica session, which builds
 * one car per racer and indexes them by `index`: null when the racer list is missing, empty, longer than any room, or
 * its indices are not exactly 0..n-1 (the race cannot be shown); a racer's bad name, class or colour falls back (name
 * "Driver", the default class, a grey paint) and an unknown bot difficulty is left out. A bad `mapId` reads "" (the App
 * then reports an unknown map), bad laps 1, bad ticks / seeds 0. A well-formed message comes out with the same values.
 */
export function sanitizeRaceStart(msg: unknown): RaceStartInfo | null {
  if (!isObj(msg) || !Array.isArray(msg.racers)) return null;
  if (msg.racers.length === 0 || msg.racers.length > MAX_LOBBY_ROWS) return null;
  const racers: NetRacer[] = [];
  for (const row of msg.racers) {
    const r = netRacer(row);
    if (!r) return null;
    racers.push(r);
  }
  const seen = new Set(racers.map((r) => r.index));
  if (seen.size !== racers.length || racers.some((r) => r.index < 0 || r.index >= racers.length)) return null;
  const out: RaceStartInfo = {
    mapId: typeof msg.mapId === "string" ? msg.mapId : "",
    laps: isNum(msg.laps) && Number.isInteger(msg.laps) && msg.laps >= 1 ? msg.laps : 1,
    racers,
    startTick: isNum(msg.startTick) ? msg.startTick : 0,
    gridSeed: isNum(msg.gridSeed) ? msg.gridSeed : 0,
  };
  if (isNum(msg.worldSeed) && Number.isInteger(msg.worldSeed)) out.worldSeed = msg.worldSeed;
  if (msg.spectate === true) out.spectate = true;
  return out;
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
  if (!isAvatarId(x.avatar)) delete s.avatar;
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
  if ("spectator" in raw) {
    if (raw.spectator === true) r.spectator = true;
    else delete r.spectator;
  }
  if ("mostDamage" in raw) {
    const m = raw.mostDamage;
    if (!(isNum(m) && Number.isInteger(m) && m >= 0 && m < standings.length)) delete r.mostDamage;
  }
  return r;
}
