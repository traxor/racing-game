// Pure decisions of the per-race audio view (RaceAudio): which cars get an engine voice, how loud the tyres and the wind
// are, which rolling surface plays, how an impact is classified. DOM-free and Babylon-free (unit-tested in Node).
import type { SfxCueId } from "./sfx/cues";

export const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);
const smooth = (a: number, b: number, x: number): number => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

// ------------------------------------------------------------------ nearest engines

export interface EngineCandidate {
  id: number;
  /** Squared distance to the listener, m^2. */
  d2: number;
}

/** Engines for other cars: at most this many run at once. */
export const MAX_OTHER_ENGINES = 3;
/** Beyond this a car is not worth a voice (it would be 30 dB down). */
export const ENGINE_MAX_DISTANCE_M = 230;
/** A newcomer replaces the farthest running engine only when it is this much closer (factor) or this many metres closer. */
export const SWAP_FACTOR = 0.8;
export const SWAP_METRES = 15;

/**
 * Chooses the cars with an engine voice from the previous choice and the current distances, with hysteresis: a running
 * voice stays unless a candidate is clearly closer than the farthest running one (SWAP_FACTOR or SWAP_METRES), or the
 * car is out of range. Returns the new set of ids (`running` is not modified).
 */
export function chooseEngines(running: readonly number[], candidates: readonly EngineCandidate[], max = MAX_OTHER_ENGINES): number[] {
  const byId = new Map<number, number>();
  for (const c of candidates) byId.set(c.id, c.d2);
  const maxD2 = ENGINE_MAX_DISTANCE_M * ENGINE_MAX_DISTANCE_M;
  const set: number[] = running.filter((id) => (byId.get(id) ?? Infinity) <= maxD2);
  const sorted = candidates.filter((c) => c.d2 <= maxD2 && !set.includes(c.id)).sort((a, b) => a.d2 - b.d2);
  for (const c of sorted) {
    if (set.length < max) {
      set.push(c.id);
      continue;
    }
    let far = 0;
    for (let i = 1; i < set.length; i++) if ((byId.get(set[i]!) ?? Infinity) > (byId.get(set[far]!) ?? Infinity)) far = i;
    const farD = Math.sqrt(byId.get(set[far]!) ?? Infinity);
    const newD = Math.sqrt(c.d2);
    if (newD < farD * SWAP_FACTOR || newD < farD - SWAP_METRES) set[far] = c.id;
    else break; // sorted: later candidates are farther still
  }
  return set;
}

// ------------------------------------------------------------------ tyres, surface, wind

export interface TyreInput {
  /** Speed along the ground, m/s. */
  speed: number;
  /** Sideways speed of the car body, m/s (|lateral slip velocity|). */
  lateral: number;
  forward: number;
  throttle: number;
  braking: boolean;
  drifting: boolean;
  /** Share of grounded wheels (0..1) and of those on the terrain instead of the road (0..1). */
  groundedShare: number;
  offRoadShare: number;
}

/**
 * Squeal and scrub levels 0..1. Squeal: lateral slip speed (a cornering limit slide or a drift), hard braking at speed
 * and a launch spinning the wheels; much quieter off the road. Scrub: the lower, gentler tyre noise of cornering.
 */
export function tyreLevels(t: TyreInput): { squeal: number; scrub: number } {
  if (t.groundedShare <= 0) return { squeal: 0, scrub: 0 };
  const lat = smooth(2.2, 7.5, Math.abs(t.lateral));
  const drift = t.drifting ? 0.9 * smooth(6, 20, t.speed) : 0;
  const brake = t.braking && t.forward > 12 ? 0.4 * smooth(12, 40, t.forward) : 0;
  const launch = t.throttle > 0.85 && t.forward > 0.5 && t.forward < 9 ? 0.45 * (1 - t.forward / 9) : 0;
  const road = 1 - 0.8 * clamp01(t.offRoadShare);
  const squeal = clamp01(Math.max(lat, drift, brake, launch)) * road * clamp01(t.groundedShare * 1.4);
  const scrub = smooth(0.8, 4.5, Math.abs(t.lateral)) * (1 - 0.7 * squeal) * clamp01(t.groundedShare * 1.4) * (0.4 + 0.6 * road);
  return { squeal, scrub };
}

