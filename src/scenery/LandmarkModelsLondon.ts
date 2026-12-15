// LandmarkModelsLondon: the London landmarks of Thames Reach (docs/PLAN-v31-maps.md, map 8), authored like the Stockholm
// ones in LandmarkModels.ts: nominal real metres in the landmark's local frame (u = local x across, v = local z along, y up,
// the front is local -Z), one triangle soup per surface class, scaled to the spec's footprint by `placeLandmark`.
// Each model's comment states the real dimensions it is built from (metres). Surface classes: sand (honey Anston / Reigate
// stone), cream (Portland stone), grey (granite, lead), brick, tin (slate, iron), copper (verdigris), gold (leaf), white (paint,
// pale cladding), blue (Tower Bridge steel), glass.
import type { V3 } from "./CityGeometry";
import type { LandmarkMat, M } from "./LandmarkModels";
import { rect } from "./LandmarkModels";

const TAU = Math.PI * 2;

/** A straight beam from a to b with a w x h cross-section (w horizontal-ish, h the other way). */
function beam(m: M, mat: LandmarkMat, a: V3, b: V3, w: number, h: number): void {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const dz = b[2] - a[2];
  const l = Math.hypot(dx, dy, dz) || 1;
  const d: V3 = [dx / l, dy / l, dz / l];
  // side = d x up (or the u axis for a vertical beam)
  let sx = d[1] * 0 - d[2] * 1;
  let sy = d[2] * 0 - d[0] * 0;
  let sz = d[0] * 1 - d[1] * 0;
  let sl = Math.hypot(sx, sy, sz);
  if (sl < 1e-6) {
    sx = 1;
    sy = 0;
    sz = 0;
    sl = 1;
  }
  sx /= sl;
  sy /= sl;
  sz /= sl;
  // up2 = side x d
  const ux = sy * d[2] - sz * d[1];
  const uy = sz * d[0] - sx * d[2];
  const uz = sx * d[1] - sy * d[0];
  const corner = (p: V3, i: number, j: number): V3 => [
    p[0] + sx * (w / 2) * i + ux * (h / 2) * j,
    p[1] + sy * (w / 2) * i + uy * (h / 2) * j,
    p[2] + sz * (w / 2) * i + uz * (h / 2) * j,
  ];
  const ref: V3 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
  const A = [corner(a, -1, -1), corner(a, 1, -1), corner(a, 1, 1), corner(a, -1, 1)];
  const B = [corner(b, -1, -1), corner(b, 1, -1), corner(b, 1, 1), corner(b, -1, 1)];
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    m.face(mat, [A[i]!, A[j]!, B[j]!, B[i]!], ref);
  }
  m.face(mat, A, ref);
  m.face(mat, B, ref);
}

/** A round column / drum: a vertical cylinder with a flat top. */
function cyl(m: M, mat: LandmarkMat, cx: number, cz: number, y0: number, y1: number, r: number, segs = 12): void {
  m.lathe(
    mat,
    cx,
    cz,
    [
      [r, y0],
      [r, y1],
      [0, y1],
    ],
    segs,
  );
}

/** A ring of `n` square columns round (cx, cz), radius r, half width w. */
function colonnade(m: M, mat: LandmarkMat, cx: number, cz: number, r: number, y0: number, y1: number, n: number, w: number): void {
  for (let k = 0; k < n; k++) {
    const a = (k / n) * TAU;
    m.box(mat, cx + r * Math.cos(a), cz + r * Math.sin(a), y0, y1, w, w, true);
  }
}

/** A clock dial (gold ring + cream face + glass centre ring) on a vertical face of a square tower: `n` = outward normal (u, v). */
function dial(m: M, cx: number, cz: number, y: number, hs: number, n: [number, number], r: number): void {
  const nx = n[0];
  const nz = n[1];
  const tx = -nz;
  const tz = nx;
  const ring = (rad: number, off: number): V3[] => {
    const pts: V3[] = [];
    for (let k = 0; k < 16; k++) {
      const a = (k / 16) * TAU;
      const c = Math.cos(a) * rad;
      const s = Math.sin(a) * rad;
      pts.push([cx + nx * (hs + off) + tx * c, y + s, cz + nz * (hs + off) + tz * c]);
    }
    return pts;
  };
  const ref: V3 = [cx, y, cz];
  m.face("gold", ring(r, 0.1), ref);
  m.face("glass", ring(r * 0.86, 0.16), ref); // the dial is glass: lit at night by the landmark glass emissive
  m.face("cream", ring(r * 0.14, 0.22), ref);
}

// ------------------------------------------------------------------------------------------------ the buildings

/**
 * Palace of Westminster (Barry and Pugin, 1840-70), river (east) front. Real: the river front 265 m long, 25 m deep,
 * eaves ~24 m; the Elizabeth Tower at the north end 15.5 x 15.5 m, 96 m (clock dials 7 m across at 55 m); the Victoria Tower
 * at the south end 24 x 24 m, 98.5 m; the Central Tower spire 91 m. Frame: front east, +u north.
 */
export function palaceOfWestminster(m: M): void {
  const cl = rect(-3, -37, 115, 13);
  m.box("sand", -3, -37, 0, 24, 115, 13);
  m.gable("tin", "sand", -3, -37, 24, 115, 13, 7, false);
  m.windows(cl.front, { y0: 3.5, y1: 8.5, w: 1.9, count: 40, margin: 3, arch: true, trim: "cream" });
  m.windows(cl.front, { y0: 12, y1: 18.5, w: 1.9, count: 40, margin: 3, arch: true, trim: "cream" });
  m.pilasters(cl.front, "cream", 40, 3, 1.1, 0.7, 0, 23, "cream");
  // the main body behind the river front (Westminster Hall, the lobbies and the two chambers)
  m.box("sand", 0, 6, 0, 18, 100, 30);
  m.gable("tin", "sand", 0, 6, 18, 100, 30, 6, false);
  m.windows(rect(0, 6, 100, 30).back, { y0: 4, y1: 9, w: 1.8, count: 30, margin: 3, arch: true, trim: "cream" });
  // river terrace
  m.box("grey", -3, -47.5, 0, 2.2, 118, 2.5);
  // river-front corner pinnacles with copper-tin spirelets
  for (const u of [-105, -75, -45, -15, 15, 45, 75, 105]) m.pinnacle(u, -48.6, 24, 5, 1.1, "sand", "tin");
  // the Central Tower spire
  m.box("sand", -4, -8, 18, 40, 6, 6);
  m.lathe(
    "tin",
    -4,
    -8,
    [
      [5.2, 40],
      [1.4, 88],
      [0.2, 91],
    ],
    8,
    { flat: true, rot: Math.PI / 8 },
  );
  // Elizabeth Tower (Big Ben) at the north end
  const ex = 120;
  const ez = -36;
  m.box("sand", ex, ez, 0, 55, 7.5, 7.5);
  m.slits(ex, ez, 7.5, 6, 52, 6.5, 2.6, 0.9, 1);
  for (const s of [-1, 1] as const)
    for (const t of [-1, 1] as const) m.pinnacle(ex + s * 7.6, ez + t * 7.6, 50, 7, 0.9, "sand", "tin");
  m.box("cream", ex, ez, 55, 57, 8.4, 8.4); // cornice
  m.box("sand", ex, ez, 57, 66, 8.1, 8.1); // the clock stage
  for (const n of [
    [0, -1],
    [0, 1],
    [1, 0],
    [-1, 0],
  ] as [number, number][])
    dial(m, ex, ez, 61.5, 8.1, n, 3.6);
  m.box("cream", ex, ez, 66, 67.4, 8.5, 8.5);
  m.box("sand", ex, ez, 67.4, 76, 6.8, 6.8); // the belfry
  m.slits(ex, ez, 6.8, 69, 75, 7, 5, 2.4, 2);
  m.frustum("tin", ex, ez, 76, 87, 7.3, 7.3, 2.4, 2.4, false); // the roof
  m.frustum("tin", ex, ez, 87, 94, 2.4, 2.4, 0.5, 0.5, false);
  m.box("gold", ex, ez, 94, 96, 0.25, 0.25);
  // Victoria Tower at the south end
  const vx = -120;
  const vz = -26;
  m.box("sand", vx, vz, 0, 78, 11.5, 11.5);
  m.slits(vx, vz, 11.5, 12, 74, 8, 3.6, 1.1, 2);
  m.windows(rect(vx, vz, 11.5, 11.5).front, { y0: 1, y1: 9.5, w: 6, count: 1, margin: 3, arch: true, trim: "cream" });
  m.box("cream", vx, vz, 78, 80, 12.4, 12.4);
  m.box("sand", vx, vz, 80, 86, 12, 12); // the crown stage
  for (const s of [-1, 1] as const)
    for (const t of [-1, 1] as const) {
      m.box("sand", vx + s * 11.4, vz + t * 11.4, 86, 93, 1.7, 1.7);
      m.frustum("tin", vx + s * 11.4, vz + t * 11.4, 93, 98.5, 2, 2, 0.1, 0.1, false);
    }
  m.frustum("tin", vx, vz, 86, 92, 10, 10, 6, 6);
  shiftV(m, 7.5); // centre the river front, the body and the towers in the frame
}

