// Hitscan geometry of the gatling, pure maths on plain {x, y, z} (no Babylon, no DOM, no allocation in the hot calls).
// A car is an oriented box: its chassis collision box (CarSpec dims) in the car's frame. A round is a ray; rayObb
// returns where it enters the box (distance and the hit point in the box frame: x right, y up, z forward).
export interface V3 {
  x: number;
  y: number;
  z: number;
}

/** An oriented box: centre, half extents along its own axes, and the unit axes (right, up, forward) in world space. */
export interface Obb {
  cx: number;
  cy: number;
  cz: number;
  hx: number;
  hy: number;
  hz: number;
  right: V3;
  up: V3;
  forward: V3;
}

/** Where a ray enters a box. `t` = distance along the (unit) ray, (lx, ly, lz) = the entry point in the box frame. */
export interface RayHit {
  t: number;
  lx: number;
  ly: number;
  lz: number;
}

/**
 * Ray (origin o, UNIT direction d) against the box, within [0, maxT]. Slab test in the box frame. A ray that starts
 * inside the box hits at t = 0 (entry point = the origin). Returns false for a miss, a box behind the ray or beyond
 * maxT; on a hit it fills `out` and returns true.
 */
export function rayObb(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  b: Obb,
  maxT: number,
  out: RayHit,
): boolean {
  const rx = ox - b.cx;
  const ry = oy - b.cy;
  const rz = oz - b.cz;
  // origin and direction in the box frame
  const px = rx * b.right.x + ry * b.right.y + rz * b.right.z;
  const py = rx * b.up.x + ry * b.up.y + rz * b.up.z;
  const pz = rx * b.forward.x + ry * b.forward.y + rz * b.forward.z;
  const qx = dx * b.right.x + dy * b.right.y + dz * b.right.z;
  const qy = dx * b.up.x + dy * b.up.y + dz * b.up.z;
  const qz = dx * b.forward.x + dy * b.forward.y + dz * b.forward.z;
  let t0 = 0;
  let t1 = maxT;
  const slab = (p: number, q: number, h: number): boolean => {
    if (Math.abs(q) < 1e-12) return p >= -h && p <= h; // parallel: inside the slab or never
    let a = (-h - p) / q;
    let c = (h - p) / q;
    if (a > c) {
      const s = a;
      a = c;
      c = s;
    }
    if (a > t0) t0 = a;
    if (c < t1) t1 = c;
    return t0 <= t1;
  };
  if (!slab(px, qx, b.hx) || !slab(py, qy, b.hy) || !slab(pz, qz, b.hz)) return false;
  out.t = t0;
  out.lx = px + qx * t0;
  out.ly = py + qy * t0;
  out.lz = pz + qz * t0;
  return true;
}

/**
 * A unit direction inside a cone of half-angle `coneRad` around the unit vector (ax, ay, az), from two uniform draws
 * u1, u2 in [0, 1) (uniform over the cone's solid angle is not needed: sqrt(u1) spreads the rounds over the disc).
 * Writes the result into `out`.
 */
export function spreadDir(ax: number, ay: number, az: number, coneRad: number, u1: number, u2: number, out: V3): V3 {
  const r = Math.tan(coneRad) * Math.sqrt(u1);
  const phi = 2 * Math.PI * u2;
  // an orthonormal basis (e1, e2) of the plane normal to a
  let e1x: number;
  let e1y: number;
  let e1z: number;
  if (Math.abs(ay) < 0.9) {
    // e1 = normalize(up x a)
    e1x = az;
    e1y = 0;
    e1z = -ax;
  } else {
    // aiming almost straight up/down: e1 = normalize(x-axis x a)
    e1x = 0;
    e1y = -az;
    e1z = ay;
  }
  const l1 = Math.hypot(e1x, e1y, e1z) || 1;
  e1x /= l1;
  e1y /= l1;
  e1z /= l1;
  const e2x = ay * e1z - az * e1y;
  const e2y = az * e1x - ax * e1z;
  const e2z = ax * e1y - ay * e1x;
  const c = Math.cos(phi) * r;
  const s = Math.sin(phi) * r;
  const x = ax + e1x * c + e2x * s;
  const y = ay + e1y * c + e2y * s;
  const z = az + e1z * c + e2z * s;
  const l = Math.hypot(x, y, z) || 1;
  out.x = x / l;
  out.y = y / l;
  out.z = z / l;
  return out;
}
