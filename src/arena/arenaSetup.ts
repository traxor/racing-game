// Battle arena setup (docs/PLAN-v40-battle-arena.md): the game modes and the lives / time options, with their sanitizer.
// Pure and DOM-free; shared by App, the session, the lobby and the server.
import { TUNING } from "../config/tuning";

/** `RaceSetup.gameMode`: absent = "race". The arena modes need a map with an `arena` spec. */
export type GameMode = "race" | "lastStanding" | "koRace";
export type ArenaMode = "lastStanding" | "koRace";

/** The arena options of a race. `durationS` is the KO race length; Last car standing has the fixed cap `TUNING.arena.capS`. */
export interface ArenaOptions {
  lives: number;
  durationS: number;
}

export const isArenaMode = (m: unknown): m is ArenaMode => m === "lastStanding" || m === "koRace";

/** A stored / received game mode: anything unknown is "race". */
export function sanitizeGameMode(m: unknown): GameMode {
  return isArenaMode(m) ? m : "race";
}

const clampInt = (v: unknown, min: number, max: number, def: number): number => {
  const n = typeof v === "number" && Number.isFinite(v) ? Math.round(v) : def;
  return Math.min(max, Math.max(min, n));
};

/** Lives and KO-race length, clamped to `TUNING.arena` ranges; missing / invalid fields take the defaults (or the map's). */
export function sanitizeArenaOptions(raw: unknown, defaults: Partial<ArenaOptions> = {}): ArenaOptions {
  const A = TUNING.arena;
  const o = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  return {
    lives: clampInt(o.lives, A.livesMin, A.livesMax, defaults.lives ?? A.defaultLives),
    durationS: clampInt(o.durationS, A.durationMinS, A.durationMaxS, defaults.durationS ?? A.defaultDurationS),
  };
}

/**
 * The mode a session runs: an arena mode only on a map with an arena (`hasArena`); an arena map with no mode set is a KO race
 * (an arena has no laps to race).
 */
export function resolveGameMode(requested: GameMode | undefined, hasArena: boolean): GameMode {
  if (!hasArena) return "race";
  return isArenaMode(requested) ? requested : "koRace";
}
