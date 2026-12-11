// Grapple maths and queries (v23, docs/PLAN-v23-tether-shadow.md 3.1): the mode a press would give right now (harpoon / anchor /
// miss), the clothesline segment test and the bolt's aim. Pure over plain data (the cars and the tether system are duck-typed so
// the unit checks and the bots use the same functions as the item); DOM-free, no allocation per call.
import { TUNING } from "../config/tuning";
import type { AnchorHit, AnchorSearch } from "./tether";
import type { Veil } from "./concealment";
import { harpoonLockTarget } from "./locks";

/** What a Front press would do: hook a car, hook an obstacle, or throw a bolt that misses. */
export type GrappleMode = "harpoon" | "anchor" | "miss";

/** The slice of a car the queries read. */
export interface GrappleCar {
  readonly position: { readonly x: number; readonly y: number; readonly z: number };
  readonly forward: { readonly x: number; readonly z: number };
  readonly wrecked: boolean;
  readonly yawRate: number;
}

/** What the probe needs of the session / the bots' world view. */
export interface GrappleWorld<C extends GrappleCar> {
  readonly cars: readonly C[];
  /** The smoke volumes (a hidden car cannot be locked), or null. */
  readonly veil: Veil | null;
  /** The solid obstacle the car would hook (TetherSystem.findAnchor), with the search overrides. */
  findAnchor(carIndex: number, search?: Partial<AnchorSearch>): AnchorHit | null;
}

/** The probe result (reused: read it at once). `target` = the harpoon's car, `anchor` = the anchor point (a copy of the hit). */
export interface GrappleProbe<C extends GrappleCar> {
  mode: GrappleMode;
  target: C | null;
  anchorX: number;
  anchorY: number;
  anchorZ: number;
  /** Planar distance to the target / the anchor, m (0 for a miss). */
  dist: number;
}

export function newGrappleProbe<C extends GrappleCar>(): GrappleProbe<C> {
  return { mode: "miss", target: null, anchorX: 0, anchorY: 0, anchorZ: 0, dist: 0 };
}

/** +1 = the car is turning right (the inside of the corner is on its right), -1 = left, 0 = straight. */
export function steeringSide(yawRate: number): number {
  const min = TUNING.weapons.grapple.anchor.steerSideMin;
  return yawRate > min ? 1 : yawRate < -min ? -1 : 0;
}

/** The anchor search a press uses: the grapple's own range / cone, and a preference for the inside of the way the car turns. */
export function anchorSearchFor(yawRate: number, out: Partial<AnchorSearch> = {}): Partial<AnchorSearch> {
  const A = TUNING.weapons.grapple.anchor;
  out.range = A.rangeM;
  out.minRange = A.minRangeM;
  out.coneDeg = A.coneDeg;
  out.sideSign = steeringSide(yawRate);
  out.sidePenaltyM = A.sideBiasM;
  return out;
}

const searchScratch: Partial<AnchorSearch> = {};

/**
 * The mode a Front press would give `owner` (`ownerIndex` in `world.cars`) right now, into `out`: a car in the harpoon cone (not a
 * wreck, not hidden in smoke) = "harpoon", else the best obstacle in reach (`TetherSystem.findAnchor`, line of sight checked) =
 * "anchor", else "miss". The item's press, the HUD's mode glyph and the bots call this one function.
 */
export function grappleProbe<C extends GrappleCar>(
  world: GrappleWorld<C>,
  owner: C,
  ownerIndex: number,
  out: GrappleProbe<C>,
): GrappleProbe<C> {
  out.target = null;
  out.dist = 0;
  const t = harpoonLockTarget(owner, world.cars, world.veil);
  if (t) {
    out.mode = "harpoon";
    out.target = t;
    out.dist = Math.hypot(t.position.x - owner.position.x, t.position.z - owner.position.z);
    return out;
  }
  const hit = world.findAnchor(ownerIndex, anchorSearchFor(owner.yawRate, searchScratch));
  if (hit) {
    out.mode = "anchor";
    out.anchorX = hit.x;
    out.anchorY = hit.y;
    out.anchorZ = hit.z;
    out.dist = hit.dist;
    return out;
  }
  out.mode = "miss";
  return out;
}

