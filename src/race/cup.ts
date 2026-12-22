// Grand Prix series model (docs/PLAN-v39-grand-prix.md): a fixed list of maps raced back to back against one field, with a
// points table. Pure and DOM-free: the App holds the only copy of a CupRun and saves it between races.
import { isBotDifficulty } from "../ai/types";
import type { BotDifficulty } from "../ai/types";
import { DEFAULT_SETTINGS } from "../app/AppState";
import type { RaceResult, RaceSetup, Standing } from "../app/AppState";
import { TUNING } from "../config/tuning";
import { getMap } from "../maps";
import { isCarClassId } from "../vehicle/CarClass";
import { cloneLook, sanitizeCarLook } from "../vehicle/carLook";
import type { CarLook } from "../vehicle/carLook";
import type { CarClassId } from "../vehicle/CarClass";
import { PLAYER_NAME } from "./drivers";
import { getCup } from "./cups";

export const CUP_RUN_VERSION = 1;

export interface CupDef {
  id: string;
  name: string;
  /** The races in order. */
  mapIds: readonly string[];
  /** Laps per race; absent = each map's default laps. */
  laps?: readonly number[];
}

/** What one race scored one row. */
export interface RaceScore {
  position: number;
  ko: number;
  damage: number;
  fastestLap: number;
  total: number;
}

export interface CupRow {
  /** The racer's display name; the player is "You". Rows are keyed by it. */
  name: string;
  avatar?: string;
  isPlayer: boolean;
  points: number;
  wins: number;
  kos: number;
  dealt: number;
  /** Best finishing position over the races (0 = no race yet). */
  bestPos: number;
  /** Points per race, in race order. */
  perRace: number[];
  /** The last race's score split (position points + bonuses), for the points panel. */
  last?: RaceScore;
}

export interface CupRun {
  cupId: string;
  /** Names a run (cash key `cup:<runId>`, saved with it). */
  runId: string;
  /** The bot deal seed: classes, paints and looks of the field, the same for every race. */
  fieldSeed: number;
  botNames: string[];
  botCount: number;
  difficulty: BotDifficulty;
  /** The player's car class, locked for the cup. */
  carClass: CarClassId;
  /** The player's car look when the cup started, kept so a resumed cup races in the same paint (absent in a run saved before WP3). */
  look?: CarLook;
  /** Raced with upgrades (the bought stages, tuned bots) or stock, chosen at the start and locked for the cup. Absent (a run saved before) = on. */
  upgrades?: boolean;
  /** Races done; the next race is `mapIds[raceIndex]`. */
  raceIndex: number;
  rows: CupRow[];
  version: number;
}

/** Whether the cup races with upgrades: the run's own choice, on for a run saved before the choice existed. */
export function cupUpgrades(run: Pick<CupRun, "upgrades">): boolean {
  return run.upgrades !== false;
}

/** What "Play again" on a finished run starts: the same cup with that run's own Stock / Upgrades choice (not the setting). */
export function cupReplayArgs(run: Pick<CupRun, "cupId" | "upgrades">): [cupId: string, upgrades: boolean] {
  return [run.cupId, cupUpgrades(run)];
}

/** The bots a new cup starts with: a cup always has opponents, so "no bots" in the settings means the default field. */
export function cupBotCount(setting: number): number {
  return setting > 0 ? setting : DEFAULT_SETTINGS.botCount;
}

/** A run saved without bots (before `cupBotCount`) can be finished, but wins nothing. */
export function cupHasOpponents(run: Pick<CupRun, "botCount">): boolean {
  return run.botCount > 0;
}

export function cupDefOf(run: CupRun): CupDef | undefined {
  return getCup(run.cupId);
}

export function newCupRun(
  def: CupDef,
  opts: {
    runId: string;
    fieldSeed: number;
    botNames: readonly string[];
    difficulty: BotDifficulty;
    carClass: CarClassId;
    look?: CarLook;
    playerAvatar?: string;
    /** Absent = on. */
    upgrades?: boolean;
  },
): CupRun {
  const row = (name: string, isPlayer: boolean, avatar?: string): CupRow => ({
    name,
    ...(avatar ? { avatar } : {}),
    isPlayer,
    points: 0,
    wins: 0,
    kos: 0,
    dealt: 0,
    bestPos: 0,
    perRace: [],
  });
  return {
    cupId: def.id,
    runId: opts.runId,
    fieldSeed: opts.fieldSeed >>> 0,
    botNames: [...opts.botNames],
    botCount: opts.botNames.length,
    difficulty: opts.difficulty,
    carClass: opts.carClass,
    ...(opts.look ? { look: cloneLook(opts.look) } : {}),
    upgrades: opts.upgrades !== false,
    raceIndex: 0,
    rows: [row(PLAYER_NAME, true, opts.playerAvatar), ...opts.botNames.map((n) => row(n, false))],
    version: CUP_RUN_VERSION,
  };
}

