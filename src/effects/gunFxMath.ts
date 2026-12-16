// Gatling impact maths (presentation only, pure: no Babylon, no DOM, no sim RNG). GunFx feeds it its own random numbers.
// Ground ricochets: a sparks cone around the incoming ray mirrored about the ground; cooling colour; dust puff curves.

/** Minimum elevation of a ricochet direction (sine of the angle over the ground), bigger than the spread: it always flies up. */
export const MIN_BOUNCE_Y = 0.42;
/** Half angle (rad) of the cone the ricochet sparks scatter in. */
export const GROUND_SPREAD = 0.32;
/** Half angle (rad) of the metal sparks cone on a car (around the way back along the shot, lifted). */
export const CAR_SPREAD = 0.9;
export const SPARK_SPEED_MIN = 15;
export const SPARK_SPEED_MAX = 35;
/** Seconds of travel a spark streak is drawn over. */
export const STREAK_TIME = 0.03;
export const PUFF_START = 0.25;
export const PUFF_END = 0.9;
export const PUFF_ALPHA = 0.35;

export type Vec3 = [number, number, number];

/** The ricochet axis: the incoming ray mirrored about the ground (normal up), lifted to at least MIN_BOUNCE_Y, unit length.
 *  A zero-length / vertical incoming ray gives straight up (never NaN). */
export function reflectDir(dx: number, dy: number, dz: number, out: Vec3): Vec3 {
  let l = Math.hypot(dx, dy, dz);
  if (!(l > 1e-9)) {
    out[0] = 0;
    out[1] = 1;
    out[2] = 0;
    return out;
  }
  dx /= l;
  dy /= l;
  dz /= l;
  let ry = Math.abs(dy); // mirror about the ground: a ray going up is treated the same (a scenery hit)
  let rx = dx;
  let rz = dz;
  const h = Math.hypot(rx, rz);
  if (ry < MIN_BOUNCE_Y) {
    // keep the horizontal heading, lift the elevation to the minimum
    ry = MIN_BOUNCE_Y;
    const k = h > 1e-9 ? Math.sqrt(1 - ry * ry) / h : 0;
    rx *= k;
    rz *= k;
  } else {
    const k = h > 1e-9 ? Math.sqrt(Math.max(0, 1 - ry * ry)) / h : 0;
    rx *= k;
    rz *= k;
  }
  l = Math.hypot(rx, ry, rz);
  out[0] = rx / l;
  out[1] = ry / l;
  out[2] = rz / l;
  return out;
}

/** A unit direction inside the cone of half angle `spread` around the unit axis `a`; u, v in [0, 1) pick it (u: how far
 *  from the axis, v: which way round). */
export function coneDir(ax: number, ay: number, az: number, spread: number, u: number, v: number, out: Vec3): Vec3 {
  // basis: any vector not parallel to the axis
  let tx = 0;
  let ty = 1;
  const tz = 0;
  if (Math.abs(ay) > 0.9) {
    tx = 1;
    ty = 0;
  }
  let bx = ty * az - tz * ay;
  let by = tz * ax - tx * az;
  let bz = tx * ay - ty * ax;
  const bl = Math.hypot(bx, by, bz) || 1;
  bx /= bl;
  by /= bl;
  bz /= bl;
  const cx = ay * bz - az * by;
  const cy = az * bx - ax * bz;
  const cz = ax * by - ay * bx;
  const th = spread * Math.sqrt(u);
  const ph = v * Math.PI * 2;
  const s = Math.sin(th);
  const c = Math.cos(th);
  const sx = Math.cos(ph) * s;
  const sy = Math.sin(ph) * s;
  const x = ax * c + bx * sx + cx * sy;
  const y = ay * c + by * sx + cy * sy;
  const z = az * c + bz * sx + cz * sy;
  const l = Math.hypot(x, y, z) || 1;
  out[0] = x / l;
  out[1] = y / l;
  out[2] = z / l;
  return out;
}

/** Spark speed in m/s for a random number in [0, 1). */
export function sparkSpeed(u: number): number {
  return SPARK_SPEED_MIN + (SPARK_SPEED_MAX - SPARK_SPEED_MIN) * u;
}

/** Drawn streak length (m) of a spark flying at `speed`. */
export function streakLength(speed: number): number {
  return Math.max(0.08, speed * STREAK_TIME);
}

/** Spark colour over its life t in [0, 1]: white-yellow cooling to orange then dull red, HDR (above 1 while hot). `heat`
 *  scales the hot end (a car's metal sparks are hotter). Monotonic: no channel ever rises with t. */
export function sparkColor(t: number, heat: number, out: Vec3): Vec3 {
  const k = t < 0 ? 0 : t > 1 ? 1 : t;
  out[0] = (2.6 - 1.0 * k) * heat;
  out[1] = (2.1 - 1.75 * k) * heat;
  out[2] = (1.2 - 1.1 * k) * heat;
  return out;
}

/** Spark opacity over life: full for the first part, then gone at the end. */
export function sparkAlpha(t: number): number {
  const k = t < 0 ? 0 : t > 1 ? 1 : t;
  return 1 - k * k;
}

