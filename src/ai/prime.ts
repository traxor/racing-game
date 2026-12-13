// Load-time priming of everything the bots would otherwise compute lazily on their first ticks (a 150 ms hitch on the
// first race frames): the racing line, hazard grid, ramp plan, corner list and wall limits of the track, the speed
// profiles of every class in the race for the grip bands a bot can reach (its table grip, down to the adaptive grip
// floor), and each bot's own per-track maps (item spots, boost-clear map, pad worth, ramp lip speeds). Pure cache
// filling: every value is what the first tick would have computed, so a primed run is bit-identical to an unprimed one.
import { TUNING } from "../config/tuning";
import type { TrackLayout } from "../track/TrackLayout";
import { resolveCarSpec } from "../vehicle/CarClass";
import type { BotDriver } from "./BotDriver";
import { wallLimits, cornersOf } from "./HumanModel";
import { hazardGrid } from "./Hazards";
import { grappleCorners } from "./GrappleCorners";
import { rampPlan } from "./Ramps";
import { racingLine } from "./RacingLine";
import { primeProfileGrid, driftLevel } from "./SpeedProfile";
import { driftPlan, maskLevel } from "./DriftPlan";
import type { Sliced } from "../core/slicing";

/** Primes the bot caches for `bots` on `track`; a generator that yields after each unit of work (core/slicing.ts). */
export function* primeBotCaches(track: TrackLayout, bots: readonly BotDriver[]): Sliced<void> {
  const line = racingLine(track);
  yield 0;
  hazardGrid(track);
  rampPlan(track);
  cornersOf(track);
  wallLimits(track);
  const plan = driftPlan(track);
  grappleCorners(track); // the listed anchor corners (Grapple bots)
  yield 0.1;
  let done = 0;
  for (const bot of bots) {
    const aLatBase = TUNING.ai.classGrip[bot.carClass] * bot.skill.gripUsage;
    const spec = resolveCarSpec(bot.carClass);
    // the grid points under every budget the bot reaches while undamaged: its table grip down to the adaptive grip floor
    const sk = bot.skill;
    const level = bot.driftUsable ? driftLevel(sk.driftGain, maskLevel(sk.driftMinTurnDeg)) : 0;
    yield* primeProfileGrid(
      line,
      spec,
      aLatBase * TUNING.ai.control.gripMin,
      aLatBase * TUNING.ai.control.gripMax,
      sk.highSpeedFear,
      level > 0 && plan.zones.length > 0 ? { gains: plan.gainsFor(sk.driftGain, sk.driftMinTurnDeg, sk.driftMaxKmh), level } : undefined,
    );
    bot.combat.prime(track, aLatBase);
    done++;
    yield 0.1 + (0.9 * done) / bots.length;
  }
}