/**
 * Tower Bridge (Jones and Barry, 1894): bascule and suspension bridge. Real: 244 m long, the two towers 61 m apart centre to
 * centre, each ~18 x 18 m and 65 m tall (high-level walkways at 42 m, 5 m wide), side spans 82 m with suspension chains, the
 * carriageway 8 m up; steel painted blue and white, towers clad in Cornish granite and Portland stone. Frame: the road runs
 * along v through the arched tower bases (passage clears |u| < passage); +/-v are the two abutment towers.
 */
export function towerBridge(m: M): void {
  const towerV = 30.5;
  const HW = 17.5; // nominal half width
  const P = Math.min(m.opt.passage, 12); // the road's clear half width (legs start there)
  for (const s of [-1, 1] as const) {
    const v = s * towerV;
    // two stone legs either side of the road, a lintel over it at 14 m
    for (const t of [-1, 1] as const) {
      const cu = (t * (P + HW)) / 2;
      const hu = (HW - P) / 2;
      m.box("grey", cu, v, 0, 40, hu, 8.8);
      m.box("cream", cu, v, 3, 4.5, hu + 0.3, 9.1); // plinth course
    }
    m.box("grey", 0, v, 14, 40, P + 0.01, 8.8);
    m.windows(rect(0, v, HW, 8.8).front, { y0: 18, y1: 26, w: 2.4, count: 5, margin: 3, arch: true, trim: "cream" });
    m.windows(rect(0, v, HW, 8.8).back, { y0: 18, y1: 26, w: 2.4, count: 5, margin: 3, arch: true, trim: "cream" });
    // the upper tower and its turrets
    m.box("grey", 0, v, 40, 49, HW - 1, 8.5);
    m.windows(rect(0, v, HW - 1, 8.5).front, { y0: 42, y1: 47, w: 2.2, count: 5, margin: 3, arch: true, trim: "cream" });
    m.windows(rect(0, v, HW - 1, 8.5).back, { y0: 42, y1: 47, w: 2.2, count: 5, margin: 3, arch: true, trim: "cream" });
    for (const t of [-1, 1] as const)
      for (const q of [-1, 1] as const) {
        m.box("grey", t * (HW - 3), v + q * 6.2, 49, 55, 2.2, 2.2);
        m.frustum("tin", t * (HW - 3), v + q * 6.2, 55, 64, 2.7, 2.7, 0.2, 0.2, false);
      }
    m.gable("tin", "grey", 0, v, 49, HW - 7, 6.5, 8, false);
  }
  // the high-level walkway between the towers at 42..44.6 m (blue box girder, glazed sides)
  m.box("blue", 0, 0, 42, 44.6, 7.2, towerV - 9);
  m.box("glass", -7.3, 0, 42.4, 44.2, 0.05, towerV - 10);
  m.box("glass", 7.3, 0, 42.4, 44.2, 0.05, towerV - 10);
  // the side spans: an abutment tower at each end, a suspension chain either side (abutment top to tower top),
  // suspenders to the deck and a blue truss beside the road
  for (const s of [-1, 1] as const) {
    const v = s * 117;
    for (const t of [-1, 1] as const) {
      const x = t * (HW - 3);
      m.box("grey", x, v, 0, 18, 3.8, 4.5);
      m.frustum("tin", x, v, 18, 24, 4.2, 4.8, 0.2, 0.2, false);
      const pts: V3[] = [];
      for (let k = 0; k <= 6; k++) {
        const f = k / 6;
        pts.push([x, 24 + (50 - 24) * f - 5 * Math.sin(Math.PI * f), v + (s * towerV - v) * f]);
      }
      for (let k = 0; k < 6; k++) beam(m, "blue", pts[k]!, pts[k + 1]!, 1.1, 1.1);
      for (let k = 1; k < 6; k++) {
        const p = pts[k]!;
        m.box("blue", p[0], p[2], 8.8, p[1], 0.16, 0.16);
      }
      m.box("blue", t * (P + 0.8), (v + s * towerV) / 2, 7.4, 9.1, 0.4, Math.abs(v - s * towerV) / 2 - 6);
    }
  }
}

/**
 * London Eye (Marks Barfield, 2000), on the south bank. Real: 135 m tall, the wheel 120 m across (hub 75 m), 32 sealed
 * egg capsules on the outer rim, 16 m span A-frame on the land side. Frame: the wheel stands in the u-y plane; the capsules
 * are on the river side (-v), the A-frame legs on the bank side (+v).
 */
