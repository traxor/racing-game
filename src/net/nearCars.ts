// Near cars (v20 WP3, docs/PLAN-v20-netcode-prediction.md part C): the nearest remote cars are simulated forward on the own
// car's timeline, with the real car physics and their last applied input repeated. Pure and DOM-free (no Babylon, no
// physics): which cars are near, the input they run with, and the CarState built from what a snapshot says about a car.
//
// A snapshot's NetCar holds the pose, the velocities, the smoothed steering angle, a few flags, the hit points, the part
// damage and the loadout. A CarState holds more (drift timers, suspension lengths, boost time left, hazard memory ...).
// `carStateFromNet` fills the rest from a TEMPLATE (the car's own last state: the gearbox, hazard memory, pad membership,
// timers that keep counting) and from the flags (a drifting car is in a held powerslide on the side it slides to, a
// boosting car has boost left). The session then probes the wheels at the new pose for the suspension lengths
// (`Car.settleSuspension`). The few fields that stay guessed are timers whose error fades within a fraction of a second.
import { TUNING } from "../config/tuning";
import type { InputState } from "../types";
import { cloneLoadout } from "../weapons/loadout";
import { BODY_LEVEL_STEP, BODY_ZONE_COUNT, unpackLevels, validBodyBits } from "../vehicle/bodyDamage";
import type { CarState, VehicleState } from "../vehicle/CarState";
import { DRIFT_ENTERING, DRIFT_EXITING, DRIFT_HOLDING, DRIFT_IDLE, isDriftActive } from "../vehicle/driftModel";
import {
  CAR_FLAG_BOOSTING,
  CAR_FLAG_DRIFTING,
  CAR_FLAG_WRECKED,
  decodeApplied,
  decodeLoadout,
  type NetApplied,
  type NetCar,
} from "./protocol";

export interface NearConfig {
  count: number;
  enterM: number;
  leaveM: number;
  /** A newcomer takes the place of the farthest car in a full tier when it is this much nearer (m). */
  swapM: number;
  /** A newcomer whose `threat` is within this of the own car (m) may take the place of a member that is `contactSwapM` less threatening, however full the tier is. */
  contactReachM: number;
  contactSwapM: number;
  /** A contact swap never takes a place that changed hands (or a newcomer that left) less than this many ticks ago: two cars whose threat alternates must not trade the slot every tick. */
  contactDwellTicks: number;
  boostAssumedS: number;
}

export function defaultNearConfig(): NearConfig {
  const N = TUNING.net.prediction.near;
  return {
    count: N.count,
    enterM: N.enterM,
    leaveM: N.leaveM,
    swapM: N.swapM,
    contactReachM: N.contactReachM,
    contactSwapM: N.contactSwapM,
    contactDwellTicks: N.contactDwellTicks,
    boostAssumedS: N.boostAssumedS,
  };
}

/** One remote car as the tier selection sees it. */
export interface NearCandidate {
  index: number;
  /** Distance to the own car (m). */
  dist: number;
  /** Not wrecked, respawning, finished or retired, and no teleport between its last snapshots. */
  eligible: boolean;
  /** How soon it can touch the own car, as a distance (m): `dist` less the way it closes in over the contact horizon. Absent: `dist`. */
  threat?: number;
  /** Ticks since it last entered or left the tier (absent: long ago). */
  since?: number;
}

/** When each car last entered or left the tier: the `since` of its candidate. */
export class NearTierClock {
  private readonly at: number[] = [];
  change(index: number, tick: number): void {
    this.at[index] = tick;
  }
  since(index: number, tick: number): number {
    const a = this.at[index];
    return a === undefined ? Infinity : tick - a;
  }
}

const threatOf = (c: NearCandidate): number => c.threat ?? c.dist;

/**
 * The cars of the near tier: the `count` nearest eligible candidates, where a car already in it stays while it is within
 * `leaveM` (and is eligible) and a car outside enters only within `enterM`. Cars in the tier keep their place over a
 * slightly nearer newcomer (no swapping at the edge): newcomers fill free slots, nearest first, and in a full tier a newcomer
 * takes the place of the farthest car only when it is `swapM` nearer (a car about to touch the own car must never wait outside
 * because three farther ones hold the slots). `current` is the
 * indices in the tier now; the result is in ascending index order.
 */
