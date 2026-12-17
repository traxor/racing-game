// Pure maths of the light shafts (effects/LightShafts.ts): where the sun sprite's quad sits on the screen, the sprite's
// radial profile (the CPU twin of the sprite shader in SunGlare.ts) and whether anything is drawn at all. DOM-free and
// Babylon-free (plain numbers in, a reused object out: no allocation per frame).
//
// The sun sprite is a camera facing quad (parallel to the image plane, NOT to the sun ray) whose centre lies on the sun
// direction and whose half width subtends `quadAngle / 2` at its centre: half width = d * h with d = the quad's distance and
// h = tan(quadAngle * disc / 2). A pixel's view ray `fwd + right * ndc.x * tanX + up * ndc.y * tanY` meets that plane at
//   a = cf * tanX * (ndc.x - sunNdc.x) / h,   b = cf * tanY * (ndc.y - sunNdc.y) / h      (cf = dot(fwd, toward the sun))
// where (a, b) = 2 * (sprite uv - 0.5) is the sprite shader's own `(vUV - 0.5) * 2` (the distance cancels). So the shaders
// need only (kx, ky, sun u, sun v) = (2 cf tanX / h, 2 cf tanY / h, ...) and no matrices.
import type { SunScreenState } from "./sunGlareMath";

/** What Babylon's volumetric pass applies to the scene in its composite: scene * (1.5 - 0.4). The shafts texture is added on top. */
export const SHAFT_SCENE_GAIN = 1.5 - 0.4;
/** Babylon's per-tap gain on the occluder map (`texture * 0.4`): kept so the old `exposure` / `weight` numbers still read the same. */
export const SHAFT_TAP_GAIN = 0.4;

/** The sprite profile numbers (TUNING.graphics.sun.sprite, gains already scaled by the theme's disc scale). */
export interface SpriteProfile {
  coreRadius: number;
  limb: number;
  coronaTight: number;
  coronaWide: number;
  coreGain: number;
  coronaGain: number;
  coreWhite: number;
}

const smoothstep = (e0: number, e1: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/** tan of the quad's half angle (`quadAngle` radians, theme disc scale clamped to 0.3..2 as the sprite does). */
export function spriteHalfTan(quadAngle: number, discScale: number): number {
  return Math.tan((quadAngle * Math.min(Math.max(discScale, 0.3), 2)) / 2);
}

/** Scalars of the profile at normalised radius r (0 = centre, 1 = the quad's border): the core's and the corona's weight. */
export function spriteCore(r: number, p: SpriteProfile): number {
  return 1 - smoothstep(p.coreRadius - p.limb, p.coreRadius + p.limb, r);
}
export function spriteCorona(r: number, p: SpriteProfile): number {
  const win = 1 - smoothstep(0.55, 1.0, r);
  const rt = r / p.coronaTight;
  return (0.62 / (1 + rt * rt) + 0.38 * Math.exp(-r * p.coronaWide)) * win;
}

/** One colour channel of the sprite's radiance at radius r for the sun colour channel `sun` (the sprite fragment shader). */
export function spriteRadiance(r: number, p: SpriteProfile, sun: number): number {
  const coreCol = sun + (1 - sun) * p.coreWhite;
  return coreCol * (spriteCore(r, p) * p.coreGain) + sun * (spriteCorona(r, p) * p.coronaGain);
}

/** Uniform data of the mask shader: a = kx * (uv.x - u), b = ky * (uv.y - v). */
export interface ShaftMap {
  kx: number;
  ky: number;
  u: number;
  v: number;
}

export function newShaftMap(): ShaftMap {
  return { kx: 0, ky: 0, u: 0.5, v: 0.5 };
}

/**
 * Fills `out` from the projected sun. `halfTan` = spriteHalfTan(...), tanX / tanY the half field of view tangents of the
 * camera. A sun behind the camera (`facing` 0) gives kx = ky = 0 (the profile then reads r = 0 everywhere, so callers must
 * check `shaftsActive` first).
 */
export function shaftMap(out: ShaftMap, s: SunScreenState, tanX: number, tanY: number, halfTan: number): void {
  const k = halfTan > 1e-9 ? (2 * s.facing) / halfTan : 0;
  out.kx = k * tanX;
  out.ky = k * tanY;
  out.u = s.u;
  out.v = s.v;
}

/** (a, b) = 2 * (sprite uv - 0.5) of the pixel at screen uv (px, py): what the mask shader computes. */
export function spriteAB(out: { a: number; b: number }, m: ShaftMap, px: number, py: number): void {
  out.a = m.kx * (px - m.u);
  out.b = m.ky * (py - m.v);
}

/**
 * Geometric reference of the same mapping: intersect the view ray `d` with the plane perpendicular to `fwd` through the
 * point `toward * dist` and read the offset in `right` / `up` over the quad's half width. Plain arrays of 3 numbers; `toward`
 * unit. Returns the sprite uv (0.5, 0.5 at the sun, 0 / 1 at the border). Does not depend on `dist`.
 */
export function rayToSpriteUv(
  out: { u: number; v: number },
  d: readonly number[],
  fwd: readonly number[],
  right: readonly number[],
  up: readonly number[],
  toward: readonly number[],
  halfTan: number,
  dist = 1000,
): void {
  const dot = (a: readonly number[], b: readonly number[]): number => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
  const cf = dot(toward, fwd);
  const t = (cf * dist) / dot(d, fwd);
  const hx = d[0]! * t - toward[0]! * dist;
  const hy = d[1]! * t - toward[1]! * dist;
  const hz = d[2]! * t - toward[2]! * dist;
  const half = dist * halfTan;
  out.u = 0.5 + (0.5 * (hx * right[0]! + hy * right[1]! + hz * right[2]!)) / half;
  out.v = 0.5 + (0.5 * (hx * up[0]! + hy * up[1]! + hz * up[2]!)) / half;
}

/**
 * Does any lit part of the sprite reach the screen? The profile is exactly 0 at and beyond a = b radius 1, so this is the
 * test "the ellipse (a, b) < 1 touches the screen rectangle" in the sun's ndc space. False with the sun behind or beside
 * the camera (`facing` 0), for non-finite input and for a degenerate lens. Continuous in the sun's position: the shafts fade out
 * with the profile while the quad slides off, so nothing pops.
 */
export function shaftsActive(s: SunScreenState, tanX: number, tanY: number, halfTan: number): boolean {
  if (!(s.facing > 0) || !(tanX > 1e-5) || !(tanY > 1e-5) || !(halfTan > 1e-9)) return false;
  const nx = s.u * 2 - 1;
  const ny = s.v * 2 - 1;
  if (!Number.isFinite(nx) || !Number.isFinite(ny)) return false;
  // distance (ndc) from the sun to the screen rectangle [-1, 1]^2, in sprite units
  const dx = Math.max(Math.abs(nx) - 1, 0) * ((s.facing * tanX) / halfTan);
  const dy = Math.max(Math.abs(ny) - 1, 0) * ((s.facing * tanY) / halfTan);
  return dx * dx + dy * dy < 1;
}