export function londonEye(m: M): void {
  const R = 60;
  const hub = 75;
  const rimV = -1.8;
  const N = 48;
  const pt = (k: number, r: number, v: number): V3 => {
    const a = (k / N) * TAU;
    return [r * Math.cos(a), hub + r * Math.sin(a), v];
  };
  for (const v of [-1.2, 1.2]) {
    for (let k = 0; k < N; k++) beam(m, "white", pt(k, R, rimV + v), pt(k + 1, R, rimV + v), 1.5, 1.5);
  }
  // spokes: 16 cable pairs hub to rim (thin white beams)
  for (let k = 0; k < N; k += 3) {
    beam(m, "white", [0, hub, -1.4], pt(k, R, rimV - 1.2), 0.25, 0.25);
    beam(m, "white", [0, hub, 1.4], pt(k, R, rimV + 1.2), 0.25, 0.25);
  }
  // the hub and the cantilever spindle
  cyl(m, "tin", 0, 0, hub - 4, hub + 4, 3, 10);
  m.lathe(
    "tin",
    0,
    0,
    [
      [3, hub - 4],
      [3, hub + 4],
      [0, hub + 4],
    ],
    10,
  );
  // 32 capsules on the river side: glass egg (a box) with a white frame
  for (let k = 0; k < 32; k++) {
    const a = (k / 32) * TAU;
    const x = (R + 3.6) * Math.cos(a);
    const y = hub + (R + 3.6) * Math.sin(a);
    m.box("glass", x, rimV - 3.6, y - 2.2, y + 2.2, 2.2, 3.4);
    m.box("white", x, rimV - 3.6, y + 2.2, y + 2.5, 2.3, 3.5);
  }
  // the A-frame: two legs from the hub to the ground behind the wheel, and the back stay
  for (const t of [-1, 1] as const) {
    beam(m, "tin", [t * 1.2, hub, 2.2], [t * 8, 0.8, 12], 2.2, 2.2);
  }
  beam(m, "tin", [0, hub, 2.2], [0, 0.8, 12.5], 1.6, 1.6);
  m.box("grey", 0, 11, 0, 1.2, 13, 2.8); // the boarding pier
}

/**
 * Nelson's Column (Railton, 1843) in Trafalgar Square. Real: 51.6 m: a granite pedestal ~ 5.3 m square, bronze reliefs and
 * four Landseer lions on the plinth, the fluted Corinthian column 29 m (shaft 3.4 m at the base), the bronze capital 3 m, the
 * 5.5 m statue on top. Steps 11 m square.
 */
export function nelsonsColumn(m: M): void {
  m.box("grey", 0, 0, 0, 1.2, 6.1, 6.1); // the steps
  m.box("grey", 0, 0, 1.2, 2.4, 5.2, 5.2);
  m.box("grey", 0, 0, 2.4, 9.6, 2.85, 2.85); // the pedestal
  m.box("copper", 0, 0, 5, 7.2, 2.95, 2.95, false); // bronze relief band
  for (const s of [-1, 1] as const)
    for (const t of [-1, 1] as const) {
      m.box("tin", s * 4.4, t * 4.4, 1.2, 3.4, 0.8, 1.3); // the lions
      m.box("tin", s * 4.4, t * 4.4, 3.4, 4.2, 0.65, 0.65);
    }
  m.lathe(
    "grey",
    0,
    0,
    [
      [1.9, 9.6],
      [1.75, 12],
      [1.55, 40],
      [1.55, 41.7],
    ],
    16,
  );
  m.lathe(
    "copper",
    0,
    0,
    [
      [1.55, 41.7],
      [2.3, 43.5],
      [2.4, 44.6],
      [0, 44.6],
    ],
    16,
  );
  m.box("copper", 0, 0, 44.6, 47.4, 0.7, 0.7);
  m.lathe(
    "grey",
    0,
    0,
    [
      [1, 44.6],
      [0.8, 49.6],
      [0.2, 51.6],
    ],
    8,
  );
}

/**
 * Westminster Abbey: west front (Hawksmoor's towers, 1745). Real: 160 m long, the nave 31 m high and 11 m wide inside, the
 * transepts 70 m across, the west towers 68.5 m, Henry VII's Lady Chapel at the east end. Frame: front west (-v), the nave
 * runs along +v.
 */
export function westminsterAbbey(m: M): void {
  m.box("sand", 0, -32, 0, 31, 10, 40); // the nave
  m.gable("tin", "sand", 0, -32, 31, 10.5, 40, 8, true);
  m.box("sand", 0, -32, 0, 14, 17, 38); // the aisles
  m.windows(rect(0, -32, 17, 38).right, { y0: 3, y1: 12, w: 2.6, pitch: 7, arch: true, trim: "cream" });
  m.windows(rect(0, -32, 17, 38).left, { y0: 3, y1: 12, w: 2.6, pitch: 7, arch: true, trim: "cream" });
  // flying buttress piers along the nave
  for (let k = 0; k < 6; k++)
    for (const s of [-1, 1] as const) {
      m.box("grey", s * 18.4, -62 + k * 12, 0, 20, 0.9, 1.1);
      beam(m, "grey", [s * 17.8, 22, -62 + k * 12], [s * 10.6, 29, -62 + k * 12], 1, 1.3);
    }
  m.box("sand", 0, 10, 0, 31, 35, 11); // the transept crossing, v in [-1, 21]
  m.gable("tin", "sand", 0, 10, 31, 35.5, 11, 7, false);
  m.windows(rect(0, 10, 35, 11).right, { y0: 6, y1: 24, w: 5, count: 2, margin: 3, arch: true, trim: "cream" });
  m.windows(rect(0, 10, 35, 11).left, { y0: 6, y1: 24, w: 5, count: 2, margin: 3, arch: true, trim: "cream" });
  m.box("sand", 0, 40, 0, 30, 9.5, 19); // the choir and sanctuary
  m.gable("tin", "sand", 0, 40, 30, 10, 19, 7, true);
  // Henry VII's Lady Chapel: a lower block with five polygonal turrets
  m.box("sand", 0, 66, 0, 20, 8.5, 12);
  m.gable("tin", "sand", 0, 66, 20, 9, 12, 4, true);
  for (let k = 0; k < 4; k++)
    for (const s of [-1, 1] as const) m.pinnacle(s * 8.8, 57 + k * 7, 18, 3.5, 1.0, "grey", "tin");
  m.lathe(
    "sand",
    0,
    74,
    [
      [8.5, 0],
      [8.5, 20],
      [0, 20],
    ],
    10,
    { a0: -Math.PI / 2, a1: Math.PI / 2 },
  );
  // the west front: the great window and the two towers
  m.box("sand", 0, -72, 0, 30, 17, 7.5);
  m.windows(rect(0, -72, 17, 7.5).front, { y0: 9, y1: 27, w: 8, count: 1, margin: 8, arch: true, trim: "cream" });
  m.windows(rect(0, -72, 17, 7.5).front, { y0: 1.5, y1: 8, w: 4, count: 1, margin: 8, arch: true, trim: "cream" });
  m.frustum("sand", 0, -72, 30, 37, 12, 7.5, 9, 6.5, false);
  for (const s of [-1, 1] as const) {
    const x = s * 11;
    m.box("sand", x, -72, 0, 46, 6.8, 7.4);
    m.windows(rect(x, -72, 6.8, 7.4).front, { y0: 10, y1: 18, w: 2.4, count: 1, margin: 2.2, arch: true, trim: "cream" });
    m.windows(rect(x, -72, 6.8, 7.4).front, { y0: 27, y1: 33, w: 2.4, count: 1, margin: 2.2, arch: true, trim: "cream" });
    m.box("cream", x, -72, 46, 47.5, 7.3, 7.9);
    m.box("sand", x, -72, 47.5, 58, 6, 6.6);
    m.slits(x, -72, 6, 49, 57, 8, 6, 2.2, 1);
    m.box("cream", x, -72, 58, 59.2, 6.4, 7);
    m.box("sand", x, -72, 59.2, 64, 4.6, 5);
    for (const q of [-1, 1] as const)
      for (const r of [-1, 1] as const) m.pinnacle(x + q * 6, -72 + r * 6.6, 59.2, 3, 0.7, "sand", "tin");
    m.frustum("tin", x, -72, 64, 68.5, 4.2, 4.6, 1.2, 1.2, false);
  }
}

