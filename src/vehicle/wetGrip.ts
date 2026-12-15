// Wet-road grip maths (v31 WP5, docs/PLAN-v31-maps.md section 5), pure. A wheel on wet asphalt keeps `gripFactor` of its
// lateral grip and `tractionFactor` of its drive / brake force (scaled by the wheel's wetness 0..1). In a puddle the grip
// is the puddle's below `aquaplaneKmh`; above it the tyres float: the lateral grip falls toward `aquaplaneGrip` of itself
// and the drive / brake force toward `aquaplaneTraction` over `aquaplaneSpanKmh`. The curve is a pure function of the speed,
// so the car recovers its grip as it slows (and the prediction needs no extra state).
export interface WetNumbers {
  gripFactor: number;
  tractionFactor: number;
  driftAngleScale: number;
  driftScrubScale: number;
  puddleGripFactor: number;
  aquaplaneKmh: number;
  aquaplaneSpanKmh: number;
  aquaplaneGrip: number;
  aquaplaneTraction: number;
  floor: number;
}

const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);

/** 0..1: how far the tyres float at `kmh` (smoothstep from aquaplaneKmh over aquaplaneSpanKmh). */
export function aquaplaneAmount(wet: WetNumbers, kmh: number): number {
  const t = clamp01((kmh - wet.aquaplaneKmh) / Math.max(1e-6, wet.aquaplaneSpanKmh));
  return t * t * (3 - 2 * t);
}

/** Wetness of a wheel 0..1 by its surface and the world's wetness: a puddle or a wet range is fully wet, asphalt takes the
 *  rain's wetness, ice and off-road none. */
export function wheelWetness(surface: string, worldWetness: number): number {
  if (surface === "puddle" || surface === "wet") return 1;
  if (surface === "asphalt") return worldWetness;
  return 0;
}

/** Lateral grip / mu multiplier of one wet wheel (`wetness` 0..1; `puddle` in a puddle range), never below the floor. */
export function wetWheelGrip(wet: WetNumbers, wetness: number, puddle: boolean, kmh: number): number {
  const base = 1 + ((puddle ? wet.puddleGripFactor : wet.gripFactor) - 1) * clamp01(wetness);
  const g = puddle ? base * (1 - (1 - wet.aquaplaneGrip) * aquaplaneAmount(wet, kmh)) : base;
  return Math.max(wet.floor, g);
}

/** Drive / brake force multiplier of one wet wheel. */
export function wetWheelTraction(wet: WetNumbers, wetness: number, puddle: boolean, kmh: number): number {
  const base = 1 + (wet.tractionFactor - 1) * clamp01(wetness);
  const t = puddle ? base * (1 - (1 - wet.aquaplaneTraction) * aquaplaneAmount(wet, kmh)) : base;
  return Math.max(wet.floor, t);
}

/** A per-surface scale blended by the share of grounded wheels that are wet: 1 at frac 0, `scale` at frac 1. */
export function wetBlend(scale: number, frac: number): number {
  return 1 + (scale - 1) * frac;
}
