// The world a predicted own car runs in (v20 WP2): what the other cars, the clock and the road hazards were at a given tick,
// worked out from the snapshots the client holds. Pure and DOM-free (no Babylon). The own car's prediction runs ahead of the
// newest snapshot by about lead + half the RTT, so for the ticks past it the other cars are dead-reckoned (position +
// velocity, rotation + angular velocity, the same maths as net/testing/BotAutopilot) over a capped horizon; for ticks inside
// the snapshots they are interpolated between the two around the tick (a replay).
import type { RacePhase } from "../types";
import type { NetCar, NetHazard, NetSnapshot } from "./protocol";
import { TICK_RATE } from "./protocol";
import { TELEPORT_DISTANCE } from "./Interpolator";

type V3 = [number, number, number];
type Q4 = [number, number, number, number];

export interface ProxyPose {
  p: V3;
  q: Q4;
  v: V3;
  w: V3;
}

export function newProxyPose(): ProxyPose {
  return { p: [0, 0, 0], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0] };
}

/**
 * A car `ageS` seconds (may be negative) from its snapshot state moved on at constant velocity and angular velocity:
 * `out.p = p + v * age`, `out.q` = q turned by `w * age` (world frame, small-angle quaternion update, normalised).
 */
export function deadReckon(car: Pick<NetCar, "p" | "q" | "v" | "w">, ageS: number, out: ProxyPose): ProxyPose {
  out.p[0] = car.p[0] + car.v[0] * ageS;
  out.p[1] = car.p[1] + car.v[1] * ageS;
  out.p[2] = car.p[2] + car.v[2] * ageS;
  const h = 0.5 * ageS;
  const dx = car.w[0] * h;
  const dy = car.w[1] * h;
  const dz = car.w[2] * h;
  const [x, y, z, w] = car.q;
  const qx = w * dx + dy * z - dz * y + x;
  const qy = w * dy + dz * x - dx * z + y;
  const qz = w * dz + dx * y - dy * x + z;
  const qw = w - dx * x - dy * y - dz * z;
  const n = Math.hypot(qx, qy, qz, qw) || 1;
  out.q[0] = qx / n;
  out.q[1] = qy / n;
  out.q[2] = qz / n;
  out.q[3] = qw / n;
  out.v[0] = car.v[0];
  out.v[1] = car.v[1];
  out.v[2] = car.v[2];
  out.w[0] = car.w[0];
  out.w[1] = car.w[1];
  out.w[2] = car.w[2];
  return out;
}

/** Index of the newest snapshot with tick <= `tick` in an ascending list (-1: none). */
export function snapshotAtOrBefore(snaps: readonly NetSnapshot[], tick: number): number {
  for (let k = snaps.length - 1; k >= 0; k--) if (snaps[k]!.tick <= tick) return k;
  return -1;
}

function lerpV(a: V3, b: V3, t: number, out: V3): void {
  out[0] = a[0] + (b[0] - a[0]) * t;
  out[1] = a[1] + (b[1] - a[1]) * t;
  out[2] = a[2] + (b[2] - a[2]) * t;
}

/**
 * Where racer `index` is at tick `tick` (an integer or fractional state tick) for the predicted car's collisions:
 * between the two snapshots around the tick when they exist (positions and velocities lerped, the rotation nlerped, a
 * jump over TELEPORT_DISTANCE not blended), else dead-reckoned from the nearest snapshot by at most `horizonTicks`
 * (either way). Returns false when no snapshot holds the car.
 */
export function remotePoseAt(
  snaps: readonly NetSnapshot[],
  index: number,
  tick: number,
  horizonTicks: number,
  out: ProxyPose,
): boolean {
  if (snaps.length === 0) return false;
  const i = snapshotAtOrBefore(snaps, tick);
  const a = snaps[Math.max(0, i)]!;
  const ca = a.cars[index];
  if (!ca) return false;
  const b = i >= 0 ? snaps[i + 1] : undefined;
  const cb = b?.cars[index];
  if (b && cb && i >= 0) {
    const span = b.tick - a.tick;
    const t = span > 0 ? Math.min(1, Math.max(0, (tick - a.tick) / span)) : 0;
    const jump = Math.hypot(cb.p[0] - ca.p[0], cb.p[1] - ca.p[1], cb.p[2] - ca.p[2]) > TELEPORT_DISTANCE;
    if (!jump) {
      lerpV(ca.p, cb.p, t, out.p);
      lerpV(ca.v, cb.v, t, out.v);
      lerpV(ca.w, cb.w, t, out.w);
      // nlerp (short way round): the two samples are 2 ticks apart
      const dot = ca.q[0] * cb.q[0] + ca.q[1] * cb.q[1] + ca.q[2] * cb.q[2] + ca.q[3] * cb.q[3];
      const s = dot < 0 ? -1 : 1;
      const qx = ca.q[0] + (s * cb.q[0] - ca.q[0]) * t;
      const qy = ca.q[1] + (s * cb.q[1] - ca.q[1]) * t;
      const qz = ca.q[2] + (s * cb.q[2] - ca.q[2]) * t;
      const qw = ca.q[3] + (s * cb.q[3] - ca.q[3]) * t;
      const n = Math.hypot(qx, qy, qz, qw) || 1;
      out.q[0] = qx / n;
      out.q[1] = qy / n;
      out.q[2] = qz / n;
      out.q[3] = qw / n;
      return true;
    }
  }
  const age = Math.max(-horizonTicks, Math.min(horizonTicks, tick - a.tick));
  deadReckon(ca, age / TICK_RATE, out);
  return true;
}