/**
 * St Paul's Cathedral (Wren, 1710). Real: 158 m long (the west front to the apse), the nave 28 m high, the transepts 75 m
 * across, the west front 36 m wide with two 65 m towers and a two-storey portico of paired columns, the dome 111 m to the
 * top of the cross (the peristyle drum 34 m across, the lead dome, the stone lantern 15 m, the gilt ball and cross). Frame:
 * front west (-v), the nave runs along +v, the dome at the crossing.
 */
export function stPauls(m: M): void {
  const cz = -6; // the crossing
  // the nave, choir and aisles
  m.box("cream", 0, -38, 0, 28, 14, 33);
  m.gable("tin", "cream", 0, -38, 28, 14.5, 33, 5, true);
  m.box("cream", 0, -36, 0, 18, 22, 31);
  m.windows(rect(0, -36, 22, 31).right, { y0: 2, y1: 9, w: 2.4, pitch: 6.2, arch: true, trim: "cream" });
  m.windows(rect(0, -36, 22, 31).right, { y0: 11, y1: 16, w: 2, pitch: 6.2, arch: true, trim: "cream" });
  m.windows(rect(0, -36, 22, 31).left, { y0: 2, y1: 9, w: 2.4, pitch: 6.2, arch: true, trim: "cream" });
  m.windows(rect(0, -36, 22, 31).left, { y0: 11, y1: 16, w: 2, pitch: 6.2, arch: true, trim: "cream" });
  m.box("cream", 0, 38, 0, 28, 14, 38);
  m.gable("tin", "cream", 0, 38, 28, 14.5, 38, 5, true);
  m.box("cream", 0, 38, 0, 18, 22, 36);
  m.lathe(
    "cream",
    0,
    76,
    [
      [14, 0],
      [14, 28],
      [0, 28],
    ],
    12,
    { a0: -Math.PI / 2, a1: Math.PI / 2 },
  ); // the apse
  // the transepts
  m.box("cream", 0, cz, 0, 28, 43, 11);
  m.gable("tin", "cream", 0, cz, 28, 43.5, 11, 5, false);
  m.windows(rect(0, cz, 43, 11).right, { y0: 4, y1: 12, w: 2.6, count: 3, margin: 2.5, arch: true, trim: "cream" });
  m.windows(rect(0, cz, 43, 11).left, { y0: 4, y1: 12, w: 2.6, count: 3, margin: 2.5, arch: true, trim: "cream" });
  // the dome
  const dr = 17;
  m.lathe(
    "cream",
    0,
    cz,
    [
      [dr + 1.5, 28],
      [dr + 1.5, 49],
      [0, 49],
    ],
    32,
  ); // the peristyle drum
  colonnade(m, "cream", 0, cz, dr + 1.4, 30, 47, 32, 0.55); // the 32 columns of the peristyle
  m.lathe(
    "cream",
    0,
    cz,
    [
      [dr + 2.4, 47],
      [dr + 2.4, 49.2],
      [0, 49.2],
    ],
    32,
  ); // the entablature
  cyl(m, "cream", 0, cz, 49.2, 55, dr - 1.6, 32); // the attic
  m.lathe(
    "grey",
    0,
    cz,
    [
      [dr - 1.6, 55],
      [dr - 1.9, 60],
      [dr - 4.8, 70],
      [dr - 9, 79],
      [dr - 13.2, 85],
      [2.6, 88.6],
    ],
    32,
    { smooth: true },
  ); // the lead dome
  for (let k = 0; k < 16; k++) {
    const a = (k / 16) * TAU;
    beam(
      m,
      "cream",
      [Math.cos(a) * (dr - 1.4), 56, cz + Math.sin(a) * (dr - 1.4)],
      [Math.cos(a) * 2.9, 88, cz + Math.sin(a) * 2.9],
      0.35,
      0.35,
    );
  }
  cyl(m, "cream", 0, cz, 88.6, 99, 3.4, 12); // the lantern
  colonnade(m, "cream", 0, cz, 3.4, 90, 98.5, 8, 0.4);
  m.lathe(
    "gold",
    0,
    cz,
    [
      [1.2, 99],
      [1.9, 100.4],
      [0, 101.8],
    ],
    10,
    { smooth: true },
  ); // the ball
  m.box("gold", 0, cz, 101.8, 111, 0.35, 0.35);
  m.box("gold", 0, cz, 106, 107.2, 1.7, 0.35);
  // the west front: the portico (paired columns), its pediment, and the two towers
  m.box("cream", 0, -73.5, 0, 24, 15, 5.5);
  for (let k = 0; k < 8; k++)
    for (const d of [-0.9, 0.9]) m.box("cream", -13 + k * 3.7 + d, -79.3, 0, 22, 0.75, 0.75);
  m.gable("cream", "cream", 0, -77, 24, 15.5, 4.2, 4.4, false);
  m.box("cream", 0, -76.8, 24, 25.2, 15.8, 4.6);
  m.box("cream", 0, -73.5, 24, 34, 11, 5.4); // the upper order and its pediment behind
  m.gable("cream", "cream", 0, -73.5, 34, 11.5, 5.4, 4.4, false);
  for (const s of [-1, 1] as const) {
    const x = s * 24;
    m.box("cream", x, -69, 0, 45, 6.6, 8.2);
    m.windows(rect(x, -69, 6.6, 8.2).front, { y0: 10, y1: 18, w: 2.2, count: 1, margin: 2.2, arch: true, trim: "cream" });
    m.windows(rect(x, -69, 6.6, 8.2).front, { y0: 26, y1: 34, w: 2.2, count: 1, margin: 2.2, arch: true, trim: "cream" });
    m.box("cream", x, -69, 45, 46.4, 7.3, 8.8);
    m.box("cream", x, -69, 46.4, 56, 5.4, 6.4); // the belfry
    colonnade(m, "cream", x, -69, 5, 47, 55.5, 4, 0.5);
    m.lathe(
      "grey",
      x,
      -69,
      [
        [5.2, 56],
        [4.2, 60],
        [1.8, 63],
        [0.2, 65],
      ],
      12,
      { smooth: true },
    );
    for (const q of [-1, 1] as const)
      for (const r of [-1, 1] as const) m.pinnacle(x + q * 6, -69 + r * 7, 45, 5, 0.8, "cream", "grey");
  }
}

/**
 * The Monument to the Great Fire (Wren and Hooke, 1677). Real: 61.6 m tall (the height of its distance from the bakery),
 * the Doric column 37 m, the plinth 12.2 m square and 12 m tall, the cage and the gilt flaming urn on top (the balcony at 48 m).
 */
