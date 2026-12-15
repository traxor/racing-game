// The Meridian airliner: an original twin-engine, twin-aisle design (66 m long, 62 m span, low swept wings, two underwing
// engines, a swept fin) with a generic livery (white, a grey belly, a cheat line and a tail colour; no airline, no maker).
// Pure geometry (no Babylon objects): a flat-shaded vertex-coloured triangle soup in the aircraft's local frame
// (x across, + to the right wing; y up; z along, + to the nose), at two levels of detail. Parked aircraft use it through
// AirportRender, the aircraft world events (taxi, take-off, landing) draw the same model.
import { AIRLINER } from "../track/airportSolids";
import { Soup } from "./CityGeometry";
import type { V3 } from "./CityGeometry";

/** Livery colours: [tail, cheat line] per index. */
export const LIVERIES: readonly [V3, V3][] = [
  [
    [0.1, 0.24, 0.5],
    [0.1, 0.24, 0.5],
  ],
  [
    [0.75, 0.22, 0.12],
    [0.75, 0.22, 0.12],
  ],
  [
    [0.08, 0.45, 0.4],
    [0.9, 0.7, 0.15],
  ],
];

const WHITE: V3 = [0.9, 0.91, 0.92];
const BELLY: V3 = [0.58, 0.6, 0.63];
const GLASS: V3 = [0.07, 0.1, 0.14];
const DARK: V3 = [0.12, 0.12, 0.13];
const WING_TOP: V3 = [0.78, 0.8, 0.82];
const WING_BOTTOM: V3 = [0.5, 0.52, 0.55];

/** Fuselage centre height along z (the tail sweeps up), and the radius profile [z, radius] from the nose back. */
const AXIS_Y = 4.6;
const HALF = AIRLINER.length / 2;
const PROFILE_FULL: [number, number][] = [
  [HALF, 0.15],
  [HALF - 0.7, 1.0],
  [HALF - 2.2, 1.9],
  [HALF - 4.5, 2.7],
  [HALF - 8, 3.15],
  [HALF - 12, 3.3],
  [-HALF + 24, 3.3],
  [-HALF + 17, 3.1],
  [-HALF + 11, 2.6],
  [-HALF + 6, 1.9],
  [-HALF + 2.5, 1.1],
  [-HALF, 0.45],
];
const PROFILE_FAR: [number, number][] = [
  [HALF, 0.2],
  [HALF - 6, 2.8],
  [HALF - 12, 3.3],
  [-HALF + 22, 3.3],
  [-HALF + 8, 2.0],
  [-HALF, 0.5],
];

const axisY = (z: number): number => {
  const t = Math.max(0, (-HALF + 24 - z) / 24); // 0 over the cabin, 1 at the tail cone's end
  return AXIS_Y + 1.5 * t * t;
};

const rot = (u: number, y: number, z: number): V3 => [u, y, z];

/** One fuselage ring: `sides` points at angle theta from the top, going round to the right side first. */
function ring(z: number, r: number, sides: number): V3[] {
  const out: V3[] = [];
  for (let k = 0; k < sides; k++) {
    const th = (k / sides) * Math.PI * 2;
    out.push(rot(Math.sin(th) * r, axisY(z) + Math.cos(th) * r, z));
  }
  return out;
}

function fuselage(s: Soup, profile: [number, number][], sides: number, livery: number, detail: boolean): void {
  const [tail, cheat] = LIVERIES[livery % LIVERIES.length]!;
  const rings = profile.map(([z, r]) => ring(z, r, sides));
  for (let i = 0; i + 1 < rings.length; i++) {
    const za = profile[i]![0];
    const zb = profile[i + 1]![0];
    const cabin = za < HALF - 6 && zb > -HALF + 20;
    const cockpit = za > HALF - 7;
    for (let k = 0; k < sides; k++) {
      const k2 = (k + 1) % sides;
      const a = rings[i]![k]!;
      const b = rings[i]![k2]!;
      const c = rings[i + 1]![k2]!;
      const d = rings[i + 1]![k]!;
      // the face's mid angle from the top, folded to the right side (0 = top, 0.5 = belly)
      const th = ((k + 0.5) / sides) % 1;
      const side = th <= 0.5 ? th : 1 - th;
      let color: V3 = WHITE;
      if (side > 0.36) color = BELLY;
      else if (detail && side > 0.2 && side < 0.31 && cabin) color = side < 0.26 ? GLASS : cheat;
      else if (detail && side > 0.13 && side < 0.27 && cockpit) color = GLASS;
      if (!detail && side > 0.2 && side < 0.3 && cabin) color = cheat;
      // a tail cone in the livery colour over the last stretch
      if (zb < -HALF + 9 && side < 0.3) color = tail;
      const m: V3 = [(a[0] + c[0]) / 2, (a[1] + c[1]) / 2 - axisY((za + zb) / 2), 0];
      const n: V3 = [m[0], m[1], 0.0];
      const nl = Math.hypot(n[0], n[1]) || 1;
      s.quad(a, d, c, b, [n[0] / nl, n[1] / nl, 0], color);
    }
  }
  // the nose cap
  const nose = rings[0]!;
  s.poly([...nose].reverse(), [0, 0, 1], WHITE);
}

