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
  boostAssumedS: number;
}

export function defaultNearConfig(): NearConfig {
  const N = TUNING.net.prediction.near;
  return { count: N.count, enterM: N.enterM, leaveM: N.leaveM, swapM: N.swapM, boostAssumedS: N.boostAssumedS };
}

/** One remote car as the tier selection sees it. */
export interface NearCandidate {
  index: number;
  /** Distance to the own car (m). */
  dist: number;
  /** Not wrecked, respawning, finished or retired, and no teleport between its last snapshots. */
  eligible: boolean;
}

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
    if (c.dist + cfg.swapM < out[worst]!.dist) out[worst] = c;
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
  out.lookBack = i.lookBack;
  out.reset = false;
  return out;
}

/** Whether the latest two states of a car say it respawned / was teleported (a jump no car drives). */
export function jumped(a: Pick<NetCar, "p">, b: Pick<NetCar, "p">, maxM: number): boolean {
  return Math.hypot(b.p[0] - a.p[0], b.p[1] - a.p[1], b.p[2] - a.p[2]) > maxM;
}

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
