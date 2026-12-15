// Mandatory jumps as pure data and maths (docs/PLAN-v31-maps.md section 2). A MandatoryJumpSpec names a kicker ramp; the
// road has no deck for `gap` metres past its lip. Everything here is a function of the map and the road frame at the lip
// (no scene, no DOM): Track builds the plans once, the session, the AI and the unit checks read them.
//
// DESIGN GUARANTEE. `vReq` is the lip speed whose ballistic flight (rampFlight, wheels leaving the lip `height` above the
// road) clears the gap plus `landingBufferM`. `vDesign` = vReq x (1 + speedMargin): the launch assist drives a car on the
// run-up toward it, and the slowest drivable car (Bulwark, engine part at 50%, no boost) can reach it
// (`slowestTopSpeed(): unit-checked`). A lip speed of landingMinFactor x vDesign still clears the gap; the landing zone
// reaches the flight of landingMaxFactor x vDesign (gates, item boxes and ground hazards stay out of it).
import { TUNING } from "../config/tuning";
import type { MandatoryJumpSpec, MapDefinition, RampSpec } from "../maps/types";
import { resolveCarSpec } from "../vehicle/CarClass";
import { rampAngle, rampFlight, rampFrameOf, RAMP_ZONE_STRETCH } from "./rampFlight";
import type { RampFrame, RoadFrameLike } from "./rampFlight";

/** Engine part damage -> top speed factor (vehicle/Damage.ts handlingMods: 1 - engineTopSpeedLoss x engine). */
export function engineTopSpeedFactor(enginePart: number): number {
  return 1 - TUNING.damage.parts.engineTopSpeedLoss * enginePart;
}

/** The speed (m/s) the slowest drivable car tops out at: the design class with the engine part damaged, no boost. */
export function slowestTopSpeed(): number {
  const J = TUNING.world.jump;
  return (resolveCarSpec(J.slowestClass).maxSpeedKmh / 3.6) * engineTopSpeedFactor(J.slowestEnginePart);
}

/** A jump resolved on a track. Arc distances are lap distances (not wrapped: `to` may exceed the lap length). */
export interface JumpPlan {
  index: number;
  id: string;
  spec: MandatoryJumpSpec;
  /** Index into MapDefinition.ramps of the kicker (and of the optional landing ramp, else -1). */
  rampIndex: number;
  landingRampIndex: number;
  ramp: RampSpec;
  /** The ramp's lip frame on the centreline (lateral 0): the fall zone and the run-up are measured in it. */
  frame: RampFrame;
  /** Road half width at the lip. */
  halfWidth: number;
  /** Arc distance of the lip, and of the gap's far edge. */
  lip: number;
  gap: number;
  far: number;
  /** Run-up length and the arc distance it starts at (lip - runUp); the assist works from lip - assistFrom. */
  runUp: number;
  runUpFrom: number;
  assistFrom: number;
  /** Speed (m/s) that just clears gap + landing buffer, and the design speed (the assist target, the AI floor). */
  vReq: number;
  vDesign: number;
  /** Arc distance where the flight at landingMaxFactor x vDesign (x the zone stretch) lands: the end of the landing zone. */
  landingTo: number;
  /** The whole guarded stretch [runUpFrom - hazardPad, landingTo]: no gates, item boxes or ground hazards. */
  zone: [number, number];
  conditional: boolean;
  /** Road downhill grade at the lip (the flight maths), usually 0. */
  downGrade: number;
}

/** Along-road distance a lip speed `v` flies from the lip until it meets the road level again (the wheels leave `height` up). */
export function jumpFlightDistance(ramp: RampSpec, v: number, downGrade = 0): number {
  return rampFlight(v, rampAngle(ramp), { drop: ramp.height, downGrade }).landingDistance;
}