/** A slab (a thin hexahedron) from a planform polygon (4 points in the x-z plane at the root height) with thickness: top and
 *  bottom quads and the four edges. `pts` are [x, z] at heights yTop / yBottom. */
function slab(s: Soup, pts: [number, number][], yTop: number, yBottom: number, top: V3, bottom: V3, edge: V3): void {
  const T = pts.map(([x, z]): V3 => [x, yTop, z]);
  const B = pts.map(([x, z]): V3 => [x, yBottom, z]);
  s.poly(T, [0, 1, 0], top);
  s.poly([...B].reverse(), [0, -1, 0], bottom);
  for (let i = 0; i < pts.length; i++) {
    const j = (i + 1) % pts.length;
    const ex = pts[j]![0] - pts[i]![0];
    const ez = pts[j]![1] - pts[i]![1];
    const l = Math.hypot(ex, ez) || 1;
    s.quad(B[i]!, T[i]!, T[j]!, B[j]!, [ez / l, 0, -ex / l], edge);
  }
}

/** One wing (side = +1 right): a swept planform with a winglet; the root is inside the fuselage. */
function wing(s: Soup, side: number, detail: boolean): void {
  const sp = AIRLINER.span / 2;
  const yR = 2.7;
  const pts: [number, number][] = [
    [side * 1.5, 7],
    [side * sp, -13],
    [side * sp, -17.5],
    [side * 1.5, -7],
  ];
  if (side < 0) pts.reverse();
  slab(s, pts, yR + 0.3, yR - 0.1, WING_TOP, WING_BOTTOM, WHITE);
  if (!detail) return;
  // winglet: a small vertical fin at the tip
  const wl: V3[] = [
    [side * sp, yR, -14.5],
    [side * sp, yR, -17.5],
    [side * (sp + 0.3), yR + 2.6, -17.6],
    [side * (sp + 0.3), yR + 2.6, -16.0],
  ];
  s.poly(wl, [1, 0, 0], WHITE);
  s.poly([...wl].reverse(), [-1, 0, 0], WHITE);
}

/** A nacelle: a short lathe along z with a dark intake disc at the front and a cone behind. */
function engine(s: Soup, u: number, livery: number): void {
  const y = 1.75;
  const z0 = 8.5;
  const z1 = z0 - 7.2;
  const R = 1.55;
  const sides = 10;
  const stations: [number, number][] = [
    [z0, R * 0.95],
    [z0 - 1.2, R * 1.04],
    [z0 - 4.2, R],
    [z1, R * 0.62],
  ];
  const rings = stations.map(([z, r]) => {
    const out: V3[] = [];
    for (let k = 0; k < sides; k++) {
      const th = (k / sides) * Math.PI * 2;
      out.push([u + Math.sin(th) * r, y + Math.cos(th) * r, z]);
    }
    return out;
  });
  for (let i = 0; i + 1 < rings.length; i++) {
    for (let k = 0; k < sides; k++) {
      const k2 = (k + 1) % sides;
      const a = rings[i]![k]!;
      const b = rings[i]![k2]!;
      const c = rings[i + 1]![k2]!;
      const d = rings[i + 1]![k]!;
      const th = ((k + 0.5) / sides) * Math.PI * 2;
      s.quad(a, d, c, b, [Math.sin(th), Math.cos(th), 0], i === 0 ? LIVERIES[livery % LIVERIES.length]![1] : WHITE);
    }
  }
  s.poly([...rings[0]!].reverse(), [0, 0, 1], DARK); // the intake
  s.poly(rings[rings.length - 1]!, [0, 0, -1], DARK); // the exhaust
  // pylon to the wing
  s.box(u, 0, y + R * 0.7, 2.8, 0.25, 2.6, 0, WHITE, false);
}

