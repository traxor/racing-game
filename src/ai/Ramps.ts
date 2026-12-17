// Jump ramps as the AI sees them (docs/AI.md "Ramps"): per track, which side of each ramp the racing line passes on (or
// that it goes over it), the lateral band the traffic lanes must stay in beside a ramp, and the air box of each ramp.
// Pure and deterministic, computed once per TrackLayout and cached; nothing allocated per query.
import { TUNING } from "../config/tuning";
import { RAMP_FAST_FACTOR, landingZone, rampExtent, rampGap } from "../track/rampFlight";
import type { RampSpec } from "../maps/types";
import type { SolidObstacle, TrackLayout } from "../track/TrackLayout";

/** One ramp in lap terms. Distances are along the centreline from the start line; `from`/`to`/`landTo` are unwrapped
 *  (`lip + offset`, so they may lie below 0 or beyond the lap length). */
export interface LineRamp {
  /** Index into track.ramps. */
  index: number;
  spec: RampSpec;
  /** Lap distance of the lip, in [0, length). */
  lip: number;
  /** Start of the run-up and end of the solid (lip + rampExtent; a drawbridge leaf's solid runs on to the far end of its
   *  deck gap, lip + gap: the line never swings back into the gap). */
  from: number;
  to: number;
  /** End of the landing zone at RAMP_FAST_FACTOR x design speed (lip + ...). */
  landTo: number;
  /** Lateral of the footprint's left and right side edges (m from the centreline, + = right; a drawbridge leaf's reaches
   *  out to the road edge on the gap's side). */
  left: number;
  right: number;
  /** The side the racing line passes the ramp on (+1 = right of it, -1 = left), 0 = the line goes over it (no room). */
  side: -1 | 0 | 1;
  /** Index into track.pickupSpots of the ramp's air box, -1 = none. */
  airBox: number;
  /** A drawbridge leaf (RampSpec.gap): a take needs at least GAP_MIN_LIP x design speed at the lip (Combat). */
  gap: boolean;
  /** Waypoints from approachM before the run-up to the end of the landing zone (the speed profile's ramp zone). */
  zoneFrom: number;
  zoneTo: number;
  /** A mandatory jump's kicker (track.jumps): the speed (m/s) the lip must be taken at least (vDesign x aiFloorFactor), else 0. */
  jumpFloor: number;
  /** Index into track.jumps of the jump this kicker belongs to, -1 = none. */
  jump: number;
  /** Bit of this ramp in a `rampsOff` mask when its jump is `conditional` (it exists only while enabled: Tower Bridge), else -1. */
  condBit: number;
  /** The kicker itself is gone while its jump is off (`RampSpec.whileJump`): no zone, no band, no obstacle then. Only with `condBit` >= 0. */
  absent: boolean;
}

export interface RampPlan {
  ramps: LineRamp[];
  /** Per waypoint: the lateral band (absolute, m from the centreline) a car centre must stay in to keep clear of the
   *  ramps the line passes (beside the ramp plus alongMarginM before and after); +-Infinity where no ramp is. */
  lo: Float64Array;
  hi: Float64Array;
  /** Per waypoint: the ramp (LineRamp index) the band belongs to, -1 none. */
  owner: Int16Array;
  /** Per waypoint: 1 when some band lies within `lookM` metres ahead (the Tactics skip the scan elsewhere). */
  soon: Uint8Array;
  /** How many ramps belong to a conditional jump (`LineRamp.condBit` 0..condCount-1): the plan has 2^condCount `rampsOff` variants. */
  condCount: number;
}

/** A drawbridge take (a ramp with a deck gap) is given up when the bot cannot reach this x TUNING.ramps.designSpeed at
 *  the lip (below it the car drops into the canal). */
export const GAP_MIN_LIP = 0.85;
/** ... checked until this far before the run-up start (later there is no room left to move off the leaf's line). */
export const GAP_ABORT_M = 30;

/** How far ahead `soon` looks, metres. */
export const RAMP_SOON_M = 300;

const plans = new WeakMap<TrackLayout, RampPlan>();

/** The ramp plan of `track`, cached per layout. A layout without ramps gets an empty plan. */
export function rampPlan(track: TrackLayout): RampPlan {
  let p = plans.get(track);
  if (!p) {
    p = computeRampPlan(track);
    plans.set(track, p);
  }
  return p;
}

/** Waypoint index of a (possibly unwrapped) lap distance. */
export function wpIndex(track: TrackLayout, d: number): number {
  const n = track.waypoints.length;
  const h = track.length / n;
  return ((Math.round(d / h) % n) + n) % n;
}

