// Gatling cannon: the roof item held with Primary fire. The pure part (state machine, turret slew, hit geometry
// helpers) is DOM- and Babylon-free and unit-tested; `gatlingTick` runs it for one car inside the sim.
//   * gatlingStep: spin-up, rounds at a fixed rate, heat and overheat lock. Heat lives in MountedItem.heat, everything
//     else in the car's GunState (presentation + timing; not replicated except the flags).
//   * Aim: the turret picks the nearest car in a cone (gatlingTarget, with line of sight), slews toward it at a limited
//     rate and fires along its real direction, so a fast target can slip out of the burst.
//   * Each round: a ray against every other car's chassis box (rayObb), then one Havok ray against scenery/terrain that
//     decides whether the world is in the way. Spread comes from the sim RNG.
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { PhysicsRaycastResult } from "@babylonjs/core/Physics/physicsRaycastResult";
import { TUNING } from "../config/tuning";
import { CollisionGroup, GROUND_QUERY } from "../types";
import type { GameContext } from "../types";
import type { Car } from "../vehicle/Car";
import { rayObb, spreadDir } from "./hitscan";
import type { Obb, RayHit } from "./hitscan";
import { gatlingTarget } from "./locks";
import type { MountedItem } from "./loadout";

/** Per-car gun state (sim timing and the turret's presentation). Plain data. */
export interface GunState {
  /** Seconds of spin-up reached, 0..spinUpS. */
  spin: number;
  /** Overheated: no firing until the heat has fallen to `unlockHeat`. */
  locked: boolean;
  /** Seconds until the next round (<= 0 = a round is due). */
  clock: number;
  /** Turret yaw relative to the car's nose, radians (0 ahead, +-PI behind). */
  yaw: number;
  /** Index (in the session's cars) of the car aimed at, -1 = none (the turret points along the nose or tail). */
  target: number;
  /** The button is held this tick (set by the item's onPress/onHold, consumed by tick). */
  held: boolean;
  /** Firing this tick: spun up, not locked, rounds left. */
  firing: boolean;
  /** Aiming backward (Look back held). */
  back: boolean;
  /** Barrel rotation angle, radians (presentation). */
  barrel: number;
  /** Rounds fired so far (the tracer cadence). */
  rounds: number;
  /** Seconds the muzzle flash stays lit (presentation; set by each round, counted down by the session's frame). */
  flash: number;
}

export function newGunState(): GunState {
  return {
    spin: 0,
    locked: false,
    clock: 0,
    yaw: 0,
    target: -1,
    held: false,
    firing: false,
    back: false,
    barrel: 0,
    rounds: 0,
    flash: 0,
  };
}

export function resetGun(g: GunState): void {
  g.spin = 0;
  g.locked = false;
  g.clock = 0;
  g.yaw = 0;
  g.target = -1;
  g.held = false;
  g.firing = false;
  g.back = false;
  g.flash = 0;
}

/**
 * One step of the trigger: `held` = the button is down, `ammo` = rounds left, `heat` = the current heat (0..1).
 * Updates `g` (spin, lock, clock, firing) and returns { rounds fired this step, new heat }. At 60 Hz and 20 rounds/s a
 * round is due every third tick; at most `ammo` rounds come out, and the gun locks when the heat reaches 1.
 */
export function gatlingStep(
  g: GunState,
  heat: number,
  held: boolean,
  ammo: number,
  dt: number,
): { rounds: number; heat: number } {
  const T = TUNING.weapons.gatling;
  let rounds = 0;
  const canSpin = held && !g.locked && ammo > 0;
  if (canSpin) g.spin = Math.min(T.spinUpS, g.spin + dt);
  else g.spin = Math.max(0, g.spin - (dt * T.spinUpS) / T.spinDownS);
  g.firing = canSpin && g.spin >= T.spinUpS - 1e-9;
  if (g.firing) {
    const interval = 1 / T.roundsPerS;
    while (g.clock <= 1e-9 && rounds < ammo && !g.locked) {
      rounds++;
      g.clock += interval;
      heat += T.heatPerRound;
      if (heat >= 1) {
        heat = 1;
        g.locked = true;
      }
    }
    g.clock -= dt;
    if (g.locked) g.firing = rounds > 0; // the round that overheated still counts this tick
  } else {
    g.clock = 0;
    heat = Math.max(0, heat - T.coolPerS * dt);
    if (g.locked && heat <= T.unlockHeat) g.locked = false;
  }
  return { rounds, heat };
}

