// Force zones (docs/PLAN-v31-maps.md section 6): box or capsule volumes that push things along a direction. A jet blast,
// a crosswind on a bridge, a steam vent (an upward zone). Pure maths (no scene, no DOM): a zone's push on a point is a
// function of the map, the race time and the zone's external level, so the sim, the server and a predicting client agree.
//
// THE PUSH. acceleration = strength [N/m^2] x frontalArea [m^2] / mass [kg] x level x profile, along the zone's direction.
// `level` is the duty cycle (period / offset / onFraction, optionally a smooth gust) or, for `external` zones, whatever
// `ForceZones.setLevel(id, 0..1)` last set (a world event: an aircraft spooling up). `profile` is 1 inside the volume and
// fades to 0 over the outer `fadeFraction` of its extent (a box by the largest normalised axis, a capsule by the radius).
// Cars get an impulse at the centre of mass each tick (`Car.push`), so a heavy Bulwark moves least (per-class `frontalArea`
// in TUNING.carClasses); projectiles are nudged, smoke spheres drift, oil is left alone (it lies on the ground).
import { TUNING } from "../config/tuning";
import type { ForceZoneSpec } from "../maps/types";
import type { RoadFrameLike } from "../track/rampFlight";

/** A zone resolved on a track: the spec plus its world frame. */
export interface ForceZone {
  index: number;
  id: string;
  spec: ForceZoneSpec;
  /** Centre (world). */
  cx: number;
  cy: number;
  cz: number;
  /** Road frame at the zone: unit tangent, right and up. */
  t: [number, number, number];
  r: [number, number, number];
  u: [number, number, number];
  /** Unit push direction in world space. */
  dx: number;
  dy: number;
  dz: number;
  /** Strength level of an `external` zone, 0..1. */
  level: number;
}

const smooth = (x: number): number => {
  const c = x < 0 ? 0 : x > 1 ? 1 : x;
  return c * c * (3 - 2 * c);
};

/** The road frame provider the zones need (a TrackSpline satisfies it). */
export interface ZoneFrameSource {
  frame(s: number): RoadFrameLike;
}

/** Resolves a map's force zones on the road. */
export function buildForceZones(specs: readonly ForceZoneSpec[] | undefined, road: ZoneFrameSource): ForceZone[] {
  const out: ForceZone[] = [];
  for (const [index, spec] of (specs ?? []).entries()) {
    const f = road.frame(spec.distance);
    const [da, dl, dh] = spec.direction;
    const len = Math.hypot(da, dl, dh) || 1;
    const wx = (da * f.tx + dl * f.rx + dh * f.ux) / len;
    const wy = (da * f.ty + dl * f.ry + dh * f.uy) / len;
    const wz = (da * f.tz + dl * f.rz + dh * f.uz) / len;
    out.push({
      index,
      id: spec.id,
      spec,
      cx: f.x + f.rx * spec.lateral + f.ux * spec.y,
      cy: f.y + f.ry * spec.lateral + f.uy * spec.y,
      cz: f.z + f.rz * spec.lateral + f.uz * spec.y,
      t: [f.tx, f.ty, f.tz],
      r: [f.rx, f.ry, f.rz],
      u: [f.ux, f.uy, f.uz],
      dx: wx,
      dy: wy,
      dz: wz,
      level: 1,
    });
  }
  return out;
}

/**
 * The duty level 0..1 of a zone at race time `timeS`: 1 for an always-on zone, the external level for an `external` one,
 * else on for the first `onFraction` of every period (after `offset`), with smooth edges (`rampS`) or a smooth gust
 * (sin^2 over the on part).
 */
export function dutyLevel(z: ForceZone, timeS: number): number {
  const s = z.spec;
  if (s.external) return z.level;
  const d = s.duty;
  if (!d) return 1;
  const period = Math.max(1e-3, d.period);
  const x = (((timeS - (d.offset ?? 0)) % period) + period) % period; // seconds into the period
  const on = Math.min(1, Math.max(0, d.onFraction)) * period;
  if (x >= on) return 0;
  if (d.gust) {
    const sn = Math.sin((Math.PI * x) / Math.max(1e-6, on));
    return sn * sn;
  }
  const R = TUNING.world.force.rampS;
  return smooth(Math.min(x, on - x) / Math.max(1e-6, R));
}

