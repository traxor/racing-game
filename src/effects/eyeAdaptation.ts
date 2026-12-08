// eyeAdaptation: the exposure curve of a tunnel (docs/PLAN-v8-snow.md WP4). Pure (no Babylon): a smoothed value that
// follows the camera's tunnel depth (0 outside .. 1 deep inside) with a fast attack going in and a slow release coming
// out, and what the post-process makes of it. No luminance readback: it is a function of where the camera is.
//  - going in: the eye opens, exposure eases up ADAPT_STOPS stops over ~0.6 s (time constant IN_TAU)
//  - coming out: the eye is still open (it lags by OUT_TAU) so the daylight is overexposed for a moment: the exposure
//    stays up while the depth is already 0, and the glare (adapted minus actual) drives an extra bloom; it settles in ~0.8 s
/** Stops of exposure added when fully adapted to the dark. */
export const ADAPT_STOPS = 1;
/** Time constants (s) of the adaptation going into the dark and coming back out. */
export const IN_TAU = 0.2;
export const OUT_TAU = 0.4;
/** Bloom weight added per unit of glare. */
export const GLARE_BLOOM = 0.9;

export interface EyeState {
  /** Adapted darkness 0..1 (follows the depth with a lag). */
  adapted: number;
}

export const newEye = (): EyeState => ({ adapted: 0 });

/** Advances the state by `dt` seconds towards the camera's tunnel `depth`. */
export function stepEye(s: EyeState, depth: number, dt: number): void {
  const target = depth < 0 ? 0 : depth > 1 ? 1 : depth;
  const tau = target > s.adapted ? IN_TAU : OUT_TAU;
  s.adapted += (target - s.adapted) * (1 - Math.exp(-Math.max(0, dt) / tau));
}

/** Multiplier of the base exposure. */
export function eyeExposureScale(s: EyeState): number {
  return 2 ** (ADAPT_STOPS * s.adapted);
}

/** Extra bloom weight: the glare while the eye is still adapted to a darkness the camera has left. */
export function eyeGlare(s: EyeState, depth: number): number {
  return GLARE_BLOOM * Math.max(0, s.adapted - Math.max(0, Math.min(1, depth)));
}