/**
 * The score of every row of a race: position points (a DNF scores none; cars placed by progress after an early end keep
 * theirs), +1 per KO (capped), +1 the most damage dealt, +1 the fastest lap (a finisher). Keyed by name.
 */
export function raceScore(standings: readonly Standing[]): Record<string, RaceScore> {
  const t = TUNING.cup;
  const out: Record<string, RaceScore> = {};
  let fastest: Standing | null = null;
  let most: Standing | null = null;
  const better = (a: Standing, b: Standing): boolean => a.position < b.position;
  for (const s of standings) {
    if (s.finished && s.bestLap !== null && s.bestLap > 0) {
      if (!fastest || s.bestLap < fastest.bestLap! || (s.bestLap === fastest.bestLap && better(s, fastest)))
        fastest = s;
    }
    const d = s.stats?.dealt ?? 0;
    if (d > 0) {
      const md = most?.stats?.dealt ?? 0;
      if (!most || d > md || (d === md && better(s, most))) most = s;
    }
  }
  for (const s of standings) {
    const dnf = !s.finished && s.gap === "DNF";
    const position = dnf ? 0 : (t.positionPoints[s.position - 1] ?? 0);
    const ko = Math.min(t.koCap, Math.max(0, Math.floor(s.stats?.wrecks ?? 0))) * t.koBonus;
    const damage = most === s ? t.damageBonus : 0;
    const fastestLap = fastest === s ? t.fastestLapBonus : 0;
    out[s.name] = { position, ko, damage, fastestLap, total: position + ko + damage + fastestLap };
  }
  return out;
}

/**
 * The run after race `index` (default: the next one). Pure: a new run. A result for a race already counted (a restart, a
 * second call), for another index, or for the wrong map returns `run` itself, so scoring is idempotent per race index.
 */
export function applyRace(run: CupRun, result: RaceResult, index: number = run.raceIndex, def?: CupDef): CupRun {
  const d = def ?? cupDefOf(run);
  if (!d || index !== run.raceIndex || index >= d.mapIds.length || result.mapId !== d.mapIds[index]) return run;
  const scores = raceScore(result.standings);
  const byName = new Map(result.standings.map((s) => [s.name, s]));
  const rows = run.rows.map((r) => {
    const sc = scores[r.name];
    const st = byName.get(r.name);
    if (!sc || !st) return { ...r, perRace: [...r.perRace, 0], last: undefined };
    return {
      ...r,
      ...(st.avatar ? { avatar: st.avatar } : {}),
      points: r.points + sc.total,
      wins: r.wins + (st.position === 1 ? 1 : 0),
      kos: r.kos + Math.max(0, Math.floor(st.stats?.wrecks ?? 0)),
      dealt: r.dealt + Math.max(0, Math.floor(st.stats?.dealt ?? 0)),
      bestPos: r.bestPos === 0 ? st.position : Math.min(r.bestPos, st.position),
      perRace: [...r.perRace, sc.total],
      last: sc,
    };
  });
  return { ...run, rows, raceIndex: run.raceIndex + 1 };
}