/**
 * Does the cable from (ax, ay, az) to (bx, by, bz) cross a car at (px, py, pz)? The cable is tested in the plan view: the car's
 * centre within `radius` of the segment (not within the first `skipEndM` of either end: the hook and the post themselves), and the
 * cable's height at that point between `py - lowM` and `py + highM`.
 */
export function cableHitsCar(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  px: number,
  py: number,
  pz: number,
  radius: number,
  lowM: number,
  highM: number,
): boolean {
  const dx = bx - ax;
  const dz = bz - az;
  const len2 = dx * dx + dz * dz;
  if (len2 < 1e-6) return false;
  let t = ((px - ax) * dx + (pz - az) * dz) / len2;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const cx = ax + dx * t;
  const cz = az + dz * t;
  if ((px - cx) * (px - cx) + (pz - cz) * (pz - cz) > radius * radius) return false;
  const cy = ay + (by - ay) * t;
  return cy >= py - lowM && cy <= py + highM;
}

/**
 * Where a harpoon bolt aimed at a target with the given velocity should point: the intercept of a bolt of `boltSpeed` from (fx, fz)
 * with a target at (tx, tz) moving (vx, vz) (planar, one solve, `lead` scales the target velocity). Writes the unit direction to
 * `out` and returns false when there is no solution (it then points at the target).
 */
export function interceptDir(
  fx: number,
  fz: number,
  tx: number,
  tz: number,
  vx: number,
  vz: number,
  boltSpeed: number,
  lead: number,
  out: { x: number; z: number },
): boolean {
  const rx = tx - fx;
  const rz = tz - fz;
  const wx = vx * lead;
  const wz = vz * lead;
  // |r + w t| = s t  ->  (w.w - s^2) t^2 + 2 (r.w) t + r.r = 0
  const a = wx * wx + wz * wz - boltSpeed * boltSpeed;
  const b = 2 * (rx * wx + rz * wz);
  const c = rx * rx + rz * rz;
  let t = -1;
  if (Math.abs(a) < 1e-9) t = b !== 0 ? -c / b : -1;
  else {
    const disc = b * b - 4 * a * c;
    if (disc >= 0) {
      const sq = Math.sqrt(disc);
      const t1 = (-b - sq) / (2 * a);
      const t2 = (-b + sq) / (2 * a);
      t = t1 > 0 && t2 > 0 ? Math.min(t1, t2) : Math.max(t1, t2);
    }
  }
  let dx = rx;
  let dz = rz;
  const ok = t > 0;
  if (ok) {
    dx = rx + wx * t;
    dz = rz + wz * t;
  }
  const l = Math.hypot(dx, dz) || 1;
  out.x = dx / l;
  out.z = dz / l;
  return ok;
}

/** Turns the planar unit direction (dx, dz) toward (gx, gz) by at most `maxRad`; writes the new unit direction to `out`. */
export function turnToward(
  dx: number,
  dz: number,
  gx: number,
  gz: number,
  maxRad: number,
  out: { x: number; z: number },
): void {
  const cross = dx * gz - dz * gx; // < 0: the goal is to the right (x right, z forward)
  const dot = dx * gx + dz * gz;
  const ang = Math.atan2(-cross, dot); // + = the goal is to the right
  const turn = Math.max(-maxRad, Math.min(maxRad, ang));
  const c = Math.cos(turn);
  const s = Math.sin(turn);
  // rotate (dx, dz) clockwise by `turn` in the x-right / z-forward plane
  out.x = dx * c + dz * s;
  out.z = -dx * s + dz * c;
}