export function selectNear(
  candidates: readonly NearCandidate[],
  current: readonly number[],
  cfg: NearConfig = defaultNearConfig(),
): number[] {
  const keep: NearCandidate[] = [];
  const fresh: NearCandidate[] = [];
  for (const c of candidates) {
    if (!c.eligible) continue;
    if (current.includes(c.index)) {
      if (c.dist <= cfg.leaveM) keep.push(c);
    } else if (c.dist <= cfg.enterM) fresh.push(c);
  }
  keep.sort((a, b) => a.dist - b.dist);
  fresh.sort((a, b) => a.dist - b.dist);
  const out = keep.slice(0, cfg.count);
  for (const c of fresh) {
    if (out.length < cfg.count) {
      out.push(c);
      continue;
    }
    if (cfg.count === 0) break;
    let worst = 0;
    for (let i = 1; i < out.length; i++) if (out[i]!.dist > out[worst]!.dist) worst = i;
    if (c.dist + cfg.swapM < out[worst]!.dist) {
      out[worst] = c;
      continue;
    }
    // A car about to touch the own car must not stay outside because members that are no threat hold the slots: on a two-wide
    // start grid the neighbours beside and behind are all within `swapM` of the car ahead, which the own car rear-ends a second
    // after GO. Outside the tier it is a kinematic proxy that cannot be pushed, the contact comes out differently from the
    // server's (a dynamic car), and the own car takes a correction of up to 2 m.
    // The swap needs a dwell on both sides (`contactDwellTicks`): threats of two cars racing nose to tail change by metres from
    // tick to tick, and every enter / leave costs a joint replay.
    if (c.dist <= cfg.contactReachM && (c.since ?? Infinity) >= cfg.contactDwellTicks) {
      let weakest = -1;
      for (let i = 0; i < out.length; i++) {
        if ((out[i]!.since ?? Infinity) < cfg.contactDwellTicks) continue;
        if (weakest < 0 || threatOf(out[i]!) > threatOf(out[weakest]!)) weakest = i;
      }
      if (weakest >= 0 && threatOf(c) + cfg.contactSwapM < threatOf(out[weakest]!)) out[weakest] = c;
    }
  }
  return out.map((c) => c.index).sort((a, b) => a - b);
}

const NEUTRAL: Readonly<InputState> = Object.freeze({
  throttle: 0,
  brake: 0,
  steer: 0,
  drift: false,
  useItem: false,
  useSecondary: false,
  useFront: false,
  lookBack: false,
  reset: false,
});

/**
 * The input a near car repeats: what the server applied to it at the snapshot (`NetCar.in`). The reset press is dropped (a
 * repeated reset would fire again and again; resets and respawns are the server's), the item buttons stay (a held Secondary
 * keeps a Boost burning). Missing (an old server, a bot without one): neutral.
 */
export function nearInput(applied: Readonly<NetApplied> | undefined, out: InputState): InputState {
  const i = applied ? decodeApplied(applied) : NEUTRAL;
  out.throttle = i.throttle;
  out.brake = i.brake;
  out.steer = i.steer;
  out.drift = i.drift;
  out.useItem = i.useItem;
  out.useSecondary = i.useSecondary;
  out.useFront = i.useFront;
  out.lookBack = i.lookBack;
  out.reset = false;
  return out;
}

/** Whether the latest two states of a car say it respawned / was teleported (a jump no car drives). */
export function jumped(a: Pick<NetCar, "p">, b: Pick<NetCar, "p">, maxM: number): boolean {
  return Math.hypot(b.p[0] - a.p[0], b.p[1] - a.p[1], b.p[2] - a.p[2]) > maxM;
}

const bodyScratch: number[] = new Array<number>(BODY_ZONE_COUNT).fill(0);

/**
 * The CarState of a remote car at a snapshot (see the file header). `template` is the car's own last state (its gearbox,
 * hazard memory, pad membership, health timers and other timers carry over); the result never aliases it. The suspension
 * lengths (`vehicle.prevLen`) are the template's: probe the wheels after placing the car (`Car.settleSuspension`). `prev` = the
 * car's state in the snapshot before (its drift flag tells a slide that just began or ended from one that has been going on).
 */