/** Moves the angle `a` toward `b` by at most `maxStep` along the shorter way (radians; result wrapped to -PI..PI). */
export function slewAngle(a: number, b: number, maxStep: number): number {
  let d = (b - a) % (2 * Math.PI);
  if (d > Math.PI) d -= 2 * Math.PI;
  else if (d < -Math.PI) d += 2 * Math.PI;
  const r = a + Math.max(-maxStep, Math.min(maxStep, d));
  let w = r % (2 * Math.PI);
  if (w > Math.PI) w -= 2 * Math.PI;
  else if (w < -Math.PI) w += 2 * Math.PI;
  return w;
}

// ------------------------------------------------------------------ sim side

/** The V2 engine's raycast entry point (the barrel's IPhysicsEngine type does not list it). */
interface RayEngine {
  raycastToRef(from: Vector3, to: Vector3, result: PhysicsRaycastResult, query?: { collideWith?: number }): void;
}

const scratchHit: RayHit = { t: 0, lx: 0, ly: 0, lz: 0 };
const scratchObb: Obb = {
  cx: 0,
  cy: 0,
  cz: 0,
  hx: 0,
  hy: 0,
  hz: 0,
  right: { x: 1, y: 0, z: 0 },
  up: { x: 0, y: 1, z: 0 },
  forward: { x: 0, y: 0, z: 1 },
};
const ray = new PhysicsRaycastResult();
const tmpFrom = new Vector3();
const tmpTo = new Vector3();
const tmpDir = { x: 0, y: 0, z: 1 };
const tmpAim = new Vector3();
const tmpMuzzle = new Vector3();
const tmpEnd = new Vector3();
const tmpPush = new Vector3();
const tmpPoint = new Vector3();

/** Fills the scratch box with `car`'s chassis collision box (CarSpec dims, centred chassisCenterY above the root). */
export function carObb(car: Car, out: Obb = scratchObb): Obb {
  const c = car.spec;
  out.cx = car.position.x + car.up.x * c.chassisCenterY;
  out.cy = car.position.y + car.up.y * c.chassisCenterY;
  out.cz = car.position.z + car.up.z * c.chassisCenterY;
  out.hx = c.width / 2;
  out.hy = c.height / 2;
  out.hz = c.length / 2;
  out.right = car.right;
  out.up = car.up;
  out.forward = car.forward;
  return out;
}

/** Does a physics ray from a to b meet scenery, terrain or the boundary? Writes the hit point into `at` and returns its distance from a, or -1. */
function worldBlock(ctx: GameContext, a: Vector3, b: Vector3, at: Vector3): number {
  const pe = ctx.scene.getPhysicsEngine() as unknown as RayEngine | null;
  if (!pe || typeof pe.raycastToRef !== "function") return -1;
  ray.reset(a, b);
  pe.raycastToRef(a, b, ray, { collideWith: CollisionGroup.WALL | GROUND_QUERY });
  if (!ray.hasHit) return -1;
  at.copyFrom(ray.hitPointWorld);
  return Vector3.Distance(a, at);
}

/** Line of sight between two cars' roofs and centres: no scenery or terrain between (a physics ray). */
export function carsSeeEachOther(ctx: GameContext, a: Car, b: Car): boolean {
  a.mountWorld("roof", tmpFrom);
  tmpTo.copyFrom(b.position);
  tmpTo.y += 0.4;
  // smoke between the two (or the target inside a cloud) hides it from the turret and from the bots' own query
  if (ctx.concealment.hides(tmpFrom.x, tmpFrom.y, tmpFrom.z, tmpTo.x, tmpTo.y, tmpTo.z)) return false;
  return worldBlock(ctx, tmpFrom, tmpTo, tmpPoint) < 0;
}

/** The turret does not aim at wrecks. */
function isWreck(c: Car): boolean {
  return c.wrecked;
}

/**
 * One racing tick of a mounted gatling (called from the item's `tick`): picks the aim, slews the turret, runs the
 * trigger and resolves every round fired this tick. `held` is consumed (the item's onPress/onHold set it each tick).
 * Returns the rounds fired.
 */
export function gatlingTick(ctx: GameContext, owner: Car, item: MountedItem, dt: number): number {
  const T = TUNING.weapons.gatling;
  const g = owner.gun;
  const held = g.held;
  g.held = false;
  // aim: only while the button is down or the barrels still spin (an idle turret rests along the nose)
  const back = held ? owner.lookBackHeld : g.back;
  if (held) g.back = back;
  const cone = back ? "rear" : "front";
  let target: Car | null = null;
  if (held || g.spin > 0) {
    target = gatlingTarget(owner, ctx.cars, cone, T.range, T.coneDeg, (o, t) => carsSeeEachOther(ctx, o, t), isWreck);
  }
  g.target = target ? ctx.cars.indexOf(target) : -1;
  let want = back ? Math.PI : 0;
  if (target) {
    const dx = target.position.x - owner.position.x;
    const dz = target.position.z - owner.position.z;
    want = Math.atan2(dx * owner.right.x + dz * owner.right.z, dx * owner.forward.x + dz * owner.forward.z);
  }
  g.yaw = slewAngle(g.yaw, want, T.slewRate * dt);

  const res = gatlingStep(g, item.heat, held, item.charges, dt);
  item.heat = res.heat;
  g.barrel += (g.spin / T.spinUpS) * 40 * dt; // up to ~6 turns/s at full spin (presentation)
  for (let i = 0; i < res.rounds; i++) fireRound(ctx, owner, target, g);
  if (res.rounds > 0) item.charges -= res.rounds; // the slot clears in the item's tick wrapper at 0
  return res.rounds;
}