export function monument(m: M): void {
  m.box("grey", 0, 0, 0, 12, 3.2, 3.2);
  m.box("cream", 0, 0, 12, 13, 3.5, 3.5);
  m.lathe(
    "cream",
    0,
    0,
    [
      [2.25, 13],
      [2.1, 25],
      [1.95, 46],
      [2.5, 46.6],
    ],
    16,
  );
  m.box("tin", 0, 0, 46.6, 47.3, 2.7, 2.7); // the balcony slab
  for (let k = 0; k < 16; k++) {
    const a = (k / 16) * TAU;
    m.box("tin", Math.cos(a) * 2.5, Math.sin(a) * 2.5, 47.3, 48.6, 0.12, 0.12);
  }
  cyl(m, "cream", 0, 0, 47.3, 55, 1.6, 12);
  m.lathe(
    "gold",
    0,
    0,
    [
      [1.6, 55],
      [1.2, 56.5],
      [1.9, 58],
      [1.2, 60.2],
      [0.1, 61.6],
    ],
    12,
    { smooth: true },
  );
}

/**
 * County Hall (Knott and Norwich, 1922), the south bank river front. Real: ~230 m along the river, 6 storeys (about 30 m to the
 * eaves), Portland stone over a granite base, a colonnaded river front, the green copper roofs. Frame: front east (the
 * river), +u north.
 */
export function countyHall(m: M): void {
  m.box("cream", 0, -41, 0, 30, 110, 9);
  m.box("grey", 0, -41, 0, 5, 110.3, 9.3);
  m.frustum("copper", 0, -41, 30, 36, 110, 9, 104, 4, true);
  const f = rect(0, -41, 110, 9).front;
  m.windows(f, { y0: 6.5, y1: 12, w: 2.2, count: 56, margin: 3, arch: false, trim: "cream" });
  m.windows(f, { y0: 14, y1: 20, w: 2.2, count: 56, margin: 3, arch: false, trim: "cream" });
  m.windows(f, { y0: 22, y1: 28, w: 2.2, count: 56, margin: 3, arch: false, trim: "cream" });
  m.pilasters(f, "cream", 14, 3, 2.4, 0.9, 5, 30, "cream");
  // the central block of the river front and its pediment end blocks
  m.box("cream", 0, -33, 0, 36, 24, 9);
  m.frustum("copper", 0, -33, 36, 42, 24, 9, 12, 3, true);
  for (const s of [-1, 1] as const) {
    m.box("cream", s * 103, -20, 0, 32, 9, 22);
    m.frustum("copper", s * 103, -20, 32, 38, 9, 22, 5, 14, true);
  }
  // the rear ranges round the courtyard
  m.box("cream", 0, 38, 0, 28, 98, 12);
  m.frustum("copper", 0, 38, 28, 33, 98, 12, 92, 7, true);
  for (const s of [-1, 1] as const) {
    m.box("cream", s * 103, 20, 0, 30, 9, 28);
  }
  m.box("cream", 0, 0, 0, 26, 94, 8);
  m.frustum("copper", 0, 0, 26, 31, 94, 8, 88, 3, true);
}

/**
 * The National Gallery (Wilkins, 1838), the north side of Trafalgar Square. Real: the facade ~ 140 m (the whole building 190 m with
 * the later east and west ranges), Portland stone, the central Corinthian portico of 8 columns and its pediment, the small
 * dome and the two end pavilions, 16-24 m to the main cornice. Frame: front south, +u west.
 */
export function nationalGallery(m: M): void {
  const cz = -40;
  m.box("cream", 0, cz, 0, 19, 95, 20);
  m.box("grey", 0, cz, 0, 4, 95.3, 20.3);
  m.gable("tin", "cream", 0, cz, 19, 95, 20, 3.5, false);
  const f = rect(0, cz, 95, 20).front;
  m.windows(f, { y0: 5.5, y1: 11, w: 2.3, count: 36, margin: 3, arch: true, trim: "cream" });
  m.windows(f, { y0: 13, y1: 17, w: 1.8, count: 36, margin: 3, arch: false, trim: "cream" });
  m.pilasters(f, "cream", 36, 3, 0.8, 0.5, 4, 19, "cream");
  // the portico: eight columns, a pediment, steps
  m.box("cream", 0, -62, 0, 1.4, 16, 5);
  for (let k = 0; k < 8; k++) m.box("cream", -10.5 + k * 3, -66.5, 1.4, 18, 0.65, 0.65);
  m.gable("cream", "cream", 0, -63, 18, 12.5, 5, 4.2, false);
  m.box("cream", 0, -63, 18, 19.6, 13, 5.2);
  m.windows(rect(0, -62, 11, 5).front, { y0: 5, y1: 13, w: 2.4, count: 4, margin: 2, arch: false, trim: "cream" });
  // the two end pavilions (the east and west frontages), slightly taller
  for (const s of [-1, 1] as const) {
    m.box("cream", s * 84, -48, 0, 24, 9.5, 12);
    m.windows(rect(s * 84, -48, 9.5, 12).front, { y0: 6, y1: 13, w: 2.4, count: 3, margin: 1.5, arch: true, trim: "cream" });
    m.gable("tin", "cream", s * 84, -48, 24, 9.5, 12, 3, false);
  }
  // the dome behind the portico
  const dz = -20;
  m.box("cream", 0, dz, 19, 24, 9.5, 9.5);
  cyl(m, "cream", 0, dz, 24, 28, 8.4, 16);
  colonnade(m, "cream", 0, dz, 8.3, 24.5, 27.5, 12, 0.35);
  m.lathe(
    "grey",
    0,
    dz,
    [
      [8.4, 28],
      [7.6, 32],
      [4.6, 36],
      [1.2, 38],
    ],
    16,
    { smooth: true },
  );
  m.box("gold", 0, dz, 38, 41, 0.2, 0.2);
  // the rear ranges (the galleries) behind
  m.box("cream", 0, 30, 0, 14, 80, 30);
  m.gable("tin", "cream", 0, 30, 14, 80, 30, 4, false);
}

/**
 * Tate Modern, the former Bankside Power Station (Scott, 1952). Real: the brick turbine block ~ 200 m long and 35 m high, the
 * glazed light-strip roof, the central chimney 99 m (a 4.4 m square shaft tapering, with a pale concrete top), the Blavatnik
 * extension (2016): a 64 m stepped brick pyramid at the back. Frame: front north (the river), +u east.
 */
export function tateModern(m: M): void {
  m.box("brick", 0, -8, 0, 33, 82, 22);
  const f = rect(0, -8, 82, 22).front;
  for (const [y0, y1] of [
    [4, 12],
    [14, 22],
    [24, 31],
  ] as const) {
    m.windows(f, { y0, y1, w: 1.7, count: 38, margin: 3, arch: false });
    m.windows(rect(0, -8, 82, 22).back, { y0, y1, w: 1.7, count: 38, margin: 3, arch: false });
  }
  m.box("grey", 0, -8, 0, 3, 82.3, 22.3); // the base course
  m.box("glass", 0, -8, 33, 36, 82, 6); // the light-strip on the roof
  m.box("brick", 0, -8, 33, 34, 82.2, 22.2);
  // the chimney
  m.frustum("brick", 0, -8, 33, 92, 4.6, 4.6, 3.6, 3.6, false);
  m.frustum("cream", 0, -8, 92, 99, 3.8, 3.8, 3.3, 3.3, true);
  m.box("glass", 0, -8, 96, 98, 3.4, 3.4);
  // the Switch House pyramid at the back
  m.frustum("brick", 0, 38, 0, 24, 52, 22, 40, 16, true);
  m.frustum("brick", 0, 38, 24, 64, 40, 16, 26, 9, true);
  m.windows(rect(0, 38, 50, 21).back, { y0: 5, y1: 20, w: 1.4, count: 12, margin: 3, arch: false });
  shiftV(m, -14.85); // centre the long block and the Switch House in the frame
}

