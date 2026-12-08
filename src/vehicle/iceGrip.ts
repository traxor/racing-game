// Ice grip maths (docs/PLAN-v8-snow.md WP1), pure. A wheel on the ice lane multiplies ice x oil x the missile knock slide
// and clamps at `floor`: oil on ice is very bad but the car stays steerable (and can still brake a little).
export interface IceNumbers {
  gripFactor: number;
  tractionFactor: number;
  floor: number;
}

/** Lateral grip / mu multiplier of one ice wheel: ice x oil `gripMul` x `knock`, never below the floor. */
export function iceWheelGrip(ice: IceNumbers, gripMul: number, knock: number): number {
  return Math.max(ice.floor, ice.gripFactor * gripMul * knock);
}

/** Drive / brake force multiplier of one ice wheel: traction x oil `gripMul`, never below the floor. */
export function iceWheelTraction(ice: IceNumbers, gripMul: number): number {
  return Math.max(ice.floor, ice.tractionFactor * gripMul);
}

/** A per-surface scale blended by the share of grounded wheels on ice: 1 at frac 0, `scale` at frac 1. */
export function iceBlend(scale: number, frac: number): number {
  return 1 + (scale - 1) * frac;
}
