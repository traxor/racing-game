// Pure maths of the rotating (heading-up, player-centred) minimap: world -> radar transform and rim clamping.
// Radar space: x right, y down (canvas), the player at the pivot (px, py), the car's heading pointing up.

export interface RadarPt {
  x: number;
  y: number;
}

/**
 * World (x, z) to radar space, written into `out`. `dx` / `dz` are relative to the player, `heading` is the player's
 * yaw (radians, forward = (sin h, cos h)), `k` is radar units per metre. The car's forward direction maps to straight up.
 */
export function worldToRadar(
  dx: number,
  dz: number,
  heading: number,
  k: number,
  pivotX: number,
  pivotY: number,
  out: RadarPt,
): RadarPt {
  const s = Math.sin(heading);
  const c = Math.cos(heading);
  const fwd = dx * s + dz * c;
  const right = dx * c - dz * s;
  out.x = pivotX + right * k;
  out.y = pivotY - fwd * k;
  return out;
}

/** Where the world's north (+Z) points on the rim of a circle (cx, cy, r): the N marker position. */
export function northOnRim(heading: number, cx: number, cy: number, r: number, out: RadarPt): RadarPt {
  out.x = cx - Math.sin(heading) * r;
  out.y = cy - Math.cos(heading) * r;
  return out;
}

/**
 * Clamps a point (x, y) to the circle (cx, cy, r) along the ray from the pivot (px, py) through it: a point inside the
 * circle stays; one outside lands on the circle in the same direction as seen from the pivot. Returns true if clamped.
 * The pivot must lie inside the circle. `out.angle` is not provided; use `Math.atan2(out.y - py, out.x - px)`.
 */
export function clampToRim(
  x: number,
  y: number,
  px: number,
  py: number,
  cx: number,
  cy: number,
  r: number,
  out: RadarPt,
): boolean {
  const dx = x - px;
  const dy = y - py;
  const ex = x - cx;
  const ey = y - cy;
  if (ex * ex + ey * ey <= r * r) {
    out.x = x;
    out.y = y;
    return false;
  }
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) {
    out.x = px;
    out.y = py;
    return false;
  }
  const ux = dx / len;
  const uy = dy / len;
  // |(p - c) + t u| = r, t > 0
  const fx = px - cx;
  const fy = py - cy;
  const b = fx * ux + fy * uy;
  const cc = fx * fx + fy * fy - r * r;
  const t = -b + Math.sqrt(Math.max(b * b - cc, 0));
  out.x = px + ux * t;
  out.y = py + uy * t;
  return true;
}

/** Radar units per metre for a visible radius (metres) shown across `radiusUnits` of radar. */
export function radarScale(radiusUnits: number, radiusM: number): number {
  return radiusUnits / Math.max(radiusM, 1);
}
