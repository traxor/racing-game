// debrisMath: the pure part of the explosion debris (WP5, docs/PLAN-v27-weapons-balance.md): launch directions, the
// ballistic step with a ground bounce, the fade, the piece count, and the three low-poly shapes. No Babylon, no scene:
// effects/Debris.ts draws it. Presentation only: nothing here touches the sim, the server or Havok.

/** A flying piece. Rotation is a unit quaternion (qx, qy, qz, qw), spin an angular velocity in rad/s. */
export interface DebrisBody {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  qx: number;
  qy: number;
  qz: number;
  qw: number;
  wx: number;
  wy: number;
  wz: number;
  /** Half height of the piece: it rests on the ground with this much above it. */
  radius: number;
  age: number;
  life: number;
}

export const DEBRIS_GRAVITY = 18; // m/s^2 (a bit above 9.8: the pieces read as heavy at game scale)
export const DEBRIS_RESTITUTION = 0.38;
export const DEBRIS_FRICTION = 0.62; // horizontal speed kept per bounce
export const DEBRIS_REST_SPEED = 1.4; // a bounce slower than this settles
/** Seconds of shrinking at the end of a piece's life. */
export const DEBRIS_FADE_S = 0.5;
/** Seconds a piece sheds smoke puffs after the blast. */
export const DEBRIS_TRAIL_S = 0.8;
export const DEBRIS_LIFE: [number, number] = [2.5, 4];
export const DEBRIS_SPEED: [number, number] = [10, 25];
export const DEBRIS_POOL = 48;

/**
 * The scale the violent layers (black smoke, debris, shock shell) use for a blast of `scale` (1 = Seeker): small blasts
 * (Hornet 0.3, Darts 0.35, mine 0.85) keep a floor so they still throw smoke and debris; 1 and up is unchanged.
 */
export function violentScale(scale: number): number {
  const s = Math.max(scale, 0);
  return s >= 1 ? s : 0.55 + 0.45 * s;
}

/** Pieces for one blast: 8-16 at the Seeker's scale, a few for a micro-missile; `quality` (0.5 on low / phones) halves them. */
export function pieceCount(scale: number, quality = 1): number {
  const n = Math.round(12 * Math.min(Math.max(scale, 0), 1.6) * quality + 2 * quality);
  return Math.max(quality < 0.6 ? 2 : 3, Math.min(DEBRIS_POOL, n));
}

/**
 * A launch direction (unit) from two uniform randoms and one for the share: `flatShare` of the pieces fly nearly flat,
 * the rest over the upper hemisphere (elevation 0.25 .. 1 of the quarter circle). Writes into `out`.
 */
export function launchDir(u: number, v: number, w: number, flatShare: number, out: [number, number, number]): void {
  const az = u * Math.PI * 2;
  const el = w < flatShare ? v * 0.22 : 0.22 + v * 1.35; // radians above the horizon (up to ~90 degrees)
  const c = Math.cos(el);
  out[0] = Math.cos(az) * c;
  out[1] = Math.sin(el);
  out[2] = Math.sin(az) * c;
}

/** A unit quaternion from a random axis (three uniforms) and angle: a random initial pose. */
export function randomQuat(a: number, b: number, c: number, out: [number, number, number, number]): void {
  const u1 = a;
  const u2 = b * Math.PI * 2;
  const u3 = c * Math.PI * 2;
  const s1 = Math.sqrt(1 - u1);
  const s2 = Math.sqrt(u1);
  out[0] = s1 * Math.sin(u2);
  out[1] = s1 * Math.cos(u2);
  out[2] = s2 * Math.sin(u3);
  out[3] = s2 * Math.cos(u3);
}

/** Integrates the spin: q += 0.5 dt (w, 0) * q, renormalised. */
export function spinStep(b: DebrisBody, dt: number): void {
  const { qx, qy, qz, qw, wx, wy, wz } = b;
  const h = 0.5 * dt;
  let nx = qx + h * (wx * qw + wy * qz - wz * qy);
  let ny = qy + h * (wy * qw + wz * qx - wx * qz);
  let nz = qz + h * (wz * qw + wx * qy - wy * qx);
  let nw = qw + h * (-wx * qx - wy * qy - wz * qz);
  const l = Math.hypot(nx, ny, nz, nw) || 1;
  nx /= l;
  ny /= l;
  nz /= l;
  nw /= l;
  b.qx = nx;
  b.qy = ny;
  b.qz = nz;
  b.qw = nw;
}

/**
 * One ballistic step: gravity, move, spin, and a bounce on the ground (`groundY` under the piece). A bounce keeps
 * `DEBRIS_RESTITUTION` of the vertical speed and `DEBRIS_FRICTION` of the horizontal, damps the spin; a slow one settles
 * (the piece lies on the ground, sliding to a halt). Returns true when the piece bounced this step.
 */