function computeRampPlan(track: TrackLayout): RampPlan {
  const R = TUNING.ai.ramps;
  const n = track.waypoints.length;
  const L = track.length;
  const h = L / n;
  const lo = new Float64Array(n).fill(-Infinity);
  const hi = new Float64Array(n).fill(Infinity);
  const owner = new Int16Array(n).fill(-1);
  const soon = new Uint8Array(n);
  const specs = track.ramps ?? [];
  const airCount = specs.filter((r) => r.spec.airBox).length;
  let airK = 0;
  const ramps: LineRamp[] = [];
  let condK = 0;
  specs.forEach((pose, index) => {
    const spec = pose.spec;
    const lip = ((spec.distance % L) + L) % L;
    const gap = rampGap(spec);
    const [a0, solidEnd] = rampExtent(spec);
    // a drawbridge leaf: the solid the line passes beside runs on over the deck gap to its far end
    const a1 = gap ? Math.max(solidEnd, gap.to - gap.from) : solidEnd;
    const [, land] = landingZone(spec, TUNING.ramps.designSpeed * RAMP_FAST_FACTOR);
    let left = spec.lateral - spec.width / 2;
    let right = spec.lateral + spec.width / 2;
    // the room the line has on either side of the ramp (the line keeps `TUNING.ai.line.margin` from the road edge)
    let lim = Infinity;
    let hwMax = 0;
    for (let d = lip + a0 - R.alongMarginM; d <= lip + a1 + R.alongMarginM; d += h) {
      const hw = track.halfWidthAt(wpIndex(track, d));
      lim = Math.min(lim, hw - TUNING.ai.line.margin);
      hwMax = Math.max(hwMax, hw);
    }
    if (gap && gap.side < 0) left = -hwMax;
    else if (gap) right = hwMax;
    // no room on the gap's side (the footprint reaches the road edge there)
    const roomL = gap?.side === -1 ? -Infinity : left - R.clearanceM + lim;
    const roomR = gap?.side === 1 ? -Infinity : lim - (right + R.clearanceM);
    const side: -1 | 0 | 1 = Math.max(roomL, roomR) < 0 ? 0 : roomR >= roomL ? 1 : -1;
    const airBox = spec.airBox ? track.pickupSpots.length - airCount + airK++ : -1;
    const jumpIdx = track.jumps?.findIndex((j) => j.rampIndex === index) ?? -1;
    const jp = jumpIdx >= 0 ? track.jumps![jumpIdx] : undefined;
    // a mandatory jump: the landing zone is the jump's (it covers the flight of landingMaxFactor x vDesign)
    const landTo = Math.max(lip + (land - spec.distance), jp ? lip + (jp.landingTo - jp.lip) : -Infinity);
    const zoneFrom = wpIndex(track, lip + a0 - R.approachM);
    const zoneTo = wpIndex(track, Math.max(lip + a1, landTo));
    const r: LineRamp = {
      index,
      spec,
      lip,
      from: lip + a0,
      to: lip + a1,
      landTo,
      left,
      right,
      side,
      airBox,
      gap: gap !== null,
      zoneFrom,
      zoneTo,
      jumpFloor: jp ? jp.vDesign * TUNING.world.jump.aiFloorFactor : 0,
      jump: jumpIdx,
      condBit: jp?.conditional ? condK++ : -1,
      absent: jp?.conditional === true && spec.whileJump === true,
    };
    ramps.push(r);
    if (side === 0) return;
    for (let d = r.from - R.alongMarginM; d <= r.to + R.alongMarginM + 1e-9; d += h) {
      const i = wpIndex(track, d);
      if (side > 0) lo[i] = Math.max(lo[i]!, right + R.clearanceM);
      else hi[i] = Math.min(hi[i]!, left - R.clearanceM);
      owner[i] = ramps.length - 1;
    }
    for (let d = r.from - R.alongMarginM - RAMP_SOON_M; d <= r.to + R.alongMarginM; d += h) soon[wpIndex(track, d)] = 1;
  });
  return { ramps, lo, hi, owner, soon, condCount: condK };
}

/** Is ramp `r` gone now: its kicker exists only while its conditional jump is enabled, and the `rampsOff` mask says that jump is off? */
export function rampGone(r: LineRamp, rampsOff: number): boolean {
  return r.absent && ((rampsOff >> r.condBit) & 1) === 1;
}

/** Per `rampObstacles` entry: the `rampsOff` bit of a kicker that is gone while its jump is off, else -1 (`HazardGrid` skips it then). */
export function rampObstacleBits(track: TrackLayout): number[] {
  const out: number[] = [];
  for (const r of rampPlan(track).ramps) if (r.side !== 0) out.push(r.absent ? r.condBit : -1);
  return out;
}

/** The ramps the line passes beside, as solid boxes for the recovery's hazard grid (a ramp the line goes over is road). */
export function rampObstacles(track: TrackLayout): SolidObstacle[] {
  const out: SolidObstacle[] = [];
  for (const r of rampPlan(track).ramps) {
    if (r.side === 0) continue;
    // the footprint (a drawbridge leaf's runs over its deck gap out to the road edge)
    const mid = (r.from + r.to) / 2;
    const spot = track.spotAt(mid, (r.left + r.right) / 2);
    out.push({
      kind: "building",
      x: spot.position.x,
      y: spot.position.y,
      z: spot.position.z,
      radius: (r.right - r.left) / 2,
      halfAlong: (r.to - r.from) / 2,
      heading: spot.heading,
      height: r.spec.height,
    });
  }
  return out;
}
