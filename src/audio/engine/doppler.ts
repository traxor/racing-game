// Doppler for engine voices (Web Audio panners have none). Pure maths, so unit checks can run it in Node.
import { clamp } from "../dsp";

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export const SPEED_OF_SOUND = 343;
export const MAX_DOPPLER = 0.25;

/** Doppler ratio (observed / emitted frequency), clamped to +-25%, for a source and listener in motion (m, m/s). */
export function dopplerRatio(src: Vec3, srcVel: Vec3, lis: Vec3, lisVel: Vec3): number {
  const dx = lis.x - src.x;
  const dy = lis.y - src.y;
  const dz = lis.z - src.z;
  // softened distance: the direction flips smoothly as a car passes close by instead of in one frame
  const d = Math.sqrt(dx * dx + dy * dy + dz * dz + 16);
  const ux = dx / d;
  const uy = dy / d;
  const uz = dz / d;
  const vs = srcVel.x * ux + srcVel.y * uy + srcVel.z * uz; // source speed toward the listener
  const vl = lisVel.x * ux + lisVel.y * uy + lisVel.z * uz; // listener speed along the same direction (away from the source)
  return clamp((SPEED_OF_SOUND - vl) / (SPEED_OF_SOUND - vs), 1 - MAX_DOPPLER, 1 + MAX_DOPPLER);
}
