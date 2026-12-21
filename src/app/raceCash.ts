// What a finished race pays (v37 WP6b): the glue between a RaceResult, the map and `raceEarnings` (race/earnings.ts).
// Pure: App calls it once per result and pays the lines through `awardCash`.
import type { BotDifficulty } from "../ai/types";
import { getMap } from "../maps";
import { difficultyMultiplier, lengthMultiplier, raceEarnings } from "../race/earnings";
import type { Earnings, EarningsMode } from "../race/earnings";
import { approxLapSeconds } from "../ui/menu/mapCard";
import { trackLength } from "../ui/menu/menuLogic";
import type { RaceResult } from "./AppState";

export interface RaceCashContext {
  /** Offline: the setup's bot difficulty; online: the bots of the lobby; null / empty = no bots. */
  difficulty?: BotDifficulty | readonly BotDifficulty[] | null;
  /** `RaceSetup.gameMode` (absent = "race"). */
  gameMode?: EarningsMode;
  /** An arena match: its length in seconds for the length multiplier (a KO race's clock; the Last car standing cap), since an arena has no laps. */
  matchSeconds?: number;
}

/** The own car's approximate race length in seconds (the map's lap estimate x laps); 0 for an unknown map. */
export function raceSeconds(mapId: string, laps: number): number {
  const m = getMap(mapId);
  return m ? approxLapSeconds(trackLength(m.controlPoints)) * Math.max(1, laps) : 0;
}

/** The earnings of the own car in `result`; null for a spectator, an old result without damage stats or without an own row. */
export function earningsForResult(result: RaceResult, ctx: RaceCashContext = {}): Earnings | null {
  if (result.spectator) return null;
  const me = result.standings.find((s) => s.isPlayer);
  const stats = result.myStats;
  if (!me || !stats) return null;
  return raceEarnings({
    ...(ctx.gameMode ? { gameMode: ctx.gameMode } : {}),
    finished: me.finished,
    position: result.position,
    fieldSize: result.standings.length,
    dealt: stats.dealt,
    wrecks: stats.wrecks,
    taken: stats.taken,
    difficultyMult: difficultyMultiplier(ctx.difficulty ?? null),
    lengthMult: lengthMultiplier(ctx.matchSeconds ?? raceSeconds(result.mapId, result.laps)),
  });
}

/** The start stamp of a new race: `now`, but always above the previous one, so no two races of one session share a key. */
export const nextRaceStamp = (previous: number, now: number): number => Math.max(now, previous + 1);

/** The key one race pays under (idempotent): `race:<mapId>:<startedAt>`. */
export const raceCashKey = (mapId: string, startedAt: number): string => `race:${mapId}:${startedAt}`;

/** The key one arena match pays under (idempotent): `arena:<mapId>:<startedAt>`. */
export const arenaCashKey = (mapId: string, startedAt: number): string => `arena:${mapId}:${startedAt}`;