/**
 * The Shard (Piano, 2012). Real: 310 m (95 storeys), a glass pyramid of splayed shards, the base ~ 60 m on a side, the shards
 * closing at 224-295 m and the 66 m spire, pale glass with a steel spire. Frame: front north.
 */
export function shard(m: M): void {
  m.box("grey", 0, 0, 0, 7, 40, 30); // the podium and the London Bridge station roof at its foot
  const base = 28;
  const top = 4.5;
  const y7 = 7;
  const H = 224;
  const bands = 40;
  for (let k = 0; k < bands; k++) {
    const y0 = y7 + ((H - y7) * k) / bands;
    const y1 = y7 + ((H - y7) * (k + 1)) / bands;
    const h0 = base + (top - base) * ((y0 - y7) / (H - y7));
    const h1 = base + (top - base) * ((y1 - y7) / (H - y7));
    m.frustum(k % 2 === 0 ? "white" : "glass", 0, 0, y0, y1, h0, h0 * 0.92, h1, h1 * 0.92, false);
  }
  // the shards at the top: three leaning blades of different heights
  for (const [dx, dz, h, r] of [
    [-2, 1, 276, 3],
    [2, -1, 296, 2.6],
    [0, 2.5, 286, 2.4],
  ] as const)
    m.frustum("white", dx, dz, 231, h, r, r, 0.4, 0.4, false);
  m.frustum("tin", 0, 0, 296, 310, 1.6, 1.6, 0.1, 0.1, false); // the spire
}

/**
 * 30 St Mary Axe, "the Gherkin" (Foster, 2004), a skyline silhouette. Real: 180 m, 41 storeys, 56 m across at its widest
 * (60 m up), the glass lens cap, the diagonal grid of dark bands.
 */
export function gherkin(m: M): void {
  m.box("grey", 0, 0, 0, 6, 28, 28);
  const prof: [number, number][] = [
    [18, 6],
    [25, 24],
    [28, 55],
    [27, 80],
    [22, 112],
    [15, 142],
    [8, 164],
    [3.5, 176],
    [0, 180],
  ];
  for (let k = 0; k + 1 < prof.length; k++)
    m.lathe(k % 2 === 0 ? "white" : "glass", 0, 0, [prof[k]!, prof[k + 1]!], 24, { smooth: true });
}

// ------------------------------------------------------------------------------------------------ second batch

/** Moves a finished model along v (to centre an asymmetric building in its frame). */
export function shiftV(m: M, dv: number): void {
  for (const k of Object.keys(m.s) as LandmarkMat[]) {
    const p = m.s[k].pos;
    for (let i = 2; i < p.length; i += 3) p[i] = p[i]! + dv;
  }
}

/** A plan polygon (u, v) extruded from y0 to y1: sides and a top. */
function prism(m: M, mat: LandmarkMat, plan: [number, number][], y0: number, y1: number): void {
  let cu = 0;
  let cv = 0;
  for (const p of plan) {
    cu += p[0] / plan.length;
    cv += p[1] / plan.length;
  }
  const ref: V3 = [cu, (y0 + y1) / 2, cv];
  for (let i = 0; i < plan.length; i++) {
    const a = plan[i]!;
    const b = plan[(i + 1) % plan.length]!;
    m.face(
      mat,
      [
        [a[0], y0, a[1]],
        [b[0], y0, b[1]],
        [b[0], y1, b[1]],
        [a[0], y1, a[1]],
      ],
      ref,
    );
  }
  m.face(
    mat,
    plan.map((p) => [p[0], y1, p[1]] as V3),
    ref,
  );
}

/**
 * Somerset House (Chambers, 1776-96): a quadrangle of four ranges round a court, 135 x 105 m outside, the river front on a
 * 9 m rusticated terrace, four storeys to ~22 m, the Strand block with a central pediment and a small dome. Frame: front
 * (the river terrace) -v, the Strand block at +v.
 */
export function somersetHouse(m: M): void {
  const hu = 67;
  const hv = 52;
  const wing = 18;
  m.box("cream", 0, -hv + wing / 2, 0, 22, hu, wing / 2); // river range
  m.box("cream", 0, hv - wing / 2, 0, 24, hu, wing / 2); // Strand range
  for (const s of [-1, 1] as const) m.box("cream", s * (hu - wing / 2), 0, 0, 22, wing / 2, hv - wing);
  m.box("grey", 0, -hv + 1, 0, 9, hu, 1); // the rusticated terrace wall
  m.box("grey", 0, -hv - 3, 0, 3, hu, 2);
  const f = rect(0, -hv + wing / 2, hu, wing / 2).front;
  for (const [y0, y1] of [
    [10, 15],
    [16.5, 20.5],
  ] as const)
    m.windows(f, { y0, y1, w: 2, count: 24, margin: 4, arch: false, trim: "cream" });
  for (const [y0, y1] of [
    [4, 8],
    [11, 17],
    [18.5, 22],
  ] as const)
    m.windows(rect(0, hv - wing / 2, hu, wing / 2).back, { y0, y1, w: 2, count: 24, margin: 4, arch: y0 < 10, trim: "cream" });
  m.gable("cream", "cream", 0, hv - wing / 2, 24, 14, wing / 2 + 0.4, 5, false); // the pediment
  m.lathe(
    "tin",
    0,
    hv - wing / 2,
    [
      [7, 24],
      [6, 29],
      [3, 33],
      [0.3, 35],
    ],
    14,
    { smooth: true },
  ); // the dome over the Strand block
  for (const s of [-1, 1] as const) m.pinnacle(s * (hu - 3), -hv + 4, 22, 3, 1.2, "cream", "tin");
}

/** Cleopatra's Needle (1878 on the Embankment): 21 m rose granite obelisk (tapering 2.2 to 1.5 m, pyramidion), on a 3 m
 *  plinth, with two bronze sphinxes. Frame: the sphinxes at +/-v. */
export function cleopatrasNeedle(m: M): void {
  m.box("grey", 0, 0, 0, 1.2, 2.6, 2.6);
  m.box("grey", 0, 0, 1.2, 3, 1.6, 1.6);
  m.frustum("sand", 0, 0, 3, 19.5, 1.1, 1.1, 0.7, 0.7, false);
  m.frustum("sand", 0, 0, 19.5, 21, 0.7, 0.7, 0.05, 0.05, false);
  for (const s of [-1, 1] as const) {
    m.box("tin", 0, s * 3.4, 0, 2.6, 0.8, 1.7);
    m.box("tin", 0, s * 3.4 + s * 0.9, 2.6, 4, 0.55, 0.55);
  }
}