export function carStateFromNet(
  c: Readonly<NetCar>,
  template: Readonly<CarState>,
  boostAssumedS: number,
  prev?: Readonly<Pick<NetCar, "f">> | null,
): CarState {
  const [qx, qy, qz, qw0] = c.q;
  const n = Math.hypot(qx, qy, qz, qw0) || 1;
  const q: [number, number, number, number] = [qx / n, qy / n, qz / n, qw0 / n];
  const [x, y, z, w] = q;
  // the right direction and the car's up (rotated unit vectors)
  const rx = 1 - 2 * (y * y + z * z);
  const rz = 2 * (x * z - w * y);
  const upY = 1 - 2 * (x * x + z * z);
  const lateral = c.v[0] * rx + c.v[2] * rz; // + = moving to the right of the nose

  const tv = template.vehicle;
  const drifting = (c.f & CAR_FLAG_DRIFTING) !== 0;
  const vehicle: VehicleState = {
    ...tv,
    prevLen: [tv.prevLen[0], tv.prevLen[1], tv.prevLen[2], tv.prevLen[3]],
    steer: c.st,
  };
  if (tv.airUp) vehicle.airUp = [tv.airUp[0], tv.airUp[1], tv.airUp[2]];
  const active = isDriftActive(tv.driftPhase);
  const wasDrifting = prev ? (prev.f & CAR_FLAG_DRIFTING) !== 0 : active;
  // the nose is right of the travel (the car moves to its left of the nose) = side +1
  const sideNow = lateral === 0 ? (c.st >= 0 ? 1 : -1) : lateral < 0 ? 1 : -1;
  if (drifting && !wasDrifting) {
    // it started sliding since the last state: entering (the drift model's own numbers: the blend is up at once)
    vehicle.driftPhase = DRIFT_ENTERING;
    vehicle.driftSide = sideNow;
    vehicle.driftPhaseTime = 0.05;
    vehicle.driftBlend = 1;
    vehicle.exitReleased = false;
  } else if (drifting && !active) {
    // it has been sliding for a while and we did not know: a held powerslide
    vehicle.driftPhase = DRIFT_HOLDING;
    vehicle.driftSide = sideNow;
    vehicle.driftPhaseTime = 0.8;
    vehicle.driftBlend = 1;
    vehicle.exitReleased = false;
  } else if (!drifting && wasDrifting) {
    // it stopped sliding since the last state: the exit has just begun
    vehicle.driftPhase = DRIFT_EXITING;
    vehicle.driftPhaseTime = 0.15;
    vehicle.driftBlend = 0.5;
    vehicle.exitReleased = true;
  } else if (!drifting && active) {
    // not sliding for a while, and we thought it did: idle again
    vehicle.driftPhase = DRIFT_IDLE;
    vehicle.driftPhaseTime = 1;
    vehicle.driftBlend = 0;
    vehicle.exitReleased = false;
  }
  if (drifting) {
    vehicle.flickTimer = 0;
    vehicle.switchTimer = tv.switchTimer;
  }
  if (!drifting) {
    // not sliding: the drift timers belong to a moment that is gone (a stale flick or side switch would start a slide)
    vehicle.flickTimer = 0;
    vehicle.switchTimer = 0;
  }
  if (c.in) vehicle.prevThrottle = c.in[1] / 100; // the throttle of the tick before this one (flick detection)
  vehicle.drifting = drifting;
  vehicle.boostTimeLeft = (c.f & CAR_FLAG_BOOSTING) !== 0 ? Math.max(tv.boostTimeLeft, boostAssumedS) : 0;
  if (upY > 0.3) vehicle.flippedTime = 0;

  const hp = { ...template.hp, parts: template.hp.parts.slice() };
  hp.health = c.hp;
  hp.wrecked = (c.f & CAR_FLAG_WRECKED) !== 0;
  if (!hp.wrecked) hp.wreckLeft = 0;
  for (let i = 0; i < hp.parts.length; i++) hp.parts[i] = c.dm?.[i] ?? 0;
  // body damage zones (v35): the wire only has the levels, so each zone sits at the start of its level (nothing reads them but the car's own presentation)
  delete hp.body;
  if (c.bd !== undefined && validBodyBits(c.bd)) {
    const lv = unpackLevels(c.bd, bodyScratch);
    const body = new Array<number>(BODY_ZONE_COUNT);
    for (let i = 0; i < BODY_ZONE_COUNT; i++) body[i] = lv[i]! * BODY_LEVEL_STEP;
    if (c.bd > 0) hp.body = body;
  }
  // a Chain shot wrap (v23): the near car steers and grips by it like the server's does
  hp.wrapLeft = c.wr?.[0] ?? 0;
  hp.wrapSteer = c.wr?.[1] ?? 1;
  hp.wrapGrip = c.wr?.[2] ?? 1;

  const s: CarState = {
    pos: [c.p[0], c.p[1], c.p[2]],
    rot: q,
    linVel: [c.v[0], c.v[1], c.v[2]],
    angVel: [c.w[0], c.w[1], c.w[2]],
    prevVel: [c.v[0], c.v[1], c.v[2]],
    vehicle,
    hp,
    loadout: decodeLoadout(c.ld, cloneLoadout(template.loadout)),
    hitCount: template.hitCount,
  };
  if (template.stuck) s.stuck = { ...template.stuck };
  if (template.gearbox) s.gearbox = { ...template.gearbox };
  if (template.oil) s.oil = [template.oil[0], template.oil[1], template.oil[2], template.oil[3]];
  if (template.hz) s.hz = template.hz;
  if (template.pads) s.pads = template.pads.slice();
  return s;
}

