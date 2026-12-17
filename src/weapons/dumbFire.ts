// Dumb fire (v27): a homing missile with no target (never locked, or the lock was cleared by Flares / smoke) flies straight
// along its launch heading and only its height follows the terrain. Pure maths shared by HomingMissile and the unit checks.
// Also the terrain floor every homing missile keeps, locked or not (terrainFloorSlope).
import { TUNING } from "../config/tuning";

/**
 * Vertical component of the wanted direction while unlocked (per unit of the horizontal heading): hold `flyHeight` above the
 * ground. The descent is capped (a bridge edge or a crest edge does not make it dive into the valley), the climb too.
 */
export function holdHeightY(y: number, groundY: number, flyHeight: number): number {
  const D = TUNING.missile.dumbFire;
  const want = (groundY + flyHeight - y) * D.gain;
  return want < -D.maxDescent ? -D.maxDescent : want > D.maxClimb ? D.maxClimb : want;
}

/** Launch `dir.y` from the owner's nose pitch (`forwardY`; `sign` -1 when launched backward), clamped to +-maxPitch. */
export function launchPitchY(forwardY: number, sign: 1 | -1): number {
  const m = TUNING.missile.dumbFire.maxPitchY;
  const y = forwardY * sign;
  return y < -m ? -m : y > m ? m : y;
}

/** Look-ahead distances (m, along the horizontal heading) of the terrain floor: ~0.04 / 0.08 / 0.16 s at the Seeker's launch speed. */
export const FLOOR_LOOK_M: readonly number[] = [3, 7, 14];

/** The look-ahead distances at `speed` m/s: the same times as at the Seeker's launch speed, never shorter than FLOOR_LOOK_M. */
export function floorLookAt(speed: number, out: number[]): void {
  const k = Math.max(1, speed / TUNING.missile.speed);
  for (let i = 0; i < FLOOR_LOOK_M.length; i++) out[i] = FLOOR_LOOK_M[i]! * k;
}

/**
 * The least vertical slope (dir.y per unit of horizontal heading) that keeps a missile at `y` at least `clearance` above the
 * ground at each look-ahead point (`groundAhead[i]` at `look[i]` metres ahead). A locked missile flies a straight line at its
 * target, which on a crest or into a rising road runs through the ground; this floor lifts it over (-Infinity when no sample).
 */
export function terrainFloorSlope(
  y: number,
  groundAhead: readonly number[],
  look: readonly number[],
  n: number,
  clearance: number,
): number {
  let need = -Infinity;
  for (let i = 0; i < n; i++) {
    const s = (groundAhead[i]! + clearance - y) / look[i]!;
    if (s > need) need = s;
  }
  return need;
}