function tailSurfaces(s: Soup, livery: number, detail: boolean): void {
  const [tail] = LIVERIES[livery % LIVERIES.length]!;
  const base = 6.3;
  // vertical fin: a swept quad in the y-z plane, double sided, in the tail colour
  const fin: V3[] = [
    [0.18, base, -HALF + 14],
    [0.18, base, -HALF + 1.5],
    [0.18, AIRLINER.tailHeight, -HALF + 0.6],
    [0.18, AIRLINER.tailHeight, -HALF + 4.5],
  ];
  s.poly(fin, [1, 0, 0], tail);
  s.poly([...fin].reverse(), [-1, 0, 0], tail);
  s.poly(fin.map((p): V3 => [-0.18, p[1], p[2]]).reverse(), [-1, 0, 0], tail);
  s.poly(
    fin.map((p): V3 => [-0.18, p[1], p[2]]),
    [1, 0, 0],
    tail,
  );
  // horizontal stabilisers
  for (const side of [-1, 1]) {
    const pts: [number, number][] = [
      [side * 1.2, -HALF + 12],
      [side * 12, -HALF + 4.5],
      [side * 12, -HALF + 1.5],
      [side * 1.2, -HALF + 2.5],
    ];
    if (side < 0) pts.reverse();
    slab(s, pts, 6.35, 6.0, WING_TOP, WING_BOTTOM, WHITE);
  }
  if (detail) {
    // the tail-colour band round the root of the fin
    s.box(0, -HALF + 3, 5.4, 6.4, 0.9, 4, 0, tail, false);
  }
}

/** The landing gear of a parked aircraft: nose gear and two main bogies (black legs and wheels). */
function gear(s: Soup): void {
  const leg: V3 = [0.35, 0.35, 0.37];
  const tyre: V3 = [0.06, 0.06, 0.07];
  s.box(0, HALF - 7.5, 0.5, AXIS_Y - 2.5, 0.15, 0.15, 0, leg, false);
  s.box(0.0, HALF - 7.5, 0.0, 1.05, 0.5, 0.55, 0, tyre, true);
  for (const side of [-1, 1]) {
    s.box(side * 4.4, -4, 0.6, 3.0, 0.2, 0.2, 0, leg, false);
    s.box(side * 4.4, -4.8, 0.0, 1.1, 0.62, 1.9, 0, tyre, true);
  }
}

/** A complete aircraft at detail 0 (near, ~900 triangles) or 1 (far, ~200), in the local frame (nose +z). */
export function buildAirliner(detail: 0 | 1, livery = 0, gearDown = true): Soup {
  const s = new Soup();
  const near = detail === 0;
  fuselage(s, near ? PROFILE_FULL : PROFILE_FAR, near ? 16 : 8, livery, near);
  wing(s, 1, near);
  wing(s, -1, near);
  if (near) {
    engine(s, 10.4, livery);
    engine(s, -10.4, livery);
  } else {
    s.box(10.4, 7, 0.4, 3.0, 1.5, 3.4, 0, WHITE, false);
    s.box(-10.4, 7, 0.4, 3.0, 1.5, 3.4, 0, WHITE, false);
  }
  tailSurfaces(s, livery, near);
  if (near && gearDown) gear(s);
  return s;
}

/** Appends `src` to `dst` placed in the world: scaled by `scale`, turned to `heading` (0 = +Z, + clockwise), at (x, y, z). */
export function placeSoup(src: Soup, dst: Soup, x: number, y: number, z: number, heading: number, scale = 1): void {
  const c = Math.cos(heading);
  const sn = Math.sin(heading);
  const base = dst.pos.length / 3;
  for (let i = 0; i < src.pos.length; i += 3) {
    const u = src.pos[i]! * scale;
    const py = src.pos[i + 1]! * scale;
    const v = src.pos[i + 2]! * scale;
    dst.pos.push(x + u * c + v * sn, y + py, z - u * sn + v * c);
    const nu = src.nor[i]!;
    const ny = src.nor[i + 1]!;
    const nv = src.nor[i + 2]!;
    dst.nor.push(nu * c + nv * sn, ny, -nu * sn + nv * c);
  }
  for (let i = 0; i < src.col.length; i++) dst.col.push(src.col[i]!);
  for (const i of src.idx) dst.idx.push(i + base);
}
