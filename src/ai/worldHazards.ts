// Bots and the world events (docs/PLAN-v31-maps.md WP1 section "Bots"): a bot knows the schedule of a crossing the way a driver
// reads the lights: it reacts only once the warning has started (or the window is open), predicts when it would be on the
// crossing and, if that overlaps the occupied window plus its margin, caps its speed so it stops `holdM` before the zone and waits.
// The margin grows with the bot's reaction time; a seeded roll per (event, cycle) with the skill's mistake rate makes it ignore
// the warning (easy bots do, experts almost never). Pure; the cap feeds `Tactics.itemSpeedCap`.
import { TUNING } from "../config/tuning";
import { basculeOpening, crossingState, hash01, newCrossingState } from "../race/worldEventMath";
import type { ResolvedEvent } from "../race/worldEventMath";

/** What a bot may know of the world's events this tick (scratch, owned by the session; `carS` is refilled per bot). */
export interface WorldAwareness {
  events: readonly ResolvedEvent[];
  seed: number;
  /** Race time, seconds. */
  t: number;
  forced: (i: number) => number | null;
  lapLength: number;
  /** This bot's lap distance (any multiple of laps: only its value modulo the lap counts). */
  carS: number;
  /** The route piece the bot is driving or has chosen (0 = main, 1.. = a route branch): a crossing on another piece is none of its business. Default 0. */
  carPiece?: number;
}

const CS = newCrossingState();

/** Metres ahead of `s` to `d` on a lap of `length`, in [0, length). */
function ahead(s: number, d: number, length: number): number {
  return (((d - s) % length) + length) % length;
}

/**
 * The speed (m/s) this bot must not exceed so it is not on a hazardous crossing while it is occupied; Infinity = no limit.
 * `reactionMs` / `mistakeRate` are the bot's skill, `botSeed` its seed (the mistake rolls are per bot, event and cycle).
 */
export function worldSpeedCap(w: WorldAwareness, speed: number, reactionMs: number, mistakeRate: number, botSeed: number): number {
  const A = TUNING.world.ai;
  let cap = Infinity;
  const v = Math.max(speed, 3);
  const margin = A.marginBaseS + (A.marginPerReactionS * Math.max(0, reactionMs - A.reactionFloorMs)) / 1000;
  for (const re of w.events) {
    for (let ci = 0; ci < re.crossings.length; ci++) {
      const c = re.crossings[ci]!;
      if (!c.hazardous) continue;
      if (c.piece !== undefined && c.piece !== (w.carPiece ?? 0)) continue; // a crane's lane on the other route
      const d = ahead(w.carS, c.distance, w.lapLength);
      const entry = d - A.zoneHalfM;
      const exit = d + A.zoneHalfM;
      if (entry > A.horizonM) continue;
      // inside the zone already (or just past): drive on, stopping on a crossing is the worst choice
      if (d > w.lapLength - A.zoneHalfM - 2) continue;
      const st = crossingState(re, ci, w.seed, w.t, w.forced(re.index), CS);
      if (st.phase === "idle" || st.phase === "clear") continue;
      // only a window the bot can see coming: the warning has begun or it is open
      if (st.toOpenS > re.warnS + A.warnLookS) continue;
      // a bascule that opens only half (the leaves' tips form a mandatory jump, enabled while they are not all the way up) is no
      // stop: the bot takes the jump at the speed floor of the speed profile (SpeedProfile jump zones) and the launch assist
      if (re.bas && basculeOpening(re.bas, w.seed, re.salt, st.window.n).half) continue;
      const roll = hash01(botSeed, re.salt, st.window.n + 3);
      if (roll < mistakeRate * A.misjudgeScale) continue; // misjudged: goes anyway
      const t1 = entry / v;
      const t2 = exit / v;
      const openIn = st.toOpenS - margin;
      const closeIn = st.toCloseS + margin;
      if (t2 < openIn || t1 > closeIn) continue; // through before it opens, or it is over by the time the bot arrives
      if (entry <= A.holdM * 0.25) {
        cap = Math.min(cap, 0); // at the line: wait
        continue;
      }
      const room = Math.max(0, entry - A.holdM);
      cap = Math.min(cap, Math.sqrt(2 * A.brakeDecel * room));
    }
  }
  return cap;
}
