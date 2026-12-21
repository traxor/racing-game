// hazardWarnings: which world hazard the HUD warns about (docs/PLAN-v31-maps.md sections 1 and 3). Pure: the nearest crossing
// ahead of the view car within the HUD range whose event is warning or occupying it, or a rockfall zone that is rumbling /
// dropping rocks on the road ahead. `ui/hud/HazardWarning.ts` shows the text.
import { TUNING } from "../config/tuning";
import type { RockfallSim, RockZone } from "./Rockfall";
import { zoneWarning } from "./Rockfall";
import { crossingState, newCrossingState, rolloutAt } from "./worldEventMath";
import type { ResolvedEvent, RolloutPos } from "./worldEventMath";

export type WarnKind = "train" | "aircraft" | "bascule" | "crane" | "rockfall";

export interface HazardWarning {
  kind: WarnKind;
  /** Seconds until the hazard reaches the crossing (0 = it is there now). */
  seconds: number;
  /** Metres ahead of the view car along the lap (negative: just past it). */
  distM: number;
  id: string;
}

const LABEL: Record<WarnKind, string> = {
  train: "TRAIN",
  aircraft: "AIRCRAFT",
  bascule: "BRIDGE UP",
  crane: "CRANE",
  rockfall: "ROCKFALL",
};

/** The HUD text of a warning: `TRAIN 4s` while it is coming, `TRAIN` while it is there. */
export function warningText(w: HazardWarning): string {
  return w.seconds > 0.05 ? `${LABEL[w.kind]} ${Math.ceil(w.seconds)}s` : LABEL[w.kind];
}

/**
 * The HUD's hazard plate is for a live race: not once the race is over (the results are up) and not under the pause menu.
 * A finished player who watches the others still sees it: the race phase stays "racing" until everyone is done.
 */
export function hazardPlateShown(phase: string, paused: boolean): boolean {
  return phase !== "finished" && !paused;
}

/** Metres from lap distance `s` forward to `d` on a lap of `length`, in (-length/2 .. length/2]: negative = just behind. */
export function aheadOf(s: number, d: number, length: number): number {
  let a = (((d - s) % length) + length) % length;
  if (a > length / 2) a -= length;
  return a;
}

const CS = newCrossingState();
const RP: RolloutPos = { lapS: 0, speed: 0, agl: 0, on: false, x: 0, z: 0 };

/** A rollout aircraft (AircraftEventSpec.rollout) is warned about this many seconds before it reaches the car from behind. */
const ROLLOUT_WARN_S = 6;

/**
 * The warning to show for a view car at lap distance `carS` (null: none). Events: crossings in `warn` (seconds to the window) or
 * `active`. Rockfall: a zone whose road range lies ahead and is rumbling or dropping boulders. `forced(i)` = a debug start.
 */
export function pickWarning(
  res: readonly ResolvedEvent[],
  sim: RockfallSim | null,
  zones: readonly RockZone[],
  seed: number,
  tick: number,
  forced: (i: number) => number | null,
  carS: number,
  lapLength: number,
  rangeM: number = TUNING.world.hudRangeM,
): HazardWarning | null {
  const t = tick * TUNING.sim.fixedDt;
  const pick: { best: HazardWarning | null } = { best: null };
  const consider = (w: HazardWarning): void => {
    if (w.distM < -15 || w.distM > rangeM) return;
    if (pick.best === null || Math.abs(w.distM) < Math.abs(pick.best.distM)) pick.best = w;
  };
  for (const re of res) {
    const r = re.rollout;
    if (r && re.lethal && rolloutAt(re, seed, t, forced(re.index), lapLength, RP) && RP.on) {
      // a landing rolling along the road behind (or beside) a car on the range: `AIRCRAFT 3s` until it is there
      const onRange = aheadOf(r.from, carS, lapLength);
      if (onRange >= -60 && onRange <= r.length) {
        const gap = aheadOf(RP.lapS, carS, lapLength); // > 0: the aircraft is behind the car
        const reach = re.acLen / 2 + 6;
        if (gap > -reach) {
          const seconds = gap <= reach ? 0 : (gap - reach) / Math.max(1, RP.speed);
          if (seconds <= ROLLOUT_WARN_S) consider({ kind: "aircraft", seconds, distM: 0, id: re.id });
        }
      }
    }
    for (let ci = 0; ci < re.crossings.length; ci++) {
      const c = re.crossings[ci]!;
      if (!c.hazardous) continue;
      const st = crossingState(re, ci, seed, t, forced(re.index), CS);
      if (st.phase !== "warn" && st.phase !== "active") continue;
      consider({
        kind: re.kind,
        seconds: st.phase === "warn" ? st.toOpenS : 0,
        distM: aheadOf(carS, c.distance, lapLength),
        id: re.id,
      });
    }
  }
  if (sim) {
    for (const z of zones) {
      const zw = zoneWarning(sim, z.index, tick);
      if (zw.phase === "none") continue;
      // the zone's road range: warn from its nearest end
      const a = aheadOf(carS, z.roadFrom, lapLength);
      const b = aheadOf(carS, z.roadTo, lapLength);
      const inside = a <= 0 && b >= 0;
      consider({
        kind: "rockfall",
        seconds: zw.phase === "rumble" ? zw.toFallS : 0,
        distM: inside ? 0 : Math.min(Math.abs(a), Math.abs(b)) * (a > 0 ? 1 : -1),
        id: z.id,
      });
    }
  }
  return pick.best;
}