export type RollCue = "rollAsphalt" | "rollGravel" | "rollGrass" | "rollConcrete";
export const ROLL_CUES: readonly RollCue[] = ["rollAsphalt", "rollGravel", "rollGrass", "rollConcrete"];
export type TerrainSurface = "forest" | "canyon" | "grassland" | "city" | "alpine";

/** Levels of the four rolling loops: the road is asphalt, the terrain next to it depends on the map's surface. */
export function rollLevels(speed: number, groundedShare: number, offRoadShare: number, terrain: TerrainSurface): Record<RollCue, number> {
  const out: Record<RollCue, number> = { rollAsphalt: 0, rollGravel: 0, rollGrass: 0, rollConcrete: 0 };
  const v = Math.pow(clamp01(speed / 28), 0.7) * clamp01(groundedShare * 1.3);
  const off = clamp01(offRoadShare);
  out.rollAsphalt = v * (1 - off);
  const cue: RollCue = terrain === "canyon" ? "rollGravel" : terrain === "city" ? "rollConcrete" : "rollGrass";
  out[cue] += v * off;
  return out;
}

/** Wind level 0..1.4 from speed (km/h), stronger in the air. */
export function windLevel(speedKmh: number, airborne: boolean): number {
  const v = Math.pow(clamp01(speedKmh / 230), 1.6);
  return v * (airborne ? 1.4 : 1);
}

// ------------------------------------------------------------------ impacts and landings

export type ImpactCue = "impactSmall" | "impactMedium" | "impactHeavy";
/** Crash size (m/s) to a cue: small below 6, medium below 11, heavy above. */
export function impactCue(dv: number): ImpactCue {
  return dv < 6 ? "impactSmall" : dv < 11 ? "impactMedium" : "impactHeavy";
}
export const GLASS_DV = 11;
/** Crash size above which a window may actually shatter (rarely: see RaceAudio.crash). */
export const SHATTER_DV = 20;
/** Gain of an impact cue by crash size (louder with dv inside a class). */
export function impactGain(dv: number): number {
  return 0.75 + 0.25 * clamp01((dv - 2.5) / 12);
}
/** Landing after air: downward speed at touchdown to a cue (null below the threshold). */
export function landingCue(vy: number): "landingLight" | "landingHeavy" | null {
  return vy >= 7 ? "landingHeavy" : vy >= 2.5 ? "landingLight" : null;
}

// ------------------------------------------------------------------ explosions

export type ExplosionSize = "small" | "medium" | "big";
/** fxScale: small < 0.6 <= medium < 1.3 <= big. */
export function explosionSize(scale: number): ExplosionSize {
  return scale < 0.6 ? "small" : scale < 1.3 ? "medium" : "big";
}
export const EXPLOSION_FAR_M = 250;
export function explosionCue(scale: number, distance: number): SfxCueId {
  const far = distance > EXPLOSION_FAR_M;
  switch (explosionSize(scale)) {
    case "small": return far ? "explosionSmallFar" : "explosionSmall";
    case "medium": return far ? "explosionMediumFar" : "explosionMedium";
    case "big": return far ? "explosionBigFar" : "explosionBig";
  }
}

// ------------------------------------------------------------------ race flow

/** Reveal sting of a freshly picked item: defensive or offensive (the roll's classification). */
export function revealCue(itemId: string, defensive: readonly string[]): "revealDefensive" | "revealOffensive" {
  return defensive.includes(itemId) ? "revealDefensive" : "revealOffensive";
}

/** Loop slot decision: a continuous sound exists while its level is audible and ends after `QUIET_S` below the floor. */
export const LOOP_FLOOR = 0.012;
export const LOOP_QUIET_S = 0.35;