/** The lip speed that just flies `distance` metres (bisection; the flight grows with speed). */
export function speedForFlight(ramp: RampSpec, distance: number, downGrade = 0): number {
  let lo = 1;
  let hi = 120;
  for (let i = 0; i < 60; i++) {
    const mid = 0.5 * (lo + hi);
    if (jumpFlightDistance(ramp, mid, downGrade) < distance) lo = mid;
    else hi = mid;
  }
  return hi;
}

/** vReq and vDesign of a gap flown from `ramp`. */
export function jumpDesignSpeeds(ramp: RampSpec, gap: number, downGrade = 0): { vReq: number; vDesign: number } {
  const J = TUNING.world.jump;
  const vReq = speedForFlight(ramp, gap + J.landingBufferM, downGrade);
  return { vReq, vDesign: vReq * (1 + J.speedMargin) };
}

/** The road frame provider the plans need: a TrackSpline satisfies it. */
export interface FrameSource {
  frame(s: number): RoadFrameLike & { hw: number };
}

/** The plans of a map's mandatory jumps (empty when it has none). */
export function planJumps(map: Pick<MapDefinition, "jumps" | "ramps">, road: FrameSource): JumpPlan[] {
  const J = TUNING.world.jump;
  const out: JumpPlan[] = [];
  for (const [index, spec] of (map.jumps ?? []).entries()) {
    const ramp = map.ramps?.[spec.kicker];
    if (!ramp) continue;
    const f = road.frame(ramp.distance);
    const frame = rampFrameOf({ ...ramp, lateral: 0 }, f);
    const { vReq, vDesign } = jumpDesignSpeeds(ramp, spec.gap, frame.downGrade);
    const runUp = Math.max(J.minRunUpM, spec.runUp ?? J.minRunUpM);
    const lip = ramp.distance;
    const fly = jumpFlightDistance(ramp, vDesign * J.landingMaxFactor, frame.downGrade) * RAMP_ZONE_STRETCH;
    const landingTo = lip + Math.max(fly, spec.gap + J.landingBufferM);
    out.push({
      index,
      id: spec.id,
      spec,
      rampIndex: spec.kicker,
      landingRampIndex: spec.landing ?? -1,
      ramp,
      frame,
      halfWidth: f.hw,
      lip,
      gap: spec.gap,
      far: lip + spec.gap,
      runUp,
      runUpFrom: lip - runUp,
      assistFrom: Math.min(runUp, J.assistFromM),
      vReq,
      vDesign,
      landingTo,
      zone: [lip - runUp - J.hazardPadM, landingTo],
      conditional: spec.conditional === true,
      downGrade: frame.downGrade,
    });
  }
  return out;
}

/** Jump zones [from, to] as the checkpoint generator / item placement keep them clear of (the guarded stretch). */
export function jumpZones(plans: readonly JumpPlan[]): [number, number][] {
  return plans.map((p) => [p.zone[0], p.zone[1]]);
}

/** True when lap distance `d` lies in one of the jumps' guarded zones (wrapped into a lap of `length`). */
export function inJumpZone(plans: readonly JumpPlan[], d: number, length: number, pad = 0): boolean {
  for (const p of plans) {
    const len = p.zone[1] - p.zone[0] + 2 * pad;
    const off = (((d - (p.zone[0] - pad)) % length) + length) % length;
    if (off <= len) return true;
  }
  return false;
}

/** A world point in a jump's lip frame: a = metres along the road from the lip (+ = toward the gap), l = across (+ right),
 *  h = metres above the lip's road surface. Allocation-free (writes `out`). */
export function jumpLocal(
  p: JumpPlan,
  x: number,
  y: number,
  z: number,
  out: { a: number; l: number; h: number },
): void {
  const f = p.frame;
  const dx = x - f.x;
  const dy = y - f.y;
  const dz = z - f.z;
  out.a = dx * f.tx + dy * f.ty + dz * f.tz;
  out.l = dx * f.rx + dy * f.ry + dz * f.rz;
  out.h = dx * f.ux + dy * f.uy + dz * f.uz;
}

