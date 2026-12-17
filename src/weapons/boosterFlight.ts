// The homing missiles' booster: they leave the launcher at `speed`, after `delayS` the booster lights and they accelerate to
// `maxSpeed`, and at `rangeM` metres flown they are spent (no blast). Pure closed forms of the missile's age, so the sim and an
// online client's predicted shot (net/predictedFire.ts) fly the same curve. The Skyhammer has its own flight (skyFlight.ts).
import { TUNING } from "../config/tuning";

export interface BoosterFlight {
  /** Launch speed, m/s. */
  readonly speed: number;
  readonly boost: {
    /** s after the launch at which the booster lights. */
    readonly delayS: number;
    /** m/s^2 while it burns. */
    readonly accel: number;
    /** m/s it reaches and keeps. */
    readonly maxSpeed: number;
  };
  /** m flown along the path before the missile is spent. */
  readonly rangeM: number;
}

/** The flight of a projectile kind with a booster, null for the others (darts, chain, bolt, Skyhammer). */
export function boosterFlightOf(kind: string): BoosterFlight | null {
  if (kind === "missile") return TUNING.missile;
  if (kind === "tailgunner") return TUNING.weapons.tailgunner;
  if (kind === "hornet") return TUNING.weapons.hornet;
  return null;
}

/** Seconds the booster burns. */
function burnS(f: BoosterFlight): number {
  return Math.max(0, f.boost.maxSpeed - f.speed) / f.boost.accel;
}

/** Speed (m/s) `age` seconds after the launch. */
export function boosterSpeed(f: BoosterFlight, age: number): number {
  return f.speed + f.boost.accel * Math.min(burnS(f), Math.max(0, age - f.boost.delayS));
}

/** Metres flown `age` seconds after the launch (ignores the range). */
export function boosterDistance(f: BoosterFlight, age: number): number {
  const t = Math.max(0, age);
  const burning = Math.max(0, t - f.boost.delayS);
  const b = Math.min(burning, burnS(f));
  return f.speed * t + 0.5 * f.boost.accel * b * b + f.boost.accel * b * (burning - b);
}

/** Seconds a missile of this age needs for the next `dist` metres. */
export function boosterTimeFor(f: BoosterFlight, age: number, dist: number): number {
  let left = Math.max(0, dist);
  let t = 0;
  let v = boosterSpeed(f, age);
  const coast = Math.max(0, f.boost.delayS - age);
  if (left <= v * coast) return left / v;
  left -= v * coast;
  t += coast;
  const burn = Math.max(0, burnS(f) - Math.max(0, age - f.boost.delayS));
  const a = f.boost.accel;
  const burnDist = v * burn + 0.5 * a * burn * burn;
  if (left < burnDist) return t + (Math.sqrt(v * v + 2 * a * left) - v) / a;
  left -= burnDist;
  v += a * burn;
  return t + burn + left / v;
}
