// The flash of an explosion, pure (no Babylon): a white-hot pop of a few hundredths of a second that falls into the fireball's
// orange glow. One curve for the light on the surroundings (Particles on day maps, NightLights at night) and for the sprite
// at the blast (GunFx.blast), so both go off together. Presentation only.

/** Time constant of the pop (s). */
const POP_S = 0.07;
/** The fireball's light relative to the pop's. */
const GLOW = 0.28;

export interface BlastLight {
  /** 0..1 of the peak intensity. */
  k: number;
  r: number;
  g: number;
  b: number;
}

/** Seconds a blast of `scale` (1 = Seeker) lights its surroundings. */
export function blastLightLife(scale: number): number {
  return 0.4 + 0.3 * Math.min(2, Math.max(0.2, scale));
}

/** The light `age` s after the blast: full at once, then pop into glow, 0 from `life` on. Writes into `out`. */
export function blastLight(age: number, life: number, out: BlastLight): BlastLight {
  const a = Math.max(0, age);
  const pop = Math.exp(-((a / POP_S) ** 2));
  const left = Math.max(0, 1 - a / Math.max(1e-3, life));
  out.k = left <= 0 ? 0 : Math.max(pop, GLOW * left * left);
  // white-hot while the pop dominates, then the fire's orange
  out.r = 1;
  out.g = 0.55 + 0.37 * pop;
  out.b = 0.2 + 0.55 * pop;
  return out;
}

/** Scale of the light's strength: small blasts (Hornet, Darts) flash weakly, the Skyhammer stronger than any other. */
export function blastLightScale(scale: number): number {
  return Math.min(1.8, Math.max(0.2, scale));
}

/** Seconds the sprite at the blast is drawn. */
export const BLAST_SPRITE_S = 0.16;

/** Sprite opacity at age fraction k (0..1). */
export function blastSpriteAlpha(k: number): number {
  return k >= 1 || k < 0 ? 0 : (1 - k) ** 1.6;
}