/** The table: points, then wins, then best finish, then total damage, then name (stable). */
export function cupTable(run: CupRun): CupRow[] {
  return [...run.rows].sort(
    (a, b) =>
      b.points - a.points ||
      b.wins - a.wins ||
      (a.bestPos || 99) - (b.bestPos || 99) ||
      b.dealt - a.dealt ||
      (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
  );
}

export function isCupDone(run: CupRun, def?: CupDef): boolean {
  const d = def ?? cupDefOf(run);
  return !d || run.raceIndex >= d.mapIds.length;
}

/** The next race's map id; null when the cup is done. */
export function nextCupMap(run: CupRun, def?: CupDef): string | null {
  const d = def ?? cupDefOf(run);
  return d?.mapIds[run.raceIndex] ?? null;
}

/** The top three rows of the final table. */
export function podium(run: CupRun): CupRow[] {
  return cupTable(run).slice(0, 3);
}

/** The player's place in the table (1-based), 0 when there is no player row. */
export function playerPlace(run: CupRun): number {
  return cupTable(run).findIndex((r) => r.isPlayer) + 1;
}

/** The setup of the run's next race: its map and laps, the locked class, the same bots (names, seed) and `cup` attached. */
export function cupSetupFor(run: CupRun, base: RaceSetup, def?: CupDef): RaceSetup | null {
  const d = def ?? cupDefOf(run);
  const mapId = nextCupMap(run, d);
  const map = mapId ? getMap(mapId) : undefined;
  if (!d || !mapId || !map) return null;
  return {
    ...base,
    mapId,
    laps: d.laps?.[run.raceIndex] ?? map.defaultLaps,
    mode: "singlePlayer",
    carClass: run.carClass,
    upgrades: cupUpgrades(run),
    bots: { count: run.botCount, difficulty: run.difficulty, names: run.botNames, dealSeed: run.fieldSeed },
    cup: run,
  };
}

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const count = (v: unknown): v is number => num(v) && Number.isInteger(v) && v >= 0;

function sanitizeRow(raw: unknown, raceIndex: number): CupRow | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.name !== "string" || r.name.length === 0 || r.name.length > 40) return null;
  if (!count(r.points) || !count(r.wins) || !count(r.kos) || !count(r.dealt) || !count(r.bestPos)) return null;
  if (!Array.isArray(r.perRace) || r.perRace.length !== raceIndex || !r.perRace.every(count)) return null;
  let last: RaceScore | undefined;
  if (r.last !== undefined) {
    const l = r.last as Record<string, unknown> | null;
    if (!l || !count(l.position) || !count(l.ko) || !count(l.damage) || !count(l.fastestLap) || !count(l.total))
      return null;
    last = { position: l.position, ko: l.ko, damage: l.damage, fastestLap: l.fastestLap, total: l.total };
  }
  return {
    name: r.name,
    ...(typeof r.avatar === "string" && r.avatar.length <= 40 ? { avatar: r.avatar } : {}),
    isPlayer: r.isPlayer === true,
    points: r.points,
    wins: r.wins,
    kos: r.kos,
    dealt: r.dealt,
    bestPos: r.bestPos,
    perRace: [...(r.perRace as number[])],
    ...(last ? { last } : {}),
  };
}

/** A stored run, or null when anything is off (unknown cup, wrong lengths, NaN, a row that does not match the field): the cup is dropped. */
export function sanitizeCupRun(raw: unknown): CupRun | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (r.version !== CUP_RUN_VERSION || typeof r.cupId !== "string") return null;
  const def = getCup(r.cupId);
  if (!def) return null;
  if (def.mapIds.some((id) => !getMap(id))) return null;
  if (typeof r.runId !== "string" || r.runId.length === 0 || r.runId.length > 64) return null;
  if (!count(r.fieldSeed) || r.fieldSeed > 0xffffffff) return null;
  if (!count(r.raceIndex) || r.raceIndex > def.mapIds.length) return null;
  if (!isBotDifficulty(r.difficulty) || !isCarClassId(r.carClass)) return null;
  if (
    !Array.isArray(r.botNames) ||
    r.botNames.length > 7 ||
    !r.botNames.every((n) => typeof n === "string" && n.length > 0 && n.length <= 40)
  )
    return null;
  const botNames = r.botNames as string[];
  if (r.botCount !== botNames.length || new Set([PLAYER_NAME, ...botNames]).size !== botNames.length + 1) return null;
  if (!Array.isArray(r.rows) || r.rows.length !== botNames.length + 1) return null;
  const rows: CupRow[] = [];
  for (const x of r.rows) {
    const row = sanitizeRow(x, r.raceIndex);
    if (!row) return null;
    rows.push(row);
  }
  const names = new Set(rows.map((x) => x.name));
  if (!names.has(PLAYER_NAME) || botNames.some((n) => !names.has(n))) return null;
  return {
    cupId: def.id,
    runId: r.runId,
    fieldSeed: r.fieldSeed,
    botNames: [...botNames],
    botCount: botNames.length,
    difficulty: r.difficulty,
    carClass: r.carClass,
    ...(r.look !== undefined ? { look: sanitizeCarLook(r.look) } : {}),
    upgrades: r.upgrades !== false,
    raceIndex: r.raceIndex,
    rows: rows.map((x) => ({ ...x, isPlayer: x.name === PLAYER_NAME })),
    version: CUP_RUN_VERSION,
  };
}
