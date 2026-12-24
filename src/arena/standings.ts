// Battle arena standings (docs/PLAN-v40-battle-arena.md): the order of the racers, best first. Pure.
import type { ArenaMode } from "./arenaSetup";
import type { ArenaRacer } from "./arenaRules";

/**
 * Best first, as racer indices.
 *  - KO race: most KOs, then fewer deaths, then the earlier last KO (a racer with no KO after one with), then index.
 *  - Last car standing: racers with a life first (more lives, then more health, then more KOs), then the eliminated ones,
 *    the one who lasted longest first (later `outTick`), then more KOs, then index.
 * `health(i)`: 0..1, the tie-break among the racers still alive at the cap.
 */
export function arenaOrder(
  mode: ArenaMode,
  racers: readonly ArenaRacer[],
  health: (i: number) => number = () => 1,
): number[] {
  return racers.map((_, i) => i).sort((a, b) => compare(mode, racers, health, a, b) || a - b);
}

/** < 0: racer `a` is ahead of `b`; 0: nothing separates them (`arenaOrder` then goes by index). */
function compare(
  mode: ArenaMode,
  racers: readonly ArenaRacer[],
  health: (i: number) => number,
  a: number,
  b: number,
): number {
  const ra = racers[a]!;
  const rb = racers[b]!;
  if (mode === "koRace") {
    // (no KO yet = a tick no KO can have; two of them are level, and Infinity - Infinity is not 0)
    const ta = ra.lastKoTick < 0 ? Number.MAX_SAFE_INTEGER : ra.lastKoTick;
    const tb = rb.lastKoTick < 0 ? Number.MAX_SAFE_INTEGER : rb.lastKoTick;
    return rb.kos - ra.kos || ra.deaths - rb.deaths || ta - tb;
  }
  if (ra.out !== rb.out) return ra.out ? 1 : -1;
  if (!ra.out) return rb.lives - ra.lives || health(b) - health(a) || rb.kos - ra.kos;
  return rb.outTick - ra.outTick || rb.kos - ra.kos;
}

/**
 * 1-based place of `racer` during the match, level racers sharing one (1, 1, 3): what the weapons and the bots read as the race
 * position. The standings have to put level racers in some order, but aiming at "the leader" by index would mean the player.
 */
export function arenaPlace(
  mode: ArenaMode,
  racers: readonly ArenaRacer[],
  health: (i: number) => number,
  racer: number,
): number {
  let place = 1;
  for (let i = 0; i < racers.length; i++) if (i !== racer && compare(mode, racers, health, i, racer) < 0) place++;
  return place;
}

/**
 * Last car standing, a draw: nobody has a life and two or more racers share the latest `outTick` (they went out on the same
 * tick). Those racers, in index order; else empty. There is no hidden tie-break between them.
 */
export function arenaDraw(mode: ArenaMode, racers: readonly ArenaRacer[]): number[] {
  if (mode !== "lastStanding" || racers.length < 2 || racers.some((r) => !r.out)) return [];
  const last = Math.max(...racers.map((r) => r.outTick));
  const drawn = racers.map((_, i) => i).filter((i) => racers[i]!.outTick === last);
  return drawn.length > 1 ? drawn : [];
}

/** 1-based rank of every racer (index = racer), from `arenaOrder`; the racers of a draw share place 1. */
export function arenaRanks(mode: ArenaMode, racers: readonly ArenaRacer[], health?: (i: number) => number): number[] {
  const out = racers.map(() => 0);
  arenaOrder(mode, racers, health).forEach((racer, pos) => (out[racer] = pos + 1));
  for (const racer of arenaDraw(mode, racers)) out[racer] = 1;
  return out;
}