// ------------------------------------------------------------------ continuous mode: history-delta steering (v21 WP2)
//
// In "continuous" mode a near car is never rewound. It runs on with the own car (last applied input repeated), and every
// snapshot says how far its simulated state at the snapshot's tick S was from the server's: that error is added to the car's
// CURRENT state (the position error transported along the velocity error over the n ticks since S) and to every history entry
// after S, so the next snapshot does not count it twice. O(1) per snapshot per car, where the joint replay re-ran 10-25 ticks
// of every car.

/** Numbers per history entry: x y z, quaternion x y z w, linear velocity x y z, angular velocity x y z. */
export const POSE_VEL = 13;
/** History length in ticks (a snapshot is never older than `maxStateAgeTicks` = 90 when a near car is simulated from it). */
export const NEAR_HIST_TICKS = 128;
export const NEAR_FLAG_BOOSTING = 1;
export const NEAR_FLAG_DRIFTING = 2;

/** The state error of a near car at a snapshot's tick, as `nearDelta` fills it. */
export interface NearDelta {
  ePos: [number, number, number];
  eVel: [number, number, number];
  /** Rotation error: wire * inverse(local), shortest way (w >= 0). */
  dq: [number, number, number, number];
  eW: [number, number, number];
  /** Length of ePos (m), horizontal. */
  posErr: number;
  /** The vertical position (m) and velocity (m/s) errors and the roll / pitch error (rad) that the delta leaves out (see nearDelta). */
  vert: number;
  vertV: number;
  tilt: number;
}

export function newNearDelta(): NearDelta {
  return { ePos: [0, 0, 0], eVel: [0, 0, 0], dq: [0, 0, 0, 1], eW: [0, 0, 0], posErr: 0, vert: 0, vertV: 0, tilt: 0 };
}

/**
 * A bounded per-car ring of the simulated state per tick (POSE_VEL numbers and a flag byte each), written every predicted
 * tick: no allocation after construction.
 */
export class NearHistory {
  private readonly data = new Float64Array(NEAR_HIST_TICKS * POSE_VEL);
  private readonly ticks = new Int32Array(NEAR_HIST_TICKS).fill(-1);
  private readonly flags = new Uint8Array(NEAR_HIST_TICKS);

  clear(): void {
    this.ticks.fill(-1);
  }

  /** Stores the state at `tick` (the 13 numbers at `src[off...]`) and its flags (NEAR_FLAG_*). */
  record(tick: number, src: ArrayLike<number>, off: number, flags: number): void {
    const slot = ((tick % NEAR_HIST_TICKS) + NEAR_HIST_TICKS) % NEAR_HIST_TICKS;
    const b = slot * POSE_VEL;
    for (let i = 0; i < POSE_VEL; i++) this.data[b + i] = src[off + i]!;
    this.ticks[slot] = tick;
    this.flags[slot] = flags;
  }

  has(tick: number): boolean {
    return this.ticks[((tick % NEAR_HIST_TICKS) + NEAR_HIST_TICKS) % NEAR_HIST_TICKS] === tick;
  }

  /** Copies the entry of `tick` into `out` (POSE_VEL numbers); returns its flags, or -1 when it is not kept. */
  read(tick: number, out: { [i: number]: number }): number {
    const slot = ((tick % NEAR_HIST_TICKS) + NEAR_HIST_TICKS) % NEAR_HIST_TICKS;
    if (this.ticks[slot] !== tick) return -1;
    const b = slot * POSE_VEL;
    for (let i = 0; i < POSE_VEL; i++) out[i] = this.data[b + i]!;
    return this.flags[slot]!;
  }

