// Autopilot: simple waypoint-following driver for the player (debug API / scenarios).
// A pure function of the car, the track layout and TUNING.autopilot.
import type { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { TUNING } from "../config/tuning";
import type { TrackLayout } from "../track/TrackLayout";
import { hasBranches, routeView } from "../track/routeViews";
import { NEUTRAL_INPUT } from "../types";
import type { InputState } from "../types";
import type { Car } from "../vehicle/Car";
import { wetBlend } from "../vehicle/wetGrip";
import type { WetNumbers } from "../vehicle/wetGrip";

function wrapAngle(a: number): number {
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a < -Math.PI) a += 2 * Math.PI;
  return a;
}

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

const profiles = new WeakMap<TrackLayout, Map<string, Float64Array>>();

/** The ice lane's grip and traction multipliers of a car (CarSpec.ice): the autopilot corners and brakes on the lane with them. */
interface IceFactors {
  readonly gripFactor: number;
  readonly tractionFactor: number;
}
/** True when any lap distance of the track is the ploughed ice lane (cached). */
const hasIceCache = new WeakMap<TrackLayout, boolean>();
function trackHasIce(track: TrackLayout): boolean {
  let h = hasIceCache.get(track);
  if (h === undefined) {
    h = false;
    const n = track.waypoints.length;
    for (let i = 0; i < n && !h; i++) h = track.surfaceAt((i * track.length) / n) === "ice";
    hasIceCache.set(track, h);
  }
  return h;
}

const hasPuddleCache = new WeakMap<TrackLayout, boolean>();
function trackHasPuddle(track: TrackLayout): boolean {
  let h = hasPuddleCache.get(track);
  if (h === undefined) {
    h = track.surfaces.some((s) => s.kind === "puddle");
    hasPuddleCache.set(track, h);
  }
  return h;
}

/**
 * Max safe speed (m/s) at each waypoint from the local corner radius (`lateralAccel` m/s^2, default
 * TUNING.autopilot.lateralAccel), with braking distances folded in. Cached per (track, lateralAccel).
 */
function speedProfile(
  track: TrackLayout,
  lateralAccel: number = TUNING.autopilot.lateralAccel,
  ice: IceFactors | null = null,
  wet: WetNumbers | null = null,
): Float64Array {
  let perTrack = profiles.get(track);
  if (!perTrack) {
    perTrack = new Map<string, Float64Array>();
    profiles.set(track, perTrack);
  }
  const iceOn = ice !== null && trackHasIce(track);
  const wetness = wet ? (track.rainWetness ?? 0) : 0;
  const wetOn = wet !== null && (wetness > 0 || trackHasPuddle(track));
  let key = iceOn ? `${lateralAccel}|${ice!.gripFactor}|${ice!.tractionFactor}` : String(lateralAccel);
  if (wetOn) key += `|w${wet!.gripFactor}|${wet!.tractionFactor}|${wet!.puddleGripFactor}|${wet!.aquaplaneKmh}|${wetness}`;
  let prof = perTrack.get(key);
  if (prof) return prof;
  const ap = TUNING.autopilot;
  const wps = track.waypoints;
  const n = wps.length;
  const spacing = track.length / n;
  const k = ap.curvatureSpan;
  prof = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = wps[(i - k + n) % n]!;
    const b = wps[i]!;
    const c = wps[(i + k) % n]!;
    // Menger curvature of the horizontal projection: 4 * area / (|ab| |bc| |ca|)
    const abx = b.x - a.x;
    const abz = b.z - a.z;
    const bcx = c.x - b.x;
    const bcz = c.z - b.z;
    const cross = Math.abs(abx * bcz - abz * bcx);
    const denom = Math.hypot(abx, abz) * Math.hypot(bcx, bcz) * Math.hypot(c.x - a.x, c.z - a.z);
    const curvature = denom > 1e-9 ? (2 * cross) / denom : 0;
    const kind = track.surfaceAt(i * spacing);
    const grip =
      iceOn && kind === "ice"
        ? ice!.gripFactor
        : wetOn
          ? kind === "puddle"
            ? wet!.puddleGripFactor
            : wetBlend(wet!.gripFactor, wetness)
          : 1;
    prof[i] = curvature > 1e-4 ? Math.sqrt((lateralAccel * grip) / curvature) : 1e3;
    if (wetOn && kind === "puddle") prof[i] = Math.min(prof[i]!, TUNING.autopilot.puddleKmh / 3.6);
  }
  // braking: v_i <= sqrt(v_{i+1}^2 + 2 * decel * spacing); two laps round the loop settle the wrap
  for (let pass = 0; pass < 2; pass++) {
    for (let i = n - 1; i >= 0; i--) {
      const next = prof[(i + 1) % n]!;
      const decel =
        iceOn && track.surfaceAt(i * spacing) === "ice" ? ap.brakeDecel * ice!.tractionFactor : ap.brakeDecel;
      const wd = wetOn ? decel * wetBlend(wet!.tractionFactor, wetness) : decel;
      prof[i] = Math.min(prof[i]!, Math.sqrt(next * next + 2 * wd * spacing));
    }
  }
  perTrack.set(key, prof);
  return prof;
}

/** The pose the autopilot steers from (a Car, or a predicted pose). */
export interface AutopilotPose {
  readonly position: Vector3;
  readonly heading: number;
  readonly speedKmh: number;
}

/**
 * `lateralAccel` (m/s^2): the cornering limit the speed profile uses; default TUNING.autopilot.lateralAccel. Passing it
 * makes this the "limit driver" of the class balance runs, which also looks further ahead at speed
 * (TUNING.autopilot.limitLookAheadSeconds) so it does not weave at 180+ km/h; without it nothing changes.
 */
export function autopilotInput(
  car: Car | AutopilotPose,
  track: TrackLayout,
  targetSpeedKmh: number,
  lateralAccel?: number,
  /** v31 WP4b: drive this route piece (0 = the main road, 1.. = a branch) on a map with route branches. Default: the track as is. */
  route?: number,
): InputState {
  if (route === undefined && hasBranches(track)) route = track.nearest(car.position).piece ?? 0;
  if (route !== undefined) track = routeView(track, route);
  const ap = TUNING.autopilot;
  const wps = track.waypoints;
  const n = track.nearest(car.position);
  const spacing = track.length / wps.length;
  const ahead = (m: number): Vector3 => wps[(n.index + Math.max(1, Math.round(m / spacing))) % wps.length]!;
  const lookAhead =
    lateralAccel === undefined ? ap.lookAhead : Math.max(ap.lookAhead, (car.speedKmh / 3.6) * ap.limitLookAheadSeconds);
  const target = ahead(lookAhead);
  const desired = Math.atan2(target.x - car.position.x, target.z - car.position.z);
  const err = wrapAngle(desired - car.heading);
  const steer = clamp(err * ap.steerGain, -1, 1);

  // slow down for corners: the speed profile already includes the braking distance
  const targetSpeed = Math.min(
    targetSpeedKmh,
    speedProfile(track, lateralAccel, "spec" in car ? car.spec.ice : null, "spec" in car ? car.spec.wet : null)[n.index]! * 3.6,
  );
  const speed = car.speedKmh;
  let throttle = 0;
  let brake = 0;
  if (speed < targetSpeed) throttle = clamp((targetSpeed - speed) / ap.throttleRampKmh + ap.throttleBase, 0, 1);
  else if (speed > targetSpeed + ap.brakeMarginKmh)
    brake = clamp((speed - targetSpeed - ap.brakeMarginKmh) / ap.brakeRampKmh, 0, 1);
  return { ...NEUTRAL_INPUT, throttle, brake, steer };
}
