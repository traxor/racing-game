// Load-time priming of everything the bots would otherwise compute lazily on their first ticks (a 150 ms hitch on the
// first race frames): the racing line, hazard grid, ramp plan, corner list and wall limits of the track, the speed
// profiles of every class in the race for the grip bands a bot can reach (its table grip, down to the adaptive grip
// floor), and each bot's own per-track maps (item spots, boost-clear map, pad worth, ramp lip speeds). Pure cache
// filling: every value is what the first tick would have computed, so a primed run is bit-identical to an unprimed one.
import { TUNING } from "../config/tuning";
import type { TrackLayout } from "../track/TrackLayout";
import type { BotDriver } from "./BotDriver";
import { wallLimits, cornersOf } from "./HumanModel";
import { hazardGrid } from "./Hazards";
import { grappleCorners } from "./GrappleCorners";
import { rampPlan } from "./Ramps";
import { racingLineGen } from "./RacingLine";
import { primeProfileGrid } from "./SpeedProfile";
import { driftPlan } from "./DriftPlan";
import { coverMap } from "./coverMap";
import type { Sliced } from "../core/slicing";

/** Primes the bot caches for `bots` on `track`; a generator that yields after each unit of work (core/slicing.ts). */
export function* primeBotCaches(track: TrackLayout, bots: readonly BotDriver[], shared?: Map<string, unknown>): Sliced<void> {
  const line = yield* racingLineGen(track, shared);
  yield 0;
  hazardGrid(track);
  rampPlan(track);
  cornersOf(track);
  wallLimits(track);
  const plan = driftPlan(track);
  grappleCorners(track); // the listed anchor corners (Grapple bots)
  coverMap(track); // the arc ranges under a roof (Skyhammer bots; from the track data, no physics needed)
  yield 0.1;
  let done = 0;
  for (const bot of bots) {
    const aLatBase = bot.aLatBase;
    const spec = bot.spec;
    // the grid points under every budget the bot reaches while undamaged: its table grip down to the adaptive grip floor
    const sk = bot.skill;
    const budget = bot.driftUsable ? plan.zoneSetFor(bot.carClass, sk.driftUse).budget : undefined;
    yield* primeProfileGrid(
      line,
      spec,
      aLatBase * TUNING.ai.control.gripMin,
      aLatBase * TUNING.ai.control.gripMax,
      sk.highSpeedFear,
      budget,
    );
    bot.combat.prime(track, aLatBase);
    done++;
    yield 0.1 + (0.9 * done) / bots.length;
  }
}
