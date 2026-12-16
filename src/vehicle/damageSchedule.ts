// When and how the race cars redraw their body damage (v35 WP3 stage B, docs/PLAN-v35-car-damage.md "Rendering"). Pure (no
// Babylon, no DOM): the choice is a function of the numbers it is given, so the unit suite can play it through.
//
// A damage update rewrites two vertex buffers per mesh of one car (about 0.4 ms on a desktop), so it is sliced
// (DAMAGE_STEP_MS) and never happens for more than ONE car at a time: the viewed car first, then the nearest one that shows something else than it should. A car beyond
// NEAR_M waits until it is nearer (a distant car is a few pixels), unless it was repaired. Repair, respawn and the off switch all go through the same
// rule: they only change what a car is supposed to show.
import type { CarDamageQuality } from "../app/GraphicsConfig";
import { BODY_ZONE_COUNT, packLevels, unpackLevels, wreckLevels } from "./bodyDamage";
import type { DamageMode } from "./carBody/damageBuild";

/** Cars farther than this (m) from the viewed car are not redrawn until they come nearer. */
export const DAMAGE_NEAR_M = 60;

/**
 * ms of redraw work per frame (Car.stepBody), by geometry: a redraw is spread over 1 to about 6 frames. The plain geometry runs on slow
 * devices (phones), where a bigger slice keeps the body from lagging far behind the hit.
 */
export const DAMAGE_STEP_MS = { dense: 0.6, base: 1.5 } as const;

/** The geometry a race car is built with: the setting, and always the plain mesh on a touch device (WP0: the added vertices miss the budget on a slowed CPU). */
export function damageModeOf(setting: CarDamageQuality, touch: boolean): "off" | DamageMode {
  if (setting === "off") return "off";
  if (touch || setting === "low") return "base";
  return "dense";
}

/** One car as the scheduler sees it. `wanted` and `drawn` are packed body levels (bodyDamage.ts); `drawn` is what the mesh shows now. */
export interface DamageCandidate {
  wanted: number;
  drawn: number;
  /** squared distance to the viewed car (m^2) */
  distSq: number;
  isView: boolean;
}

export function newCandidate(): DamageCandidate {
  return { wanted: 0, drawn: 0, distSq: 0, isView: false };
}

/**
 * The index of the one car to redraw this frame, or -1. Only a car whose drawn levels differ from the wanted ones
 * counts. The viewed car wins at any distance; else the nearest within `nearM`. A car that must look whole again (repair kit,
 * respawn) counts at any distance: it is the cheapest redraw, and a wreck driving along far ahead would look wrong. Allocation
 * free; the first of two equally near cars wins (the list order is fixed, so the pick is stable).
 */
export function pickDamageUpdate(
  cars: readonly DamageCandidate[],
  count: number,
  nearM: number = DAMAGE_NEAR_M,
): number {
  const near = nearM * nearM;
  let best = -1;
  let bestD = Infinity;
  for (let i = 0; i < count; i++) {
    const c = cars[i]!;
    if (c.wanted === c.drawn) continue;
    if (c.isView) return i;
    if ((c.distSq <= near || c.wanted === 0) && c.distSq < bestD) {
      bestD = c.distSq;
      best = i;
    }
  }
  return best;
}

/** What a car must show with the setting on (`wanted`) or off (the undamaged car). */
export function wantedBits(setting: CarDamageQuality, bits: number, wrecked: boolean): number {
  if (setting === "off") return 0;
  return wrecked ? wreckBits(bits) : bits;
}

const scratchA: number[] = new Array<number>(BODY_ZONE_COUNT).fill(0);
const scratchB: number[] = new Array<number>(BODY_ZONE_COUNT).fill(0);

/** The packed levels a wreck shows for packed levels `bits` (bodyDamage.ts wreckLevels). Allocation free. */
export function wreckBits(bits: number): number {
  return packLevels(wreckLevels(unpackLevels(bits, scratchA), scratchB));
}
