// Dumb fire (v27): a homing missile with no target (never locked, or the lock was cleared by Flares / smoke) flies straight
// along its launch heading and only its height follows the terrain. Pure maths shared by HomingMissile and the unit checks.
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
