// Pure maths of the nametags (ui/hud/Nametags.ts is the Babylon GUI view): which cars get a tag, how a tag fades and
// shrinks, and the world -> HUD projection. No Babylon imports: plain numbers, so the sim's unit checks cover it.

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/**
 * The cars that get a tag, nearest first, into `out` (cleared first): never `viewIndex`, never a car beyond `range`
 * (horizontal-and-vertical distance to the camera), at most `maxTags`. `eligible` (optional, same indices) skips cars
 * that are not racers. Returns `out`. Allocation free apart from `out` growing once.
 */
export function selectTags(
  positions: readonly Vec3[],
  viewIndex: number,
  cam: Vec3,
  maxTags: number,
  range: number,
  out: number[],
  eligible?: (i: number) => boolean,
): number[] {
  out.length = 0;
  if (maxTags <= 0) return out;
  const r2 = range * range;
  // insertion sort by squared distance: `maxTags` is tiny
  let n = 0;
  for (let i = 0; i < positions.length; i++) {
    if (i === viewIndex) continue;
    if (eligible && !eligible(i)) continue;
    const p = positions[i]!;
    const dx = p.x - cam.x;
    const dy = p.y - cam.y;
    const dz = p.z - cam.z;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 > r2) continue;
    if (n === maxTags && d2 >= distSq(positions[out[n - 1]!]!, cam)) continue;
    let k = n < maxTags ? n : n - 1;
    if (n < maxTags) n++;
    while (k > 0 && distSq(positions[out[k - 1]!]!, cam) > d2) {
      out[k] = out[k - 1]!;
      k--;
    }
    out[k] = i;
  }
  out.length = n;
  return out;
}

function distSq(p: Vec3, c: Vec3): number {
  const dx = p.x - c.x;
  const dy = p.y - c.y;
  const dz = p.z - c.z;
  return dx * dx + dy * dy + dz * dz;
}

/** The distance-to-opacity numbers of a tag (TUNING.hud.nametags). */
export interface TagAlphaConfig {
  /** m: no tag beyond this. */
  range: number;
  /** m: the last stretch before `range` over which the tag fades out completely. */
  fade: number;
  /** m: at or inside this distance the tag has `nearAlpha`. */
  nearM: number;
  /** Opacity of a close tag. */
  nearAlpha: number;
  /** Opacity at `range - fade`: far tags are faint, so the road and obstacles show through them. */
  farAlpha: number;
  /** A wrecked car's tag is multiplied by this. */
  wreckedAlpha: number;
}

/**
 * Opacity of a tag: `nearAlpha` up to `nearM`, falling linearly to `farAlpha` at `range - fade` (the further the car,
 * the more you see through its tag), then linear to 0 at `range`; times `visible` (0..1, the occlusion fade: 1 = clear
 * line of sight) and `wreckedAlpha` for a wrecked car.
 */
export function tagAlpha(dist: number, c: TagAlphaConfig, visible: number, wrecked: boolean): number {
  const fadeStart = c.range - Math.max(0, c.fade);
  let a: number;
  if (dist >= c.range) a = 0;
  else if (dist > fadeStart) a = c.farAlpha * clamp01((c.range - dist) / c.fade);
  else if (dist <= c.nearM || fadeStart <= c.nearM) a = dist <= c.nearM ? c.nearAlpha : c.farAlpha;
  else a = c.nearAlpha + (c.farAlpha - c.nearAlpha) * clamp01((dist - c.nearM) / (fadeStart - c.nearM));
  return a * clamp01(visible) * (wrecked ? c.wreckedAlpha : 1);
}

/** Tag size: 1 at `near` or closer, shrinking linearly to `minScale` at `far` and beyond. */
export function tagScale(dist: number, near: number, far: number, minScale: number): number {
  if (far <= near) return dist <= near ? 1 : minScale;
  const t = clamp01((dist - near) / (far - near));
  return 1 + (minScale - 1) * t;
}

/** One step of an exponential-free linear fade of `cur` towards `target` (0 or 1) in `fadeS` seconds. */
export function stepFade(cur: number, target: number, dt: number, fadeS: number): number {
  if (fadeS <= 0) return target;
  const step = dt / fadeS;
  return cur < target ? Math.min(target, cur + step) : Math.max(target, cur - step);
}

export interface Projected {
  x: number;
  y: number;
  /** The point is behind the camera (x / y are meaningless). */
  behind: boolean;
}

/**
 * World point -> viewport units (origin top-left, y down) with a Babylon row-vector matrix `m` (16 numbers: view *
 * projection). `behind` is set when the clip-space w is not positive.
 */
export function projectAnchor(
  x: number,
  y: number,
  z: number,
  m: ArrayLike<number>,
  width: number,
  height: number,
  out: Projected,
): Projected {
  const w = x * m[3]! + y * m[7]! + z * m[11]! + m[15]!;
  if (w <= 1e-6) {
    out.behind = true;
    out.x = 0;
    out.y = 0;
    return out;
  }
  const cx = (x * m[0]! + y * m[4]! + z * m[8]! + m[12]!) / w;
  const cy = (x * m[1]! + y * m[5]! + z * m[9]! + m[13]!) / w;
  out.behind = false;
  out.x = (cx * 0.5 + 0.5) * width;
  out.y = (0.5 - cy * 0.5) * height;
  return out;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** An upright box (a city building): footprint centre, ground height, `height`, half-extents across (`radius`) and along (`halfAlong`) `heading`. */
export interface BoxOccluder {
  x: number;
  y: number;
  z: number;
  radius: number;
  halfAlong?: number;
  heading?: number;
  height: number;
}

/**
 * Whether the segment a -> b crosses the box (slab test in the box's own frame; the box axes are Babylon's rotation about
 * +Y by `heading`: local x = (cos h, 0, -sin h), local z = (sin h, 0, cos h)).
 */
export function segmentHitsBox(a: Vec3, b: Vec3, o: BoxOccluder): boolean {
  const h = o.heading ?? 0;
  const c = Math.cos(h);
  const s = Math.sin(h);
  const ax = a.x - o.x;
  const az = a.z - o.z;
  const bx = b.x - o.x;
  const bz = b.z - o.z;
  // into the box frame
  const lax = ax * c - az * s;
  const laz = ax * s + az * c;
  const lbx = bx * c - bz * s;
  const lbz = bx * s + bz * c;
  let t0 = 0;
  let t1 = 1;
  const slab = (p: number, q: number, lo: number, hi: number): boolean => {
    const d = q - p;
    if (Math.abs(d) < 1e-9) return p >= lo && p <= hi;
    let u0 = (lo - p) / d;
    let u1 = (hi - p) / d;
    if (u0 > u1) [u0, u1] = [u1, u0];
    if (u0 > t0) t0 = u0;
    if (u1 < t1) t1 = u1;
    return t0 <= t1;
  };
  return (
    slab(lax, lbx, -o.radius, o.radius) &&
    slab(laz, lbz, -(o.halfAlong ?? o.radius), o.halfAlong ?? o.radius) &&
    slab(a.y, b.y, o.y, o.y + o.height)
  );
}