/**
 * HMS Belfast (1938), Town-class cruiser moored in the Pool of London: 187 m long, 19 m beam, 50 m to the mast head, two
 * funnels, four triple 6-inch turrets, a bridge block. Frame: along v, the bow at +v.
 */
export function hmsBelfast(m: M): void {
  const hull: [number, number][] = [
    [-8.5, -93],
    [8.5, -93],
    [9.5, -40],
    [9.5, 40],
    [6, 76],
    [0, 93],
    [-6, 76],
    [-9.5, 40],
    [-9.5, -40],
  ];
  prism(m, "grey", hull, 0, 9);
  prism(
    m,
    "grey",
    hull.map(([u, v]) => [u * 0.84, v * 0.96] as [number, number]),
    9,
    11,
  );
  m.box("grey", 0, 28, 11, 19, 6, 9); // the bridge
  m.box("white", 0, 28, 19, 22, 5, 7);
  m.box("glass", 0, 18.8, 14, 18, 5.5, 0.1);
  m.box("grey", 0, 22, 22, 24, 3, 3);
  m.lathe(
    "tin",
    0,
    24,
    [
      [1.2, 24],
      [0.9, 48],
      [0.1, 50],
    ],
    8,
  ); // the foremast
  for (const v of [8, -14]) {
    m.box("grey", 0, v, 11, 20, 4, 6);
    m.frustum("tin", 0, v, 20, 27, 3.6, 5.6, 3.2, 5, true); // the funnels
  }
  for (const v of [66, 52, -36, -52]) {
    cyl(m, "tin", 0, v, 11, 14.5, 3.4, 12);
    for (const s of [-1, 0, 1]) m.box("tin", s * 1.1, v + 5 * Math.sign(v), 12.4, 13.6, 0.35, 3);
  }
}

/**
 * The Tower of London: the White Tower (1078, Caen stone) 32 x 36 m and 27 m to the parapet, three square corner turrets and a
 * round one (the north-east) 32 m, inside the inner ward: a curtain wall ~12 m high with a mural tower every ~40 m, 180 x 140 m.
 * Frame: front (the river) -v.
 */
export function towerOfLondon(m: M): void {
  const hu = 90;
  const hv = 70;
  // the curtain wall: four walls 3 m thick
  for (const s of [-1, 1] as const) {
    m.box("grey", s * (hu - 1.5), 0, 0, 12, 1.5, hv);
    m.box("grey", 0, s * (hv - 1.5), 0, 12, hu, 1.5);
  }
  for (let k = 0; k <= 6; k++) {
    const u = -hu + (2 * hu * k) / 6;
    for (const s of [-1, 1] as const) cyl(m, "grey", u, s * (hv - 3), 0, 17, 5.2, 10);
  }
  for (let k = 1; k < 4; k++) for (const s of [-1, 1] as const) cyl(m, "grey", s * (hu - 3), -hv + (2 * hv * k) / 4, 0, 16, 5, 10);
  // the White Tower
  const wu = 16;
  const wv = 18;
  m.box("cream", 6, 6, 0, 27, wu, wv);
  const w = rect(6, 6, wu, wv);
  for (const wall of [w.front, w.back, w.right, w.left]) {
    m.windows(wall, { y0: 8, y1: 12, w: 1.8, count: 4, margin: 4, arch: true, trim: "cream" });
    m.windows(wall, { y0: 17, y1: 21, w: 1.8, count: 4, margin: 4, arch: true, trim: "cream" });
  }
  m.box("cream", 6, 6, 27, 28, wu + 0.5, wv + 0.5);
  m.frustum("tin", 6, 6, 28, 31, wu - 1, wv - 1, wu - 5, wv - 5, true);
  for (const [s, t, round] of [
    [-1, -1, false],
    [1, -1, false],
    [-1, 1, false],
    [1, 1, true],
  ] as const) {
    const cx = 6 + s * (wu - 2);
    const cz = 6 + t * (wv - 2);
    if (round) {
      cyl(m, "cream", cx, cz, 0, 32, 5.6, 14);
      m.lathe(
        "tin",
        cx,
        cz,
        [
          [5.6, 32],
          [3, 35],
          [0.2, 37],
        ],
        14,
      );
    } else {
      m.box("cream", cx, cz, 0, 32, 3.8, 3.8);
      m.frustum("tin", cx, cz, 32, 36, 3.8, 3.8, 0.5, 0.5, false);
      m.box("gold", cx, cz, 36, 38, 0.2, 0.2);
    }
  }
}

/** Horse Guards (Kent, 1750-59): the Whitehall front 60 m by 17 m, 14 m to the eaves, the central block with the arch to the
 *  Parade, a clock tower with a cupola to 31 m, pavilions with pitched roofs. Frame: front (Whitehall) -v. */
export function horseGuards(m: M): void {
  m.box("sand", 0, 0, 0, 12, 30, 8);
  m.box("cream", 0, -7.6, 0, 3.2, 30.4, 0.5);
  for (const s of [-1, 1] as const) {
    m.box("sand", s * 20, 0, 12, 15, 8, 9);
    m.gable("tin", "sand", s * 20, 0, 15, 8.2, 9.2, 4.5, true);
    m.gable("tin", "sand", s * 7, 0, 12, 8.2, 8.2, 3, false);
  }
  m.box("cream", 0, 0, 0, 16, 9, 9.2);
  m.windows(rect(0, 0, 30, 8).front, { y0: 4, y1: 9, w: 2, count: 14, margin: 3, arch: false, trim: "cream" });
  m.box("sand", 0, 1, 16, 22, 4.4, 4.4); // the clock tower
  dial(m, 0, 1, 19.5, 4.4, [0, -1], 1.5);
  m.box("cream", 0, 1, 22, 23, 4.8, 4.8);
  m.lathe(
    "copper",
    0,
    1,
    [
      [3.6, 23],
      [3, 26],
      [1.4, 29],
      [0.1, 31],
    ],
    10,
    { smooth: true },
  );
}

/** Admiralty Arch (Webb, 1912): a Portland stone range 120 m long and 20 m high with the arch of the Mall (a central
 *  passage 5 m wide, 12 m to the soffit) between two blocks. Frame: front (Trafalgar Square) -v; the passage is +/-6 m of u = 0. */
export function admiraltyArch(m: M): void {
  for (const s of [-1, 1] as const) {
    m.box("cream", s * 33, 0, 0, 20, 27, 14);
    m.windows(rect(s * 33, 0, 27, 14).front, { y0: 6, y1: 10, w: 2, count: 8, margin: 3, arch: false, trim: "cream" });
    m.windows(rect(s * 33, 0, 27, 14).front, { y0: 13, y1: 17, w: 2, count: 8, margin: 3, arch: false, trim: "cream" });
    m.gable("tin", "cream", s * 33, 0, 20, 27.5, 14.5, 3, true);
  }
  m.box("cream", 0, 0, 12, 21, 6.01, 14); // above the passage
  m.box("grey", 0, -14.2, 12, 13, 6.4, 0.4);
  m.windows(rect(0, 0, 6, 14).front, { y0: 15, y1: 19, w: 2, count: 2, margin: 1, arch: false, trim: "cream" });
}