/** The world position of the turret axis (roof mount). */
function muzzleOf(owner: Car, g: GunState, out: Vector3): Vector3 {
  owner.mountWorld("roof", out);
  // the aim direction in the plane, along the turret yaw
  const s = Math.sin(g.yaw);
  const c = Math.cos(g.yaw);
  out.x += (owner.forward.x * c + owner.right.x * s) * TUNING.weapons.gatling.muzzleAhead;
  out.z += (owner.forward.z * c + owner.right.z * s) * TUNING.weapons.gatling.muzzleAhead;
  return out;
}

/** Resolves one round: aim at the target's centre (pitch) along the turret's real yaw, spread, cars, then the world. */
function fireRound(ctx: GameContext, owner: Car, target: Car | null, g: GunState): void {
  const T = TUNING.weapons.gatling;
  muzzleOf(owner, g, tmpMuzzle);
  // direction: the turret yaw in the plane; pitch toward the target's centre when there is one
  const s = Math.sin(g.yaw);
  const c = Math.cos(g.yaw);
  let ax = owner.forward.x * c + owner.right.x * s;
  let az = owner.forward.z * c + owner.right.z * s;
  const hl = Math.hypot(ax, az) || 1;
  ax /= hl;
  az /= hl;
  let ay = 0;
  if (target) {
    const dx = target.position.x - tmpMuzzle.x;
    const dz = target.position.z - tmpMuzzle.z;
    const d = Math.hypot(dx, dz) || 1;
    // aim at the middle of the target's chassis box
    ay = (target.position.y + target.up.y * target.spec.chassisCenterY - tmpMuzzle.y) / d;
  }
  const al = Math.hypot(ax, ay, az);
  tmpAim.set(ax / al, ay / al, az / al);
  const u1 = ctx.rng();
  const u2 = ctx.rng();
  spreadDir(tmpAim.x, tmpAim.y, tmpAim.z, (T.spreadDeg * Math.PI) / 180, u1, u2, tmpDir);

  // the nearest car on the ray
  let bestCar: Car | null = null;
  let bestT = T.range;
  for (const car of ctx.cars) {
    if (car === owner || car.wrecked) continue;
    if (!rayObb(tmpMuzzle.x, tmpMuzzle.y, tmpMuzzle.z, tmpDir.x, tmpDir.y, tmpDir.z, carObb(car), bestT, scratchHit))
      continue;
    if (scratchHit.t < bestT || bestCar === null) {
      bestT = scratchHit.t;
      bestCar = car;
    }
  }
  // the world: a ray as far as the car (or the full range when nothing was struck)
  const reach = bestCar ? bestT : T.range;
  tmpFrom.copyFrom(tmpMuzzle);
  tmpTo.set(tmpMuzzle.x + tmpDir.x * reach, tmpMuzzle.y + tmpDir.y * reach, tmpMuzzle.z + tmpDir.z * reach);
  const wd = worldBlock(ctx, tmpFrom, tmpTo, tmpPoint);
  g.rounds++;
  const tracer = g.rounds % T.tracerEvery === 0;
  if (wd >= 0) {
    tmpEnd.copyFrom(tmpPoint);
    ctx.gunRound(owner, tmpMuzzle, tmpEnd, "ground", tracer);
    return;
  }
  if (bestCar) {
    tmpEnd.copyFrom(tmpTo);
    tmpPush.set(tmpDir.x * T.impulse, tmpDir.y * T.impulse, tmpDir.z * T.impulse);
    bestCar.onHit(
      tmpPush,
      tmpEnd,
      { hp: T.hp, partGain: T.partGain, kind: "bullet" },
      0,
      ctx.cars.indexOf(owner),
      "gatling",
    );
    ctx.gunRound(owner, tmpMuzzle, tmpEnd, "car", tracer);
    return;
  }
  ctx.gunRound(owner, tmpMuzzle, tmpTo, "none", tracer);
}