  /** Adds the error `d` to every entry of the ticks `from..to` (inclusive), each moved by its own distance from `s`. */
  shift(s: number, from: number, to: number, d: Readonly<NearDelta>, dt: number): void {
    for (let t = from; t <= to; t++) {
      const slot = ((t % NEAR_HIST_TICKS) + NEAR_HIST_TICKS) % NEAR_HIST_TICKS;
      if (this.ticks[slot] !== t) continue;
      applyNearDelta(this.data, slot * POSE_VEL, d, t - s, dt);
    }
  }
}

/**
 * The error of a near car's simulated state `hist` (POSE_VEL numbers from `off`) against the server's `wire` at the same tick.
 * False when anything is not finite (the caller re-seeds).
 */
export function nearDelta(
  wire: Pick<NetCar, "p" | "q" | "v" | "w">,
  hist: ArrayLike<number>,
  off: number,
  out: NearDelta,
): boolean {
  const n = Math.hypot(wire.q[0], wire.q[1], wire.q[2], wire.q[3]);
  if (!(n > 1e-6)) return false;
  const wx = wire.q[0] / n;
  const wy = wire.q[1] / n;
  const wz = wire.q[2] / n;
  const ww = wire.q[3] / n;
  // wire * conjugate(hist) (hist is a unit quaternion)
  const hx = -hist[off + 3]!;
  const hy = -hist[off + 4]!;
  const hz = -hist[off + 5]!;
  const hw = hist[off + 6]!;
  let qx = ww * hx + wx * hw + wy * hz - wz * hy;
  let qy = ww * hy - wx * hz + wy * hw + wz * hx;
  let qz = ww * hz + wx * hy - wy * hx + wz * hw;
  let qw = ww * hw - wx * hx - wy * hy - wz * hz;
  if (qw < 0) {
    qx = -qx;
    qy = -qy;
    qz = -qz;
    qw = -qw;
  }
  out.dq[0] = qx;
  out.dq[1] = qy;
  out.dq[2] = qz;
  out.dq[3] = qw;
  for (let i = 0; i < 3; i++) {
    out.ePos[i] = wire.p[i]! - hist[off + i]!;
    out.eVel[i] = wire.v[i]! - hist[off + 7 + i]!;
    out.eW[i] = wire.w[i]! - hist[off + 10 + i]!;
  }
  // Horizontal only. The car's own suspension and ground contact decide height, roll and pitch: adding a vertical or a tilt error
  // to a body that rests on the road pushes its wheels into (or off) the ground and the contact solver throws the car up (measured:
  // cars launched at 4 m/s, crashed and stopped dead). A vertical or tilt error that is large is not an offset: the caller re-seeds.
  out.vert = Math.abs(out.ePos[1]);
  out.vertV = Math.abs(out.eVel[1]);
  const yaw = 2 * Math.atan2(out.dq[1], out.dq[3]);
  out.tilt = 2 * Math.atan2(Math.hypot(out.dq[0], out.dq[2]), Math.abs(out.dq[3]));
  out.ePos[1] = 0;
  out.eVel[1] = 0;
  out.dq[0] = 0;
  out.dq[1] = Math.sin(yaw / 2);
  out.dq[2] = 0;
  out.dq[3] = Math.cos(yaw / 2);
  out.eW[0] = 0;
  out.eW[2] = 0;
  out.posErr = Math.hypot(out.ePos[0], out.ePos[1], out.ePos[2]);
  return (
    Number.isFinite(out.posErr) &&
    Number.isFinite(out.eVel[0] + out.eVel[1] + out.eVel[2] + out.eW[0] + out.eW[1] + out.eW[2]) &&
    Number.isFinite(qx + qy + qz + qw)
  );
}

/**
 * Adds the error `d` to a state (POSE_VEL numbers at `pv[off...]`) that is `n` ticks past the error's tick: the position moves
 * by the position error plus the velocity error for `n` ticks, the velocities by their errors, the rotation by the rotation
 * error (world frame, renormalised).
 */