/** Millennium Bridge (Foster / Arup, 2000): a 325 m, 4 m wide shallow suspension footbridge for pedestrians, two Thames
 *  piers, the cables beside the deck. Frame: along v; the deck 7 m above the base (the river bed). */
export function millenniumBridge(m: M): void {
  const hv = 162;
  const deck = 7;
  m.box("grey", 0, 0, deck - 0.6, deck, 2.2, hv);
  for (const v of [-62, 62]) {
    m.box("grey", 0, v, 0, deck - 0.6, 2.6, 3);
    for (const s of [-1, 1] as const) m.box("grey", s * 3.2, v, deck, deck + 1.8, 0.35, 1.2);
  }
  for (const s of [-1, 1] as const) {
    for (let k = 0; k < 8; k++) {
      const v0 = -hv + (2 * hv * k) / 8;
      const v1 = -hv + (2 * hv * (k + 1)) / 8;
      const y = (v: number): number => deck + 1 + 1.2 * (1 - Math.min(1, Math.abs(v) / hv));
      beam(m, "tin", [s * 3.2, y(v0), v0], [s * 3.2, y(v1), v1], 0.3, 0.3);
    }
  }
}

/** The Cenotaph (Lutyens, 1920): a Portland stone pylon 11 m high, 3.8 x 6.8 m at the base, tapering, with the tomb-chest
 *  on top and the carved flags. Frame: the long side along v. */
export function cenotaph(m: M): void {
  m.box("cream", 0, 0, 0, 1.2, 2.2, 3.4);
  m.frustum("cream", 0, 0, 1.2, 8.6, 1.9, 3, 1.4, 2.4, true);
  m.box("cream", 0, 0, 8.6, 9.3, 1.6, 2.6);
  m.box("cream", 0, 0, 9.3, 11, 1.1, 2.1);
  for (const s of [-1, 1] as const) m.box("tin", s * 1.95, -3.2, 4.5, 9, 0.1, 0.9);
}

/** 20 Fenchurch Street, "the Walkie-Talkie" (Moneo, 2014), skyline: 160 m, 37 floors, narrow at the base (28 x 40 m)
 *  and 38 x 57 m under the sky garden at 35 floors, curved faces; glass and white cladding. */
export function walkieTalkie(m: M): void {
  m.box("grey", 0, 0, 0, 8, 14, 20);
  const bands = 12;
  for (let k = 0; k < bands; k++) {
    const t0 = k / bands;
    const t1 = (k + 1) / bands;
    const w = (t: number): number => 14 + 5 * Math.pow(t, 1.6);
    const d = (t: number): number => 20 + 8.5 * Math.pow(t, 1.6);
    m.frustum(k % 2 ? "white" : "glass", 0, 0, 8 + 140 * t0, 8 + 140 * t1, w(t0), d(t0), w(t1), d(t1), false);
  }
  m.box("grey", 0, 0, 148, 152, 19, 28.5);
  m.box("glass", 0, 0, 152, 160, 18, 27);
  m.box("grey", 0, 0, 160, 161, 19, 28.5);
}

/** 122 Leadenhall Street, "the Cheesegrater" (Rogers, 2014), skyline: 225 m, 48 floors, the whole west face sloping at 10
 *  degrees to a tall steel core on the east; plan 30 x 52 m at the base. Frame: the core at +v. */
export function cheesegrater(m: M): void {
  const hu = 15;
  const prof: [number, number][] = [
    [-26, 0],
    [26, 0],
    [26, 225],
    [-0.5, 225],
  ];
  const ref: V3 = [0, 100, 0];
  m.face(
    "glass",
    [
      [-hu, 0, -26],
      [hu, 0, -26],
      [hu, 225, -0.5],
      [-hu, 225, -0.5],
    ],
    ref,
  );
  m.face(
    "white",
    [
      [hu, 0, 26],
      [-hu, 0, 26],
      [-hu, 225, 26],
      [hu, 225, 26],
    ],
    ref,
  );
  for (const s of [-1, 1] as const)
    m.face(
      "white",
      prof.map(([v, y]) => [s * hu, y, v] as V3),
      ref,
    );
  m.face(
    "grey",
    [
      [-hu, 225, -0.5],
      [hu, 225, -0.5],
      [hu, 225, 26],
      [-hu, 225, 26],
    ],
    ref,
  );
  m.box("grey", 0, 0, 0, 6, hu, 26);
}

/** The BT Tower (1964), skyline: 177 m (191 m with the mast), a 7.6 m radius concrete shaft, the drum of aerials and dishes
 *  at 116-136 m, 12.5 m radius, the upper lattice and mast. Frame: plain round tower. */
export function btTower(m: M): void {
  m.lathe(
    "grey",
    0,
    0,
    [
      [9, 0],
      [7.6, 6],
      [7.2, 116],
      [8, 118],
    ],
    18,
  );
  m.lathe(
    "white",
    0,
    0,
    [
      [8, 118],
      [12.2, 119],
      [12.5, 128],
      [12.2, 136],
      [8, 137],
    ],
    18,
  );
  m.lathe(
    "glass",
    0,
    0,
    [
      [12.55, 124],
      [12.55, 127],
    ],
    18,
  );
  m.lathe(
    "grey",
    0,
    0,
    [
      [7.8, 137],
      [6.4, 142],
      [6.4, 158],
    ],
    16,
  );
  m.lathe(
    "white",
    0,
    0,
    [
      [6.5, 150],
      [8.6, 151],
      [8.6, 156],
      [6.4, 157],
    ],
    16,
  );
  m.lathe(
    "tin",
    0,
    0,
    [
      [2.8, 158],
      [1.6, 177],
      [0.4, 192],
    ],
    8,
  );
}

/** A stretch of the Tooley Street railway viaduct (the Victorian brick arches under the London Bridge lines): 60 m of wall 11 m
 *  high and 11 m deep with six blind arches, a cream string course and a brick parapet. Frame: along u, the street front -v. */
export function brickViaduct(m: M): void {
  const hu = 30;
  const hv = 5.5;
  m.box("brick", 0, 0, 0, 9, hu, hv);
  m.box("cream", 0, -hv - 0.1, 8.7, 9.3, hu + 0.2, 0.3); // the string course
  m.box("brick", 0, 0, 9.3, 10.4, hu + 0.2, hv + 0.2); // the parapet
  const n = 6;
  const pitch = (2 * hu) / n;
  const w = pitch * 0.34; // half width of an opening
  const spring = 4.6;
  for (let k = 0; k < n; k++) {
    const u = -hu + pitch * (k + 0.5);
    m.box("tin", u, -hv - 0.06, 0, spring, w, 0.1);
    const ring: V3[] = [];
    for (let a = 0; a <= 8; a++) {
      const t = (a / 8) * Math.PI;
      ring.push([u + w * Math.cos(t), spring + w * 0.9 * Math.sin(t), -hv - 0.16]);
    }
    m.face("tin", ring.reverse(), [u, spring, 0]);
    m.box("cream", u, -hv - 0.1, 0, spring + w * 0.9 + 0.5, w + 0.35, 0.05); // the stone surround, behind the dark opening
  }
}
