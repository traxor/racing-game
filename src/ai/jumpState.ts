// A conditional mandatory jump as the bots see it (Tower Bridge: the kicker and its fall zone exist only while the bascule's leaves are
// half raised, race/Jumps.ts). The speed profile has two variants per such jump, primed at load (ai/prime.ts): PINNED, the jump's floor
// speed through its zone, and FREE, no zone at all when the kicker is gone with the jump (`RampSpec.whileJump`) or no floor when it stays.
// `rampsOff` is the bitmask of the jumps taken as FREE (bit = `LineRamp.condBit`); 0 = every jump pinned, the profile of a map without
// conditional jumps. A bot switches variants per tick, never computes one in a race tick.
//
// Which variant: the jump is pinned when it is enabled now or at any moment up to the time the bot has left the landing zone (its time
// there at the speed it has, plus `slackS`), read from the bascule's pure schedule (race/worldEventMath.ts) through
// `BotRaceView.jumpOn`. A bot far from the lip follows the state now. So a bot that meets the bridge down flies it at its free speed, and a
// bot that the schedule will find half raised (or that it catches rising) never takes the zone below the floor.
// Pure and allocation-free.
import { TUNING } from "../config/tuning";
import { basculeAt } from "../race/worldEventMath";
import type { BasculeState, ResolvedEvent } from "../race/worldEventMath";
import type { RampPlan } from "./Ramps";

const BS: BasculeState = { angle: 0, state: "down", opening: "half", u: -1 };

/**
 * Is conditional jump `id` enabled at race time `t` seconds, by the pure schedule of the bascule that drives it? null = no event drives
 * it (the schedule says nothing). Mirrors `WorldHazards.basculeSyncOne`: a bridge that only half opens has its jump on while the
 * leaves are half raised, any other while they are not all the way up.
 */
export function scheduledJumpOn(
  events: readonly ResolvedEvent[],
  seed: number,
  t: number,
  forced: (i: number) => number | null,
  id: string,
): boolean | null {
  for (let e = 0; e < events.length; e++) {
    const re = events[e]!;
    if (re.kind !== "bascule" || (re.spec as { jump?: string }).jump !== id) continue;
    const st = basculeAt(re, seed, t, forced(re.index), BS).state;
    return (re.spec as { opens?: string }).opens === "half" ? st === "half" : st !== "up";
  }
  return null;
}

/**
 * The `rampsOff` mask for a bot at lap distance `s` driving at `speed` m/s. `jumpOn(jumpIndex, aheadS)`: is that jump enabled `aheadS`
 * seconds from now (0 = now)? `lap` is the layout's lap length.
 */
export function rampsOffMask(
  plan: RampPlan,
  jumpOn: (jumpIndex: number, aheadS: number) => boolean,
  s: number,
  speed: number,
  lap: number,
): number {
  const J = TUNING.ai.jump;
  let off = 0;
  for (let k = 0; k < plan.ramps.length; k++) {
    const r = plan.ramps[k]!;
    if (r.condBit < 0) continue;
    if (jumpOn(r.jump, 0)) continue; // on now: pinned
    // metres to the lip (negative: past it), and from the lip to the end of the landing zone
    let ahead = r.lip - s;
    ahead -= lap * Math.round(ahead / lap);
    const zoneM = r.landTo - r.lip;
    let on = false;
    if (ahead <= J.horizonM && ahead >= -zoneM) {
      const t1 = (Math.max(ahead, 0) + zoneM) / Math.max(speed, J.minSpeedMs) + J.slackS;
      for (let t = J.sampleS; t <= t1 + J.sampleS && !on; t += J.sampleS) on = jumpOn(r.jump, t);
    }
    if (!on) off |= 1 << r.condBit;
  }
  return off;
}