export function applyNearDelta(
  pv: { [i: number]: number },
  off: number,
  d: Readonly<NearDelta>,
  n: number,
  dt: number,
): void {
  const k = n * dt;
  for (let i = 0; i < 3; i++) {
    pv[off + i] = pv[off + i]! + d.ePos[i]! + d.eVel[i]! * k;
    pv[off + 7 + i] = pv[off + 7 + i]! + d.eVel[i]!;
    pv[off + 10 + i] = pv[off + 10 + i]! + d.eW[i]!;
  }
  // dq * rot
  const ax = d.dq[0];
  const ay = d.dq[1];
  const az = d.dq[2];
  const aw = d.dq[3];
  const bx = pv[off + 3]!;
  const by = pv[off + 4]!;
  const bz = pv[off + 5]!;
  const bw = pv[off + 6]!;
  let x = aw * bx + ax * bw + ay * bz - az * by;
  let y = aw * by - ax * bz + ay * bw + az * bx;
  let z = aw * bz + ax * by - ay * bx + az * bw;
  let w = aw * bw - ax * bx - ay * by - az * bz;
  const len = Math.hypot(x, y, z, w) || 1;
  x /= len;
  y /= len;
  z /= len;
  w /= len;
  pv[off + 3] = x;
  pv[off + 4] = y;
  pv[off + 5] = z;
  pv[off + 6] = w;
}

export type NearSteer = "none" | "applied" | "reseed";

/**
 * One snapshot for one continuously simulated near car: compares its history at `s` with the wire, and adds the error to the
 * `body` (the car's current state, POSE_VEL numbers, `now` = its tick) and to the history after `s`. "reseed" (nothing
 * changed): the position error, or the move the delta would make to the body, is over `reseedM`, or not finite. "none": no history for `s` (the car entered later).
 */
export function steerNear(
  hist: NearHistory,
  wire: Pick<NetCar, "p" | "q" | "v" | "w">,
  s: number,
  now: number,
  dt: number,
  reseedM: number,
  body: { [i: number]: number },
  scratch: Float64Array,
  delta: NearDelta,
  vertLimit: Readonly<{ m: number; mps: number; tiltRad: number }> = { m: 1, mps: 8, tiltRad: 0.4 },
): NearSteer {
  if (hist.read(s, scratch) < 0) return "none";
  if (!nearDelta(wire, scratch, 0, delta)) return "reseed";
  if (delta.posErr > reseedM) return "reseed";
  if (delta.vert > vertLimit.m || delta.vertV > vertLimit.mps || delta.tilt > vertLimit.tiltRad) return "reseed";
  // the move the delta makes to the body (the error carried over the n ticks): a velocity error that large is a car that went
  // its own way (a crash the server did not have), not an offset to carry on
  const k = (now - s) * dt;
  const move = Math.hypot(
    delta.ePos[0] + delta.eVel[0] * k,
    delta.ePos[1] + delta.eVel[1] * k,
    delta.ePos[2] + delta.eVel[2] * k,
  );
  if (!(move <= reseedM)) return "reseed";
  applyNearDelta(body, 0, delta, now - s, dt);
  hist.shift(s, s + 1, now, delta, dt);
  return "applied";
}

/** Whether the wire's discrete flags (CAR_FLAG_*) disagree with a car's local ones (NEAR_FLAG_*): drifting or boosting. */
export function nearFlagsDiffer(wireFlags: number, local: number): boolean {
  const wb = (wireFlags & CAR_FLAG_BOOSTING) !== 0;
  const wd = (wireFlags & CAR_FLAG_DRIFTING) !== 0;
  return wb !== ((local & NEAR_FLAG_BOOSTING) !== 0) || wd !== ((local & NEAR_FLAG_DRIFTING) !== 0);
}

/**
 * Whether a near car may touch the own car before the next snapshots: their centres are within `contactM` now, or would be
 * after closing at their current speed for `horizonS`. Continuous mode then re-runs both from the server state (the joint
 * replay), because a contact computed from a near car that is 20 cm off gives the own car a different bounce.
 */
export function nearContactRisk(
  dx: number,
  dz: number,
  dvx: number,
  dvz: number,
  contactM: number,
  horizonS: number,
): boolean {
  const dist = Math.hypot(dx, dz);
  if (!(dist >= contactM)) return true;
  const closing = -(dx * dvx + dz * dvz) / dist; // m/s the gap shrinks by
  return dist - Math.max(0, closing) * horizonS < contactM;
}