/** Dust puff diameter (m) over life t. */
export function puffSize(t: number): number {
  const k = t < 0 ? 0 : t > 1 ? 1 : t;
  return PUFF_START + (PUFF_END - PUFF_START) * Math.sqrt(k);
}

/** Dust puff opacity over life t: a quick fade in, then down to 0 at the end. */
export function puffAlpha(t: number): number {
  if (t >= 1 || t < 0) return 0;
  const fin = Math.min(1, t / 0.08);
  return PUFF_ALPHA * fin * (1 - t) * (1 - t);
}

/** Impact flash opacity over life t (bright, then gone). */
export function flashAlpha(t: number): number {
  if (t >= 1 || t < 0) return 0;
  return (1 - t) * (1 - t);
}

// ---------------------------------------------------------------- muzzle flash (presentation only)

/** Seconds a round's flash pulse is lit: 1-2 frames at 60 fps, and it is drawn on at least one frame at any frame rate. */
export const MUZZLE_LIFE_S = 0.028;
/** Live pulses at most (8 guns at 20 rounds/s need about 8 to 16 at 60 fps, 2 frames each). */
export const MUZZLE_PULSES = 64;
export const MUZZLE_PETALS_MAX = 4;

/** The gun's flash is meant to show: a gatling on the roof, a car that is not wrecked, a round lit. One rule for the sprites and the night light. */
export function gunFlashActive(roofId: string | null | undefined, wrecked: boolean, flash: number): boolean {
  return roofId === "gatling" && !wrecked && flash > 0;
}

/** One pulse's random shape: size, roll and length of the parts differ from round to round. */
export class PulseShape {
  coreSize = 0;
  haloSize = 0;
  tongueLen = 0;
  tongueW = 0;
  bright = 1;
  petals = 0;
  readonly roll = new Float32Array(MUZZLE_PETALS_MAX);
  readonly tilt = new Float32Array(MUZZLE_PETALS_MAX);
  readonly len = new Float32Array(MUZZLE_PETALS_MAX);
  readonly wid = new Float32Array(MUZZLE_PETALS_MAX);
}

/** Rolls a pulse: `rnd()` gives numbers in [0, 1). A white-hot core, a tapered forward tongue, 2-4 uneven side jets. */
export function rollPulse(rnd: () => number, out: PulseShape): PulseShape {
  out.coreSize = 0.2 + rnd() * 0.14;
  out.haloSize = 0.5 + rnd() * 0.3;
  out.tongueLen = 0.55 + rnd() * 0.5;
  out.tongueW = 0.12 + rnd() * 0.08;
  out.bright = 0.75 + rnd() * 0.5;
  out.petals = 2 + Math.floor(rnd() * 3);
  const base = rnd() * Math.PI * 2;
  for (let i = 0; i < MUZZLE_PETALS_MAX; i++) {
    out.roll[i] = base + (i / out.petals) * Math.PI * 2 + (rnd() - 0.5) * 0.9;
    out.tilt[i] = 0.5 + rnd() * 0.55;
    out.len[i] = 0.22 + rnd() * 0.3;
    out.wid[i] = 0.07 + rnd() * 0.05;
  }
  return out;
}

/** Pulse opacity at age fraction k: bright at once, nearly gone by the second frame. */
export function pulseAlpha(k: number): number {
  if (k >= 1 || k < 0) return 0;
  return Math.pow(1 - k, 1.6);
}

/** Pulse colour over its life (HDR): white-yellow to orange. No channel rises with k. */
export function pulseColour(k: number, out: Vec3): Vec3 {
  const t = k < 0 ? 0 : k > 1 ? 1 : k;
  out[0] = 3.6 - 0.8 * t;
  out[1] = 3.0 - 1.7 * t;
  out[2] = 1.9 - 1.7 * t;
  return out;
}

/** Frames of a pulse that are drawn at frame time `dt` (one at least: a pulse is drawn before it ages). */
export function pulseFrames(dt: number): number {
  return Math.max(1, Math.ceil(MUZZLE_LIFE_S / Math.max(dt, 1e-4)));
}

/** Seconds of sustained fire a gun has accumulated (rises while firing, falls twice as fast after). */
export function gunHeatStep(h: number, firing: boolean, dt: number): number {
  return firing ? Math.min(4, h + dt) : Math.max(0, h - 2 * dt);
}

/** Smoke wisps per second from the barrels for the accumulated fire time: none for a short burst, a few in a long one. */
export function wispRate(h: number): number {
  if (h < 0.6) return 0;
  return Math.min(1, (h - 0.6) / 1.8) * 7;
}

export const WISP_LIFE_S = 0.9;
export const WISP_ALPHA = 0.1;
/** Wisp opacity over life t: a short fade in, then down to nothing (thin: never hides the road). */
export function wispAlpha(t: number): number {
  if (t >= 1 || t < 0) return 0;
  return WISP_ALPHA * Math.min(1, t / 0.12) * (1 - t) * (1 - t);
}
/** Wisp diameter (m) over life t. */
export function wispSize(t: number): number {
  const k = t < 0 ? 0 : t > 1 ? 1 : t;
  return 0.12 + 0.5 * Math.sqrt(k);
}