const tmpLocal = { a: 0, l: 0, h: 0 };

/**
 * The fall zone: below the deck level (`fallTopM`) over the gap (and a little before the lip and past the far edge, where the
 * terrain is cut too), as wide as the road plus `fallPadM`. A car whose centre is in it has fallen into the chasm.
 */
export function inFallZone(p: JumpPlan, x: number, y: number, z: number): boolean {
  const J = TUNING.world.jump;
  jumpLocal(p, x, y, z, tmpLocal);
  if (tmpLocal.h > -J.fallTopM) return false;
  if (tmpLocal.a < -1 || tmpLocal.a > p.gap + 1) return false;
  return Math.abs(tmpLocal.l) <= p.halfWidth + J.fallPadM;
}

/** True when a world point is on the run-up (the assist stretch: assistFrom before the lip up to the lip), on the road. */
export function onRunUp(p: JumpPlan, x: number, y: number, z: number): boolean {
  jumpLocal(p, x, y, z, tmpLocal);
  return (
    tmpLocal.a >= -p.assistFrom &&
    tmpLocal.a <= 0 &&
    Math.abs(tmpLocal.l) <= p.halfWidth + 1 &&
    Math.abs(tmpLocal.h) <= 3
  );
}

/**
 * The launch assist: the acceleration (m/s^2, along the road) a car on the run-up at forward speed `v` gets. Zero at or above
 * vDesign and when reversing; else the gain x the shortfall, capped at assistAccel.
 */
export function assistAccelAt(p: JumpPlan, v: number): number {
  const J = TUNING.world.jump;
  if (v < 0 || v >= p.vDesign) return 0;
  return Math.min(J.assistAccel, J.assistGain * (p.vDesign - v));
}

/**
 * Slides a ground-hazard drop point (world x, z) out of the guarded zones: a point inside [zone start, landing end] of a jump
 * moves along the road to just past the landing zone. Returns the arc shift applied (0 = untouched).
 */
export function slideDropOut(p: JumpPlan, x: number, y: number, z: number, out: { x: number; z: number }): number {
  jumpLocal(p, x, y, z, tmpLocal);
  const a0 = p.zone[0] - p.lip;
  const a1 = p.landingTo - p.lip;
  if (tmpLocal.a < a0 || tmpLocal.a > a1) {
    out.x = x;
    out.z = z;
    return 0;
  }
  const shift = a1 + 3 - tmpLocal.a;
  const f = p.frame;
  // the road is straight over the guarded zone: move along the lip's tangent (horizontal part)
  const h = Math.hypot(f.tx, f.tz) || 1;
  out.x = x + (f.tx / h) * shift;
  out.z = z + (f.tz / h) * shift;
  return shift;
}

/** How far the terrain cut under a chasm reaches beyond the gap at each end, metres (the cut deepens over TUNING.track.build.bridgeRamp). */
export const JUMP_TERRAIN_MARGIN = 12;

/** The arc ranges the terrain is cut away under (a mandatory jump's chasm and its shoulders), for Terrain's `bridges`. */
export function jumpTerrainRanges(map: Pick<MapDefinition, "jumps" | "ramps">): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  for (const j of map.jumps ?? []) {
    const r = map.ramps?.[j.kicker];
    if (r) out.push({ from: r.distance - JUMP_TERRAIN_MARGIN, to: r.distance + j.gap + JUMP_TERRAIN_MARGIN });
  }
  return out;
}

/** The RampGap (track/rampFlight.ts) of each mandatory jump: no road at all for `gap` metres past the lip, barriers kept along the zone. */
export function jumpGaps(plans: readonly JumpPlan[]): {
  side: 1;
  inner: number;
  from: number;
  to: number;
  full: true;
  guard: [number, number];
}[] {
  return plans.map((p) => ({
    side: 1,
    inner: 0,
    from: p.lip,
    to: p.far,
    full: true,
    guard: [p.zone[0], p.zone[1]],
  }));
}
