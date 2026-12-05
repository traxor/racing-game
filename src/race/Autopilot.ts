// Autopilot: simple waypoint-following driver for the player (debug API / scenarios).
// A pure function of the car, the track layout and TUNING.autopilot.
import type { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { TUNING } from "../config/tuning";
import type { TrackLayout } from "../track/TrackLayout";
import { NEUTRAL_INPUT } from "../types";
import type { InputState } from "../types";
import type { Car } from "../vehicle/Car";

function wrapAngle(a: number): number {
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a < -Math.PI) a += 2 * Math.PI;
  return a;
}

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

const profiles = new WeakMap<TrackLayout, Float64Array>();

/** Max safe speed (m/s) at each waypoint from the local corner radius, with braking distances folded in. */
function speedProfile(track: TrackLayout): Float64Array {
  let prof = profiles.get(track);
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
    prof[i] = curvature > 1e-4 ? Math.sqrt(ap.lateralAccel / curvature) : 1e3;
  }
  // braking: v_i <= sqrt(v_{i+1}^2 + 2 * decel * spacing); two laps round the loop settle the wrap
  for (let pass = 0; pass < 2; pass++) {
    for (let i = n - 1; i >= 0; i--) {
      const next = prof[(i + 1) % n]!;
      prof[i] = Math.min(prof[i]!, Math.sqrt(next * next + 2 * ap.brakeDecel * spacing));
    }
  }
  profiles.set(track, prof);
  return prof;
}

/** The pose the autopilot steers from (a Car, or a predicted pose). */
export interface AutopilotPose {
  readonly position: Vector3;
  readonly heading: number;
  readonly speedKmh: number;
}

export function autopilotInput(car: Car | AutopilotPose, track: TrackLayout, targetSpeedKmh: number): InputState {
  const ap = TUNING.autopilot;
  const wps = track.waypoints;
  const n = track.nearest(car.position);
  const spacing = track.length / wps.length;
  const ahead = (m: number): Vector3 => wps[(n.index + Math.max(1, Math.round(m / spacing))) % wps.length]!;
  const target = ahead(ap.lookAhead);
  const desired = Math.atan2(target.x - car.position.x, target.z - car.position.z);
  const err = wrapAngle(desired - car.heading);
  const steer = clamp(err * ap.steerGain, -1, 1);

  // slow down for corners: the speed profile already includes the braking distance
  const targetSpeed = Math.min(targetSpeedKmh, speedProfile(track)[n.index]! * 3.6);
  const speed = car.speedKmh;
  let throttle = 0;
  let brake = 0;
  if (speed < targetSpeed) throttle = clamp((targetSpeed - speed) / ap.throttleRampKmh + ap.throttleBase, 0, 1);
  else if (speed > targetSpeed + ap.brakeMarginKmh)
    brake = clamp((speed - targetSpeed - ap.brakeMarginKmh) / ap.brakeRampKmh, 0, 1);
  return { ...NEUTRAL_INPUT, throttle, brake, steer };
}
