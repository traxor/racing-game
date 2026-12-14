// Pure maths of the sun glare (effects/SunGlare.ts): where the sun is on the screen, how strongly the glare shows, and
// where the lens ghosts sit. DOM-free and Babylon-free (plain numbers in, a reused state object out: no allocation per frame).
//
// Conventions are the Atmosphere's: a view ray is `fwd + right * ndc.x * tanX + up * ndc.y * tanY`, uv = ndc * 0.5 + 0.5.

/** What the CPU hands the glare shader each frame. */
export interface SunScreenState {
  /** Sun position in screen uv (may lie outside 0..1). */
  u: number;
  v: number;
  /** dot(camera forward, direction to the sun), clamped to 0..1 (0 = sun behind or beside the camera). */
  facing: number;
  /** 0..1: the sun is on or near the screen. Ghosts and the veil use it; 0 = the whole pass can be skipped. */
  fade: number;
  /** 0..1: the sun disc itself is on the screen (halo, starburst, streak fade out as it leaves). */
  core: number;
}

export function newSunScreenState(): SunScreenState {
  return { u: 0.5, v: 0.5, facing: 0, fade: 0, core: 0 };
}

/** Largest |ndc| (screen edge = 1) at which the sun still gives ghosts / veil: 0 at and beyond `SUN_FADE_END`. */
export const SUN_FADE_START = 1.0;
export const SUN_FADE_END = 1.7;
/** The disc's own glare is gone a little sooner. */
export const SUN_CORE_END = 1.25;

const smooth01 = (x: number): number => {
  const t = x < 0 ? 0 : x > 1 ? 1 : x;
  return t * t * (3 - 2 * t);
};

/**
 * Projects the sun direction (unit, pointing from the camera to the sun) with the camera basis and the tan of its half
 * fields of view. Behind the camera, or for non-finite input: facing 0, fade 0, uv centred.
 */
export function projectSun(
  out: SunScreenState,
  fwdX: number,
  fwdY: number,
  fwdZ: number,
  rightX: number,
  rightY: number,
  rightZ: number,
  upX: number,
  upY: number,
  upZ: number,
  sx: number,
  sy: number,
  sz: number,
  tanX: number,
  tanY: number,
): void {
  out.u = 0.5;
  out.v = 0.5;
  out.facing = 0;
  out.fade = 0;
  out.core = 0;
  const cf = sx * fwdX + sy * fwdY + sz * fwdZ;
  if (!(cf > 0.02) || !(tanX > 1e-5) || !(tanY > 1e-5)) return; // behind the camera (or NaN / degenerate lens)
  const ndcX = (sx * rightX + sy * rightY + sz * rightZ) / (cf * tanX);
  const ndcY = (sx * upX + sy * upY + sz * upZ) / (cf * tanY);
  if (!Number.isFinite(ndcX) || !Number.isFinite(ndcY)) return;
  out.u = ndcX * 0.5 + 0.5;
  out.v = ndcY * 0.5 + 0.5;
  out.facing = cf > 1 ? 1 : cf;
  const m = Math.max(Math.abs(ndcX), Math.abs(ndcY));
  out.fade = 1 - smooth01((m - SUN_FADE_START) / (SUN_FADE_END - SUN_FADE_START));
  out.core = 1 - smooth01((m - SUN_FADE_START) / (SUN_CORE_END - SUN_FADE_START));
}

/** Uniform wash over the frame: strength * facing^power, scaled by the on-screen fade. */
export function veilAmount(s: SunScreenState, strength: number, power: number): number {
  return strength * Math.pow(s.facing, power) * s.fade;
}

/** Share (0..1) of the exposure dip while looking into the sun (CPU only: the GPU's visibility is not read back). */
export function exposureDipAmount(s: SunScreenState, power: number): number {
  return Math.pow(s.facing, power) * s.core;
}

/** Positions along the line sun -> screen centre (1 = the centre, > 1 beyond it). */
export const GHOST_STEPS: readonly number[] = [0.45, 0.8, 1.25, 1.7, 2.3];
/** Ghost sizes (uv height units). */
export const GHOST_SIZES: readonly number[] = [0.03, 0.07, 0.045, 0.1, 0.06];
/** Relative brightness per ghost. */
export const GHOST_WEIGHTS: readonly number[] = [0.7, 0.5, 0.8, 0.35, 0.45];
export const GHOST_COUNT = GHOST_STEPS.length;

/**
 * Fills `out` with GHOST_COUNT * 4 numbers (x, y, size, intensity) per ghost: positions on the line through the sun and
 * the screen centre; the intensity falls with the distance from the sun (the farthest are faint) and is scaled by the
 * state's fade.
 */
export function layoutGhosts(out: number[], s: SunScreenState, strength: number): void {
  const dx = 0.5 - s.u;
  const dy = 0.5 - s.v;
  for (let i = 0; i < GHOST_COUNT; i++) {
    const k = GHOST_STEPS[i]!;
    const o = i * 4;
    out[o] = s.u + dx * k;
    out[o + 1] = s.v + dy * k;
    out[o + 2] = GHOST_SIZES[i]!;
    out[o + 3] = strength * GHOST_WEIGHTS[i]! * s.fade;
  }
}
