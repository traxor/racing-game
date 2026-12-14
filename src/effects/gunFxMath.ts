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