export function stepDebris(b: DebrisBody, dt: number, groundY: number): boolean {
  b.age += dt;
  b.vy -= DEBRIS_GRAVITY * dt;
  b.x += b.vx * dt;
  b.y += b.vy * dt;
  b.z += b.vz * dt;
  let bounced = false;
  const floor = groundY + b.radius;
  if (b.y < floor) {
    b.y = floor;
    if (b.vy < 0) {
      if (-b.vy > DEBRIS_REST_SPEED) {
        b.vy = -b.vy * DEBRIS_RESTITUTION;
        b.vx *= DEBRIS_FRICTION;
        b.vz *= DEBRIS_FRICTION;
        b.wx *= 0.6;
        b.wy *= 0.6;
        b.wz *= 0.6;
        bounced = true;
      } else {
        b.vy = 0;
      }
    }
    if (b.vy === 0) {
      // lying or sliding: ground friction brakes it and the spin dies
      const k = Math.max(0, 1 - 6 * dt);
      b.vx *= k;
      b.vz *= k;
      b.wx *= k;
      b.wy *= k;
      b.wz *= k;
    }
  }
  spinStep(b, dt);
  return bounced;
}

/** 1 while the piece lives, shrinking to 0 over the last `DEBRIS_FADE_S`. */
export function fadeScale(age: number, life: number): number {
  const left = life - age;
  if (left <= 0) return 0;
  return left >= DEBRIS_FADE_S ? 1 : left / DEBRIS_FADE_S;
}

/** Mesh data of one low-poly shape (flat shaded: every face has its own vertices; vertex colours carry the shading). */
export interface ShapeData {
  positions: number[];
  indices: number[];
  colors: number[];
}

const SHADE_UP = 1.0;
const SHADE_SIDE = 0.72;
const SHADE_DOWN = 0.45;

/** Adds one box (centre, half extents, rotation about z) in the base colour: the top lighter, the bottom darker. */
function addBox(
  d: ShapeData,
  cx: number,
  cy: number,
  cz: number,
  hx: number,
  hy: number,
  hz: number,
  rotZ: number,
  base: [number, number, number],
): void {
  const cs = Math.cos(rotZ);
  const sn = Math.sin(rotZ);
  const rot = (x: number, y: number): [number, number] => [x * cs - y * sn, x * sn + y * cs];
  // faces: normal (nx, ny) in the local frame (z faces use shade side) and four corners
  const faces: [number, number, number, number[][]][] = [
    [
      0,
      1,
      0,
      [
        [-1, 1, -1],
        [-1, 1, 1],
        [1, 1, 1],
        [1, 1, -1],
      ],
    ],
    [
      0,
      -1,
      0,
      [
        [-1, -1, -1],
        [1, -1, -1],
        [1, -1, 1],
        [-1, -1, 1],
      ],
    ],
    [
      1,
      0,
      0,
      [
        [1, -1, -1],
        [1, 1, -1],
        [1, 1, 1],
        [1, -1, 1],
      ],
    ],
    [
      -1,
      0,
      0,
      [
        [-1, -1, -1],
        [-1, -1, 1],
        [-1, 1, 1],
        [-1, 1, -1],
      ],
    ],
    [
      0,
      0,
      1,
      [
        [-1, -1, 1],
        [1, -1, 1],
        [1, 1, 1],
        [-1, 1, 1],
      ],
    ],
    [
      0,
      0,
      -1,
      [
        [-1, -1, -1],
        [-1, 1, -1],
        [1, 1, -1],
        [1, -1, -1],
      ],
    ],
  ];
  for (const [nx, ny, , corners] of faces) {
    const [, wy] = rot(nx, ny);
    const shade = wy > 0.5 ? SHADE_UP : wy < -0.5 ? SHADE_DOWN : SHADE_SIDE;
    const start = d.positions.length / 3;
    for (const [sx, sy, sz] of corners!) {
      const [px, py] = rot(sx! * hx, sy! * hy);
      d.positions.push(cx + px, cy + py, cz + sz! * hz);
      d.colors.push(base[0] * shade, base[1] * shade, base[2] * shade, 1);
    }
    d.indices.push(start, start + 1, start + 2, start, start + 2, start + 3);
  }
}

export const SHAPE_COUNT = 3;

/** The three shapes: 0 a bent plate (two slabs folded), 1 a chunk, 2 a rod. About 0.5-1.2 m long; scaled per piece. */
export function buildShape(kind: number): ShapeData {
  const d: ShapeData = { positions: [], indices: [], colors: [] };
  if (kind === 0) {
    addBox(d, -0.28, 0, 0, 0.3, 0.025, 0.26, 0.35, [0.2, 0.19, 0.18]);
    addBox(d, 0.27, 0.05, 0, 0.28, 0.025, 0.26, -0.45, [0.16, 0.15, 0.14]);
  } else if (kind === 1) {
    addBox(d, 0, 0, 0, 0.17, 0.12, 0.15, 0.5, [0.09, 0.085, 0.08]);
    addBox(d, 0.05, 0.1, 0.02, 0.1, 0.08, 0.1, -0.3, [0.07, 0.065, 0.06]);
  } else {
    addBox(d, 0, 0, 0, 0.6, 0.035, 0.035, 0, [0.22, 0.21, 0.2]);
    addBox(d, 0.45, 0.04, 0, 0.14, 0.05, 0.05, 0.6, [0.13, 0.12, 0.11]);
  }
  return d;
}

/** The expanding shock shell: eased growth to `maxRadius` and a quick fade over `SHELL_S`. */
export const SHELL_S = 0.16;
export function shellState(age: number, maxRadius: number): { radius: number; alpha: number } {
  const t = Math.min(1, Math.max(0, age / SHELL_S));
  const radius = maxRadius * (1 - (1 - t) * (1 - t));
  return { radius, alpha: (1 - t) * (1 - t) * 0.85 };
}