/**
 * The race phase the step of tick `tick` runs in, from the clock of the newest snapshot at or before it: a countdown that
 * has `countdown` seconds left at the snapshot has ended `ceil(countdown * 60)` ticks later (the clock rounds the
 * countdown to 1 ms on the wire, so the end is taken at half a tick). "finished" stays. Without a snapshot: racing.
 */
export function phaseAtTick(snaps: readonly NetSnapshot[], tick: number): RacePhase {
  const i = snapshotAtOrBefore(snaps, tick);
  const s = snaps[Math.max(0, i)];
  if (!s) return "racing";
  const c = s.clock;
  if (c.phase !== "countdown") return c.phase;
  const left = c.countdown - (tick - s.tick) / TICK_RATE;
  return left > 0.5 / TICK_RATE ? "countdown" : "racing";
}

/** The displayed race clock of an own racer runs at most this far past the snapshot it is taken from (a stalled link holds it). */
export const CLOCK_AHEAD_MAX_TICKS = 60;

/**
 * The race clock at input position `tick` (fractional): the clock of the newest snapshot at or before it, run forward by
 * the ticks between (at most `maxAhead`). This is what a racing client shows (countdown numbers, GO, race time): an input
 * pressed while it shows GO carries the first key the server runs in the racing phase, whatever the client's latency
 * (the input lead is that latency), so every player's GO is the same server tick. A countdown that runs out goes on as
 * race time from 0, as the server's clock does; "finished" stays.
 */
export function clockAtTick(
  snaps: readonly NetSnapshot[],
  tick: number,
  maxAhead = CLOCK_AHEAD_MAX_TICKS,
): { phase: RacePhase; countdown: number; raceTime: number } | null {
  const s = snaps[Math.max(0, snapshotAtOrBefore(snaps, tick))];
  if (!s) return null;
  const c = s.clock;
  const dt = Math.max(0, Math.min(maxAhead, tick - s.tick)) / TICK_RATE;
  if (c.phase === "countdown") {
    const left = c.countdown - dt;
    if (left > 0) return { phase: "countdown", countdown: left, raceTime: c.raceTime };
    return { phase: "racing", countdown: 0, raceTime: c.raceTime - left };
  }
  if (c.phase === "racing") return { phase: "racing", countdown: 0, raceTime: c.raceTime + dt };
  return { phase: c.phase, countdown: c.countdown, raceTime: c.raceTime };
}

/** The oil slicks of the snapshot at or before `tick` with their age advanced to `tick` (the car's grip pass reads them). */
export function hazardsAtTick(snaps: readonly NetSnapshot[], tick: number): { list: readonly NetHazard[]; dtS: number } {
  const i = snapshotAtOrBefore(snaps, tick);
  const s = snaps[Math.max(0, i)];
  if (!s) return { list: [], dtS: 0 };
  return { list: s.hazards, dtS: (tick - s.tick) / TICK_RATE };
}

/**
 * A missile locked on the own car, drawn on the own car's timeline (v20 WP3): the displayed missile (position `p`, velocity
 * `v` from its last two snapshot states) moved on by `leadS` seconds along its path, but never past `target` (the own car's
 * drawn position, minus half a car): the hit is the server's, and it lands when the explosion event arrives. A missile that
 * is not heading for the target stays where it is. Writes into `out` (may be `p`).
 */
export function incomingMissileAdvance(
  p: Readonly<V3>,
  v: Readonly<V3>,
  target: Readonly<V3>,
  leadS: number,
  out: V3,
  carHalfLengthM = 1.5,
): void {
  const tx = target[0] - p[0];
  const ty = target[1] - p[1];
  const tz = target[2] - p[2];
  const dist = Math.hypot(tx, ty, tz);
  const speed = Math.hypot(v[0], v[1], v[2]);
  const closing = dist > 1e-6 && speed > 1e-6 ? (tx * v[0] + ty * v[1] + tz * v[2]) / (dist * speed) : 0;
  if (closing < 0.5 || leadS <= 0) {
    out[0] = p[0];
    out[1] = p[1];
    out[2] = p[2];
    return;
  }
  const adv = Math.min(speed * leadS, Math.max(0, dist - carHalfLengthM));
  const k = adv / speed;
  out[0] = p[0] + v[0] * k;
  out[1] = p[1] + v[1] * k;
  out[2] = p[2] + v[2] * k;
}