/** Spatial profile 0..1 of a point in the volume: 1 in the core, fading to 0 over the outer `fadeFraction`, 0 outside. */
export function spatialProfile(z: ForceZone, px: number, py: number, pz: number): number {
  const s = z.spec;
  const dx = px - z.cx;
  const dy = py - z.cy;
  const dz = pz - z.cz;
  const a = dx * z.t[0] + dy * z.t[1] + dz * z.t[2];
  const l = dx * z.r[0] + dy * z.r[1] + dz * z.r[2];
  const h = dx * z.u[0] + dy * z.u[1] + dz * z.u[2];
  let q: number;
  if (s.shape === "box") {
    q = Math.max(Math.abs(a) / s.size[0], Math.abs(l) / s.size[1], Math.abs(h) / s.size[2]);
  } else {
    const axis = s.axis ?? "across";
    const along = axis === "along" ? a : axis === "up" ? h : l;
    const o1 = axis === "along" ? l : axis === "up" ? a : a;
    const o2 = axis === "along" ? h : axis === "up" ? l : h;
    const half = s.size[0];
    const clamped = Math.max(-half, Math.min(half, along));
    q = Math.hypot(along - clamped, o1, o2) / Math.max(1e-6, s.size[1]);
  }
  if (q >= 1) return 0;
  const fade = TUNING.world.force.fadeFraction;
  return q <= 1 - fade ? 1 : smooth((1 - q) / fade);
}

/** The runtime: the zones of a race and their per-tick effect. */
export class ForceZones {
  constructor(readonly zones: ForceZone[]) {}

  get count(): number {
    return this.zones.length;
  }

  /** Sets an `external` zone's strength level (0..1) by id; false when no such zone. */
  setLevel(id: string, level: number): boolean {
    for (const z of this.zones)
      if (z.id === id) {
        z.level = Math.min(1, Math.max(0, level));
        return true;
      }
    return false;
  }

  /** Current duty level of zone `i` at race time `timeS`. */
  levelOf(i: number, timeS: number): number {
    return dutyLevel(this.zones[i]!, timeS);
  }

  /**
   * Pressure-weighted push (N/m^2 of frontal area) of every zone on a point at race time `timeS`, as a world vector in
   * `out` (strength x level x profile x direction, summed). Returns false (and zeroes `out`) when nothing pushes.
   */
  pressureAt(px: number, py: number, pz: number, timeS: number, out: { x: number; y: number; z: number }): boolean {
    out.x = out.y = out.z = 0;
    let any = false;
    for (const z of this.zones) {
      const prof = spatialProfile(z, px, py, pz);
      if (prof <= 0) continue;
      const lvl = dutyLevel(z, timeS);
      if (lvl <= 0) continue;
      const k = z.spec.strength * lvl * prof;
      out.x += z.dx * k;
      out.y += z.dy * k;
      out.z += z.dz * k;
      any = true;
    }
    return any;
  }

  /** The overall push level 0..1 (relative to the strongest zone's strength) at a point: camera shake, audio. */
  intensityAt(px: number, py: number, pz: number, timeS: number): number {
    let best = 0;
    for (const z of this.zones) {
      const prof = spatialProfile(z, px, py, pz);
      if (prof <= 0) continue;
      best = Math.max(best, prof * dutyLevel(z, timeS));
    }
    return best;
  }
}

const tmpP = { x: 0, y: 0, z: 0 };

/** The acceleration (m/s^2, world) the zones give a body of `area` m^2 and `mass` kg at a point: pressure x area / mass. */
export function accelAt(
  zones: ForceZones,
  px: number,
  py: number,
  pz: number,
  timeS: number,
  area: number,
  mass: number,
  out: { x: number; y: number; z: number },
): boolean {
  if (!zones.pressureAt(px, py, pz, timeS, tmpP)) {
    out.x = out.y = out.z = 0;
    return false;
  }
  const k = area / mass;
  out.x = tmpP.x * k;
  out.y = tmpP.y * k;
  out.z = tmpP.z * k;
  return true;
}
