// boxOverlap: do two oriented boxes overlap? Pure maths (separating axis test over the 15 candidate axes), DOM- and
// Babylon-free. A predicting client uses it to decide whether its own car is inside a boost pad's trigger volume: the
// authoritative sim takes that from Havok's trigger events, which are relative to Havok's own overlap memory, and a
// rewind (CarState restore) cannot restore that memory. The test below is a function of the two poses alone, so a
// replay gives the same answer every time.

export interface Obb {
  /** Centre. */
  cx: number;
  cy: number;
  cz: number;
  /** The box's three unit axes (rows: axis 0, 1, 2 in world space). */
  ax: [number, number, number, number, number, number, number, number, number];
  /** Half sizes along its axes. */
  hx: number;
  hy: number;
  hz: number;
}

/** The box of a body at `pos` with unit quaternion `q` (x, y, z, w) whose shape is centred at the body-local `offset` with the given full sizes. */
export function obbOf(
  pos: { x: number; y: number; z: number },
  q: { x: number; y: number; z: number; w: number },
  offset: { x: number; y: number; z: number },
  size: { x: number; y: number; z: number },
): Obb {
  const { x, y, z, w } = q;
  // rotation matrix columns = the body's local axes in world space
  const xx = x * x;
  const yy = y * y;
  const zz = z * z;
  const xy = x * y;
  const xz = x * z;
  const yz = y * z;
  const wx = w * x;
  const wy = w * y;
  const wz = w * z;
  const ux = [1 - 2 * (yy + zz), 2 * (xy + wz), 2 * (xz - wy)];
  const uy = [2 * (xy - wz), 1 - 2 * (xx + zz), 2 * (yz + wx)];
  const uz = [2 * (xz + wy), 2 * (yz - wx), 1 - 2 * (xx + yy)];
  return {
    cx: pos.x + ux[0]! * offset.x + uy[0]! * offset.y + uz[0]! * offset.z,
    cy: pos.y + ux[1]! * offset.x + uy[1]! * offset.y + uz[1]! * offset.z,
    cz: pos.z + ux[2]! * offset.x + uy[2]! * offset.y + uz[2]! * offset.z,
    ax: [ux[0]!, ux[1]!, ux[2]!, uy[0]!, uy[1]!, uy[2]!, uz[0]!, uz[1]!, uz[2]!],
    hx: size.x / 2,
    hy: size.y / 2,
    hz: size.z / 2,
  };
}

/** True when the boxes overlap or are closer than `margin` metres on every separating axis. */
export function obbOverlap(a: Obb, b: Obb, margin = 0): boolean {
  const dx = b.cx - a.cx;
  const dy = b.cy - a.cy;
  const dz = b.cz - a.cz;
  const ha = [a.hx, a.hy, a.hz];
  const hb = [b.hx, b.hy, b.hz];
  // projections: the radius of a box on a unit axis L = sum_i h_i * |axis_i . L|
  const radius = (o: Obb, h: number[], lx: number, ly: number, lz: number): number => {
    const ax = o.ax;
    return (
      h[0]! * Math.abs(ax[0]! * lx + ax[1]! * ly + ax[2]! * lz) +
      h[1]! * Math.abs(ax[3]! * lx + ax[4]! * ly + ax[5]! * lz) +
      h[2]! * Math.abs(ax[6]! * lx + ax[7]! * ly + ax[8]! * lz)
    );
  };
  const separated = (lx: number, ly: number, lz: number): boolean => {
    const len = Math.hypot(lx, ly, lz);
    if (len < 1e-9) return false;
    const ux = lx / len;
    const uy = ly / len;
    const uz = lz / len;
    return Math.abs(dx * ux + dy * uy + dz * uz) > radius(a, ha, ux, uy, uz) + radius(b, hb, ux, uy, uz) + margin;
  };
  for (let i = 0; i < 3; i++) {
    if (separated(a.ax[i * 3]!, a.ax[i * 3 + 1]!, a.ax[i * 3 + 2]!)) return false;
    if (separated(b.ax[i * 3]!, b.ax[i * 3 + 1]!, b.ax[i * 3 + 2]!)) return false;
  }
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      const cx = a.ax[i * 3 + 1]! * b.ax[j * 3 + 2]! - a.ax[i * 3 + 2]! * b.ax[j * 3 + 1]!;
      const cy = a.ax[i * 3 + 2]! * b.ax[j * 3]! - a.ax[i * 3]! * b.ax[j * 3 + 2]!;
      const cz = a.ax[i * 3]! * b.ax[j * 3 + 1]! - a.ax[i * 3 + 1]! * b.ax[j * 3]!;
      if (separated(cx, cy, cz)) return false;
    }
  }
  return true;
}
