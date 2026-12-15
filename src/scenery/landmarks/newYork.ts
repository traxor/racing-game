// New York landmark models (plan v31, map 9 "Five Boroughs"). Pure geometry (no Babylon, no DOM), one triangle soup per
// surface class like the Stockholm landmarks (scenery/LandmarkModels.ts): each kind is authored in real metres in the
// landmark's local frame (u across, v along, y up from the ground, the front is local -Z) and scaled to its spec's footprint
// and `heightScale` (the city scale, 0.9) by `placeLandmark`. Nominal footprints and the collider boxes are in
// src/track/landmarksNewYork.ts; the bridges are in newYorkBridges.ts, the skyline silhouettes in newYorkSkyline.ts, the
// shared building blocks in nyKit.ts. Tiers (draw calls = surface classes used, triangles at full detail; the low model drops
// window floors, trims, ribs and hangers and is about 60% of that): hero <= 8 draws / 26k triangles, secondary <= 6 / 10k,
// skyline <= 4 / 3.5k (NEW_YORK_BUDGET, checked by a unit suite). Night: the `glass` windows glow warm with the facade
// shader's night windows, the `lit` classes (floodlit crowns, signs, clocks) and the LED screens glow (Landmarks.ts).
import type { LandmarkKind } from "../../maps/types";
import { COLONNADE, NEW_YORK_KINDS, colonnadePoints } from "../../track/landmarksNewYork";
import type { NewYorkKind } from "../../track/landmarksNewYork";
import type { V3 } from "../CityGeometry";
import type { LandmarkMat, M } from "../LandmarkModels";
import { brooklynBridge, brooklynDeck, manhattanBridge, manhattanDeck, williamsburgBridge } from "./newYorkBridges";
import { buildSkyline } from "./newYorkSkyline";
import {
  FACE_NORMAL,
  TAU,
  arcPts,
  column,
  extrude,
  facePt,
  floors,
  planWalls,
  pointedArch,
  prismPlan,
  rectWalls,
  stack,
  wallList,
} from "./nyKit";
import type { Tier } from "./nyKit";

export function isNewYorkKind(k: LandmarkKind): k is NewYorkKind {
  return (NEW_YORK_KINDS as readonly string[]).includes(k);
}

// ------------------------------------------------------------------------------------------------ Empire State

/**
 * Empire State Building (1931). Real: 129 x 57 m base on Fifth Avenue, 381 m to the roof, 443 m with the mast; setbacks at
 * 24, 61, 200, 250, 290 and 320 m, the limestone shaft with vertical window strips, the Art Deco crown (floodlit tiers) and
 * the mast.
 */
function empireState(m: M): void {
  const tiers: Tier[] = [
    { y0: 0, y1: 24, hu: 64.5, hv: 28, cornice: 0.6, win: { pitch: 3.2, w: 2.2, floor: 4, y0: 1, y1: 21 } },
    { y0: 24, y1: 61, hu: 64.5, hv: 22, cornice: 0.5, win: { pitch: 3.2, w: 2.2, floor: 4, y0: 25, y1: 58 } },
    { y0: 61, y1: 200, hu: 40, hv: 25, win: { pitch: 3.4, w: 2.4, floor: 4, y0: 62, y1: 198 } },
    { y0: 200, y1: 250, hu: 34, hv: 20, cornice: 0.4, win: { pitch: 3.4, w: 2.4, floor: 4, y0: 201, y1: 247 } },
    { y0: 250, y1: 290, hu: 28, hv: 16, cornice: 0.4, win: { pitch: 3.4, w: 2.4, floor: 4, y0: 251, y1: 287 } },
    { y0: 290, y1: 320, hu: 22, hv: 11.5, cornice: 0.5, win: { pitch: 3.4, w: 2.4, floor: 4, y0: 291, y1: 317 } },
  ];
  stack(m, "grey", 0, 0, tiers);
  // the crown, floodlit
  m.box("lit", 0, 0, 320, 332, 14, 8, true);
  m.frustum("lit", 0, 0, 332, 354, 14, 8, 9.5, 5.5);
  m.box("lit", 0, 0, 354, 358, 8, 4.8, true);
  m.frustum("lit", 0, 0, 358, 381, 6.2, 3.8, 3.2, 2.2);
  m.frustum("steel", 0, 0, 381, 443, 1.5, 1.5, 0.35, 0.35, false);
  m.box("lit", 0, 0, 436, 443, 0.5, 0.5, true);
}

// ------------------------------------------------------------------------------------------------ Chrysler

/**
 * Chrysler Building (1930). Real: 61 m square base, 319 m to the spire tip; white and grey brick shaft with setbacks at
 * 61, 100 and 155 m, steel eagle gargoyles on the 61st floor corners, hubcap ornaments lower down, and the crown of seven
 * nested stainless-steel arches with triangular windows over a tapering steel mass, then the needle spire.
 */
function chrysler(m: M): void {
  const tiers: Tier[] = [
    { y0: 0, y1: 61, hu: 31, hv: 31, cornice: 0.5, win: { pitch: 3.5, w: 2.2, floor: 3.8, y0: 1, y1: 58 } },
    { y0: 61, y1: 100, hu: 26, hv: 26, cornice: 0.4, win: { pitch: 3.5, w: 2.2, floor: 3.8 } },
    { y0: 100, y1: 155, hu: 22, hv: 22, cornice: 0.4, win: { pitch: 3.5, w: 2.2, floor: 3.8 } },
    { y0: 155, y1: 185, hu: 18, hv: 18, cornice: 0.8, win: { pitch: 3.5, w: 2.2, floor: 3.8 } },
  ];
  stack(m, "cream", 0, 0, tiers);
  for (const sx of [-1, 1])
    for (const sz of [-1, 1]) {
      m.box("steel", sx * 26, sz * 26, 94, 100, 1.4, 1.4, true); // hubcap ornaments
      // eagle gargoyle: body, neck, head and beak jutting out of the corner
      const h = Math.atan2(sx, sz);
      const out = (d: number): [number, number] => [sx * 18 + Math.sin(h) * d, sz * 18 + Math.cos(h) * d];
      m.boxRot("steel", ...out(2.4), 169, 174, 0.9, 2.6, h, true);
      m.boxRot("steel", ...out(4.6), 172, 177, 0.45, 1.3, h, true);
      m.frustum("steel", ...out(6.4), 173.2, 174.8, 0.35, 0.35, 0.05, 0.05, false);
    }
  // the crown: a tapering steel mass, seven nested arch ribs per face with triangular windows
  const wAt = (y: number): number => 14 - (11.5 * (Math.min(y, 282) - 190)) / 92;
  m.box("steel", 0, 0, 185, 190, 14.4, 14.4, true);
  m.frustum("steel", 0, 0, 190, 282, 14, 14, 2.5, 2.5);
  const segs = m.opt.detail ? 10 : 6;
  const nWin = m.opt.detail ? 8 : 5;
  for (let f = 0; f < 4; f++) {
    for (let k = 0; k < 7; k++) {
      const yk = 192 + 12.8 * k;
      const r = wAt(yk) + 0.3;
      const pt = (a: number, rr: number, d: number): V3 => {
        const y = yk + rr * Math.sin(a);
        return facePt(f, rr * Math.cos(a), y, wAt(y) + d);
      };
      for (let i = 0; i < segs; i++)
        m.s.steel.tube(
          pt((Math.PI * i) / segs, r, 0.35),
          pt((Math.PI * (i + 1)) / segs, r, 0.35),
          0.32,
          0.32,
          4,
          [1, 1, 1],
          false,
          false,
        );
      if (r > 3.5)
        for (let j = 1; j < nWin; j++) {
          const th = (Math.PI * j) / nWin;
          const rr = r - 1.7;
          const cu = rr * Math.cos(th);
          const cy = yk + rr * Math.sin(th);
          const eu = Math.cos(th);
          const ey = Math.sin(th);
          const d = wAt(cy) + 0.12;
          const tri: V3[] = [
            facePt(f, cu + eu * 0.9, cy + ey * 0.9, d),
            facePt(f, cu - eu * 0.9 - ey * 0.6, cy - ey * 0.9 + eu * 0.6, d),
            facePt(f, cu - eu * 0.9 + ey * 0.6, cy - ey * 0.9 - eu * 0.6, d),
          ];
          m.s.glass.poly(tri, FACE_NORMAL[f]!);
        }
    }
  }
  m.box("lit", 0, 0, 282, 284, 2.6, 2.6, true);
  m.frustum("steel", 0, 0, 284, 319, 1.6, 1.6, 0.1, 0.1, false);
}

// ------------------------------------------------------------------------------------------------ Flatiron

/**
 * Flatiron Building (1902). Real: a triangular 22-storey limestone and terracotta block, 87 m tall, about 56 m along 22nd
 * Street and 87 m deep to the rounded prow (2 m wide), a three-storey rusticated base, a bay-windowed shaft and a
 * deep cornice. The prow is at the front (-v).
 */
function flatiron(m: M): void {
  const pts: [number, number][] = [
    [-28, 44],
    [28, 44],
    [1.3, -41],
    [0.75, -43.1],
    [0, -44],
    [-0.75, -43.1],
    [-1.3, -41],
  ];
  prismPlan(m, "grey", pts, 0, 15, false);
  prismPlan(m, "cream", pts, 15, 74, false);
  const out = pts.map(([x, z]): [number, number] => [x * 1.045, (z - 10) * 1.045 + 10]);
  prismPlan(m, "cream", out, 72, 76, true);
  prismPlan(m, "cream", pts, 76, 87, true);
  prismPlan(
    m,
    "grey",
    pts.map(([x, z]): [number, number] => [x * 1.07, (z - 10) * 1.07 + 10]),
    85,
    87.8,
    true,
  );
  const walls = planWalls(pts);
  walls.forEach((w) => {
    const len = Math.hypot(w.x1 - w.x0, w.z1 - w.z0);
    if (len < 4) {
      floors(m, w, 16, 72, 3.7, { w: 0.9, pitch: 1.6, margin: 0.3 });
      return;
    }
    m.windows(w, { y0: 1, y1: 6, w: 2.6, pitch: 4.2, margin: 2, arch: true, trim: "cream" });
    floors(m, w, 16, 71, 3.7, { w: 1.5, pitch: 3.5, margin: 2, trim: "grey" });
    floors(m, w, 76.5, 84, 3.7, { w: 1.4, pitch: 3.5, margin: 2 });
  });
}

// ------------------------------------------------------------------------------------------------ Grand Central

/**
 * Grand Central Terminal (1913), the 42nd Street facade (-v). Real: about 91 m wide; limestone Beaux-Arts, a central
 * pavilion with three arched windows 10 m wide and 22 m tall between pairs of Doric columns, the 4.3 m clock, and "The
 * Glory of Commerce" (Mercury with Hercules and Minerva) on top; mansard roof over the wings, the train shed behind.
 */
function grandCentral(m: M): void {
  const FZ = -22;
  m.box("cream", 0, -2, 0, 36, 46, 20, true);
  m.ring("grey", 0, -2, 0, 6, 46.2, 20.2);
  m.ring("cream", 0, -2, 33.6, 36.4, 46.5, 20.5);
  m.frustum("tin", 0, -2, 36.4, 46, 46, 20, 38, 13);
  m.box("grey", 0, 39, 0, 24, 46, 21, true);
  m.gable("tin", "grey", 0, 39, 24, 46, 21, 6, true);
  m.windows(rectWalls(0, 39, 46, 21).left, { y0: 4, y1: 20, w: 3, count: 6, margin: 3, arch: true });
  m.windows(rectWalls(0, 39, 46, 21).right, { y0: 4, y1: 20, w: 3, count: 6, margin: 3, arch: true });
  // the central pavilion with the three great arched windows
  m.box("cream", 0, FZ - 1.5, 0, 38, 24, 1.5, true);
  const front = rectWalls(0, FZ - 1.5, 24, 1.5).front;
  m.windows(front, { y0: 6, y1: 30, w: 10.5, count: 3, margin: 0.75, arch: true, trim: "grey" });
  for (const su of [-1, 1])
    for (const u of [6.2, 9.3, 21.6, 23.2]) column(m, "cream", su * u, FZ - 2.6, 4, 32, 0.85, m.opt.detail ? 8 : 6);
  m.box("cream", 0, FZ - 2, 32, 36.5, 25.4, 3.2, true);
  m.box("grey", 0, FZ - 2, 36.5, 37.4, 26, 3.6, true);
  // the wings
  for (const su of [-1, 1]) {
    const w = { x0: su < 0 ? -46 : 24, z0: FZ, x1: su < 0 ? -24 : 46, z1: FZ, nx: 0, nz: -1 };
    m.windows(w, { y0: 5.5, y1: 15, w: 2.6, pitch: 5, margin: 2, arch: true, trim: "cream" });
    m.windows(w, { y0: 17.5, y1: 28, w: 2.6, pitch: 5, margin: 2, arch: true, trim: "cream" });
    m.windows(rectWalls(0, -2, 46, 20)[su < 0 ? "left" : "right"], {
      y0: 5.5,
      y1: 28,
      w: 2.6,
      pitch: 5,
      margin: 4,
      arch: true,
    });
  }
  // the clock over the pavilion and the sculpture group
  m.box("cream", 0, FZ - 1.5, 37.4, 47, 14, 1.5, true);
  const disc = (r: number, y: number, z: number, n = 16): V3[] =>
    arcPts(0, y, r, 0, TAU * (1 - 1 / n), n - 1).map(([x, yy]): V3 => [x, yy, z]);
  m.s.gold.poly(disc(2.9, 42.2, FZ - 3.07), [0, 0, -1]);
  m.s.lit.poly(disc(2.3, 42.2, FZ - 3.12), [0, 0, -1]);
  m.box("grey", 0, FZ - 1.5, 47, 49, 12, 1.7, true);
  m.box("grey", 0, FZ - 1.5, 49, 56, 1.1, 0.9, true); // Mercury
  m.box("grey", 0, FZ - 1.5, 56, 58.4, 0.7, 0.7, true);
  for (const su of [-1, 1]) {
    m.box("grey", su * 6.6, FZ - 1.5, 49, 54.5, 1.3, 1, true); // Hercules and Minerva
    m.box("grey", su * 6.6, FZ - 1.5, 54.5, 56.6, 0.6, 0.6, true);
    m.box("grey", su * 10.5, FZ - 1.5, 49, 52, 1.1, 0.9, true);
  }
}

// ------------------------------------------------------------------------------------------------ Manhattan arch

/**
 * Manhattan Bridge Arch and Colonnade (1915), Canal Street. Real: a triumphal arch about 30 m high (a semicircular opening
 * the road runs through), flanked by pylons with niches, and two curved Tuscan colonnades round the plaza in front of it.
 * The arch stands at v 6..18, the plaza and colonnades in front (-v). The opening is `passage` wide (ModelOptions).
 */
function manhattanArch(m: M, P: number, archY: number): void {
  const hw = Math.max(5, P);
  const ys = Math.max(10, archY + 3);
  const outline: [number, number][] = [
    [-22, 0],
    [-22, 30],
    [22, 30],
    [22, 0],
    [hw, 0],
    [hw, ys],
    ...arcPts(0, ys, hw, 0, Math.PI, m.opt.detail ? 14 : 8).slice(1, -1),
    [-hw, ys],
    [-hw, 0],
  ];
  extrude(m, "cream", outline, 6, 18);
  m.box("grey", 0, 12, 24, 25, 22.8, 6.8, true);
  m.box("cream", 0, 12, 29, 30.8, 23, 7.2, true);
  for (const f of [-1, 1]) {
    m.box("grey", 0, 12 + f * 6.1, 25.2, 29, 15, 0.3, true); // the attic panel
    for (const su of [-1, 1]) {
      m.box("grey", su * 15.5, 12 + f * 6.2, 25.6, 28.6, 3.6, 0.3, true); // relief blocks
      for (const u of [hw + 2.5, hw + 8]) column(m, "cream", su * u, 12 + f * 6.8, 2, 24, 0.9, m.opt.detail ? 8 : 6);
    }
  }
  for (const su of [-1, 1]) {
    m.box("cream", su * 28, 12, 0, 24, 6, 6, true);
    m.box("cream", su * 28, 12, 24, 25.4, 6.6, 6.6, true);
    m.box("tin", su * 28, 5.9, 5, 17, 3.4, 0.2, true); // niche
    m.box("grey", su * 28, 12, 25.4, 29.5, 2, 2, true); // statue group
  }
  // the colonnades: columns along the ellipse and a continuous entablature (chord boxes)
  const step = m.opt.detail ? 3.4 : 6.8;
  for (const side of [-1, 1] as const) {
    const pts = colonnadePoints(side);
    for (let i = 0; i + 1 < pts.length; i++) {
      const [u0, v0] = pts[i]!;
      const [u1, v1] = pts[i + 1]!;
      const len = Math.hypot(u1 - u0, v1 - v0);
      const cu = (u0 + u1) / 2;
      const cv = (v0 + v1) / 2;
      const h = Math.atan2(u1 - u0, v1 - v0);
      m.boxRot("cream", cu, cv, 11, 13.6, 1.7, len / 2 + 0.1, h, true);
      m.boxRot("grey", cu, cv, 13.6, 14.4, 1.9, len / 2 + 0.1, h, true);
      const n = Math.max(1, Math.round(len / step));
      for (let k = 0; k < n; k++) {
        const t = (k + 0.5) / n - 0.5;
        const dx = (u1 - u0) / len;
        const dz = (v1 - v0) / len;
        const px = cu + dx * len * t;
        const pz = cv + dz * len * t;
        column(m, "cream", px, pz, 0, 11, 0.55, 6);
      }
    }
  }
  void COLONNADE;
}

// ------------------------------------------------------------------------------------------------ Times Square

/**
 * Times Square. A canyon of building fronts either side of the plaza (x = +-34) wrapped in LED screens (original, made-up
 * brands: coloured panels with inset blocks and stripes, steel frames, projecting blade signs), heights 70-120 m, and at the
 * far (+v) end a red glowing stair over a booth, 8 m high, 20 m wide. The plaza is open between u = -34 and 34.
 */
function timesSquare(m: M): void {
  const rows: { side: number; v0: number; v1: number; h: number; mat: LandmarkMat }[] = [
    { side: -1, v0: -52, v1: -20, h: 70, mat: "grey" },
    { side: -1, v0: -18, v1: 14, h: 108, mat: "cream" },
    { side: -1, v0: 16, v1: 52, h: 85, mat: "grey" },
    { side: 1, v0: -52, v1: -16, h: 95, mat: "cream" },
    { side: 1, v0: -14, v1: 20, h: 120, mat: "grey" },
    { side: 1, v0: 22, v1: 52, h: 75, mat: "cream" },
  ];
  const leds: LandmarkMat[] = ["ledR", "ledB", "lit", "ledG"];
  let n = 0;
  for (const b of rows) {
    const cu = b.side * 47;
    const cv = (b.v0 + b.v1) / 2;
    const hv = (b.v1 - b.v0) / 2;
    m.box(b.mat, cu, cv, 0, b.h, 13, hv, true);
    m.box("steel", cu, cv, b.h, b.h + 1.2, 13.3, hv + 0.3, true);
    const rw = rectWalls(cu, cv, 13, hv);
    const outer = b.side < 0 ? rw.left : rw.right;
    floors(m, outer, 4, b.h - 3, 4, { w: 2.2, pitch: 5, margin: 2 });
    floors(m, rw.front, 4, b.h - 3, 4, { w: 2.2, pitch: 5, margin: 2 });
    floors(m, rw.back, 4, b.h - 3, 4, { w: 2.2, pitch: 5, margin: 2 });
    // the screens on the plaza face (normal toward the plaza, -side)
    const wallU = b.side * 34;
    const nrm: V3 = [-b.side, 0, 0];
    const quad = (mat: LandmarkMat, y0: number, y1: number, va: number, vb: number, off: number): void => {
      const x = wallU - b.side * off;
      m.s[mat].quad([x, y0, va], [x, y1, va], [x, y1, vb], [x, y0, vb], nrm);
    };
    const screen = (y0: number, y1: number, va: number, vb: number): void => {
      const c1 = leds[n % 4]!;
      const c2 = leds[(n + 1) % 4]!;
      const c3 = leds[(n + 2) % 4]!;
      n++;
      quad("steel", y0 - 0.8, y1 + 0.8, va - 0.8, vb + 0.8, 0.25);
      quad(c1, y0, y1, va, vb, 0.4);
      const iv = (vb - va) * 0.12;
      const iy = (y1 - y0) * 0.14;
      quad(c2, y0 + iy, y1 - iy, va + iv, vb - iv, 0.5);
      for (let k = 0; k < 3; k++) {
        const ya = y0 + iy * (1.3 + k * 1.1);
        quad(c3, ya, ya + iy * 0.5, va + iv * 1.6, vb - iv * 1.6, 0.6);
      }
    };
    const span = b.v1 - b.v0;
    screen(14, 14 + b.h * 0.26, b.v0 + 1.5, b.v0 + span * 0.62);
    screen(b.h * 0.42, b.h * 0.9, b.v0 + span * 0.3, b.v1 - 1.5);
    // a blade sign on the corner
    m.box(leds[(n + 1) % 4]!, wallU - b.side * 1.2, b.v1 - 1.6, 20, 20 + b.h * 0.5, 0.7, 3, true);
    m.box("steel", wallU - b.side * 1.2, b.v1 - 1.6, 19.2, 20, 0.9, 3.2, true);
  }
  // end-wall screens facing the canyon on the first and last blocks
  m.s.ledB.quad([-34, 18, -52.4], [-34, 52, -52.4], [34, 52, -52.4], [34, 18, -52.4], [0, 0, 1]);
  // the red steps over the booth
  m.box("steel", 0, 44, 0, 1.6, 10, 6, true);
  const steps = 12;
  for (let i = 0; i < steps; i++) m.box("ledR", 0, 38.5 + i, 1.6, 1.6 + 0.55 * (i + 1), 10, 0.5, true);
}

// ------------------------------------------------------------------------------------------------ secondary landmarks

/**
 * New York Public Library (1911). Real: white Vermont marble, 5th Avenue front about 118 m, about 27 m to the cornice; a
 * central portico of three arches between paired Corinthian columns on a terrace, the broad stair, and the lions Patience and
 * Fortitude flanking the steps. Front (-v) is Fifth Avenue.
 */
function nypl(m: M): void {
  m.box("cream", 0, 13, 0, 27, 59, 37, true);
  m.ring("grey", 0, 13, 0, 3.2, 59.2, 37.2);
  m.ring("cream", 0, 13, 24.5, 27.8, 59.6, 37.6);
  m.box("tin", 0, 22, 27.8, 31, 40, 20, true);
  for (const su of [-1, 1]) {
    m.box("cream", su * 51, -26, 0, 27, 8, 2, true); // the end pavilions
    m.box("cream", su * 51, -26, 27, 28.4, 8.6, 2.5, true);
    m.windows(rectWalls(su * 51, -26, 8, 2).front, {
      y0: 5,
      y1: 20,
      w: 3.4,
      count: 1,
      margin: 2.5,
      arch: true,
      trim: "grey",
    });
  }
  const wall = rectWalls(0, 13, 59, 37);
  m.windows(
    { ...wall.front, x0: -43, x1: -29 },
    { y0: 5, y1: 20, w: 2.8, pitch: 4.6, margin: 1.5, arch: true, trim: "grey" },
  );
  for (const su of [-1, 1]) {
    const w = { x0: su < 0 ? -57 : 31, z0: -24, x1: su < 0 ? -31 : 57, z1: -24, nx: 0, nz: -1 };
    for (const [a, b] of [
      [4, 12],
      [14, 22],
    ] as const)
      m.windows(w, { y0: a, y1: b, w: 2.8, pitch: 5, margin: 2, arch: true, trim: "grey" });
    m.windows(wall[su < 0 ? "left" : "right"], { y0: 4, y1: 22, w: 2.8, pitch: 5, margin: 4, arch: true });
  }
  // the portico: a projecting block with three arched bays and paired columns
  m.box("cream", 0, -28, 0, 28, 26, 4, true);
  m.windows(rectWalls(0, -28, 26, 4).front, { y0: 5.5, y1: 21, w: 8.4, count: 3, margin: 2, arch: true });
  m.box("grey", 0, -32.6, 0, 1.4, 27, 1.4, true);
  for (const x of [-21.5, -18.8, -8.6, -5.9, 5.9, 8.6, 18.8, 21.5])
    column(m, "cream", x, -32.2, 1.4, 25.5, 0.7, m.opt.detail ? 8 : 6);
  m.box("cream", 0, -30.5, 25.5, 28.4, 27, 3.2, true);
  m.box("grey", 0, -30.5, 28.4, 29.4, 27.4, 3.4, true);
  // the stair, the terrace wall and the two lions
  for (let i = 0; i < 9; i++)
    m.box("cream", 0, -45 + i * 1.6, 0, 0.4 + 0.5 * (i + 1) * 0.55 + 0.4, 21 - i * 0.2, 0.8, true);
  for (const su of [-1, 1]) {
    const x = su * 24;
    m.box("grey", x, -45, 0, 2.6, 1.7, 2.6, true);
    m.box("grey", x, -45, 2.6, 4, 1, 1.9, true); // body
    m.box("grey", x, -43.2, 3, 5.6, 0.9, 0.7, true); // chest and forelegs
    m.box("grey", x, -42.4, 4.6, 6.4, 0.85, 0.55, true); // head
    m.box("grey", x, -42.9, 5.2, 7.1, 1.1, 0.5, true); // mane
  }
}

/**
 * St Patrick's Cathedral (1878). Real: white marble Gothic Revival, 101 m twin spires on the Fifth Avenue front (-v), a
 * central gabled portal with a rose window, a 100 m long nave with aisles, transepts, an apse and Lady Chapel.
 */
function stPatricks(m: M): void {
  m.box("cream", 0, -10, 0, 22, 26, 46, false); // aisles
  m.box("cream", 0, -10, 22, 33, 14, 46, false); // the nave's clerestory
  m.gable("tin", "cream", 0, -10, 33, 14.5, 46, 11, true);
  m.gable("tin", "cream", 0, 7, 22, 35, 7, 12, false); // the transept
  for (const su of [-1, 1]) m.gable("tin", "cream", su * 20, -10, 22, 6.4, 45, 4.5, true);
  m.lathe(
    "cream",
    0,
    36,
    [
      [14, 0],
      [14, 33],
    ],
    7,
    { a0: 0, a1: Math.PI, flat: true },
  );
  m.lathe(
    "tin",
    0,
    36,
    [
      [14.4, 33],
      [0.01, 42],
    ],
    7,
    { a0: 0, a1: Math.PI, flat: true },
  );
  m.box("cream", 0, 54, 0, 18, 8, 6, true); // Lady Chapel
  m.gable("tin", "cream", 0, 54, 18, 8.4, 6.4, 5, true);
  // front: the gabled portal with the rose window, and the two towers with their spires
  m.box("cream", 0, -57, 0, 40, 7.2, 3.2, true);
  m.frustum("cream", 0, -57, 40, 52, 7.2, 3.2, 0.4, 0.4, false);
  const fz = -60.25;
  const rose = arcPts(0, 34, 3.4, 0, TAU * 0.95, 19).map(([x, y]): V3 => [x, y, fz]);
  m.s.glass.poly(rose, [0, 0, -1]);
  m.windows(
    { x0: -5, z0: fz, x1: 5, z1: fz, nx: 0, nz: -1 },
    { y0: 3, y1: 22, w: 8, count: 1, margin: 1, arch: true, trim: "cream" },
  );
  for (const su of [-1, 1]) {
    const u = su * 13.5;
    m.box("cream", u, -54, 0, 56, 6.5, 6, false);
    m.windows(rectWalls(u, -54, 6.5, 6).front, {
      y0: 4,
      y1: 18,
      w: 3.4,
      count: 1,
      margin: 1.5,
      arch: true,
      trim: "cream",
    });
    m.windows(rectWalls(u, -54, 6.5, 6).front, { y0: 28, y1: 46, w: 2.6, count: 1, margin: 2, arch: true });
    m.box("cream", u, -54, 56, 57.4, 7, 6.5, true);
    for (const px of [-1, 1])
      for (const pz of [-1, 1]) m.pinnacle(u + px * 5.6, -54 + pz * 5.2, 57.4, 6, 0.7, "cream", "cream");
    m.lathe(
      "cream",
      u,
      -54,
      [
        [5.2, 57.4],
        [4.6, 66],
        [3.2, 80],
        [1.8, 92],
        [0.8, 99],
        [0.1, 101],
      ],
      8,
      { flat: true, rot: Math.PI / 8 },
    );
  }
  const side = rectWalls(0, -10, 26, 46);
  for (const w of [side.left, side.right]) {
    m.windows(w, { y0: 4, y1: 17, w: 2.6, count: 9, margin: 3, arch: true, trim: "cream" });
    m.windows(w, { y0: 24, y1: 31, w: 2.2, count: 7, margin: 7, arch: true });
  }
}

/**
 * 30 Rockefeller Plaza (1933). Real: a limestone slab with setbacks, 259 m, 66 floors, a 60 x 25 m footprint, vertical window
 * strips between limestone piers, the top crown lit at night.
 */
function rockefeller30(m: M): void {
  const t = (y0: number, y1: number, hu: number, hv: number): Tier => ({
    y0,
    y1,
    hu,
    hv,
    cornice: 0.4,
    win: { pitch: 3.1, w: 2.0, floor: 4.0, y0: y0 + 1, y1: y1 - 2 },
  });
  stack(m, "cream", 0, 0, [
    t(0, 50, 28, 22),
    t(50, 95, 25, 16),
    t(95, 150, 21, 14),
    t(150, 205, 17, 12),
    t(205, 244, 13, 9.5),
  ]);
  m.box("lit", 0, 0, 244, 259, 10, 7, true);
  m.box("steel", 0, 0, 259, 262, 10.4, 7.4, true);
}

/** The Atlas statue (1937): a bronze Titan 14 m high with the armillary sphere on his shoulders, on a low plinth. */
function atlasStatue(m: M): void {
  m.box("grey", 0, 0, 0, 1.6, 2.5, 2.5, true);
  m.box("gold", -0.6, 0, 1.6, 4.4, 0.55, 0.65, true); // legs
  m.box("gold", 0.6, 0, 1.6, 4.4, 0.55, 0.65, true);
  m.box("gold", 0, 0, 4.4, 7.6, 1.2, 0.8, true); // torso
  m.box("gold", 0, 0, 7.6, 8.5, 0.5, 0.5, true); // head
  m.box("gold", -1.6, 0.4, 6.6, 8.6, 0.4, 0.4, true); // arms raised under the sphere
  m.box("gold", 1.6, 0.4, 6.6, 8.6, 0.4, 0.4, true);
  m.lathe(
    "gold",
    0,
    0.4,
    [
      [0.01, 7],
      [2.2, 8.2],
      [3.4, 10.2],
      [3.6, 11.5],
      [3.2, 13.1],
      [1.6, 14],
      [0.01, 14.1],
    ],
    12,
    { smooth: true },
  );
  const ring = arcPts(0, 0, 3.55, 0, TAU, 20);
  const s = m.s.gold;
  for (let i = 0; i < 20; i++) {
    s.tube(
      [ring[i]![0], 10.5, 0.4 + ring[i]![1]],
      [ring[i + 1]![0], 10.5, 0.4 + ring[i + 1]![1]],
      0.14,
      0.14,
      4,
      [1, 1, 1],
      false,
      false,
    );
    s.tube(
      [ring[i]![0], 10.5 + ring[i]![1], 0.4],
      [ring[i + 1]![0], 10.5 + ring[i + 1]![1], 0.4],
      0.14,
      0.14,
      4,
      [1, 1, 1],
      false,
      false,
    );
  }
}

/**
 * The Plaza Hotel (1907). Real: 76 m, French Renaissance Revival: a light limestone and brick block, rusticated base, tall
 * windows, and a copper mansard roof with dormers and corner turrets, a taller central pavilion.
 */
function plazaHotel(m: M): void {
  m.box("cream", 0, 0, 0, 66, 42, 34, true);
  m.ring("grey", 0, 0, 0, 12, 42.3, 34.3);
  m.ring("cream", 0, 0, 63.5, 66.8, 42.8, 34.8);
  const r = rectWalls(0, 0, 42, 34);
  for (const w of wallList(r)) {
    floors(m, w, 14, 62, 3.3, { w: 1.5, pitch: 3.4, margin: 2, trim: "grey" });
    m.windows(w, { y0: 1.5, y1: 9.5, w: 2.6, pitch: 5.2, margin: 2, arch: true, trim: "grey" });
  }
  m.frustum("copper", 0, 0, 66.8, 76, 42.4, 34.4, 30, 22);
  m.frustum("copper", 0, -31.4, 66.8, 83, 11, 2.6, 7, 1.8); // the central front pavilion
  m.box("cream", 0, -33, 40, 66.8, 11.2, 1.6, true);
  m.windows(rectWalls(0, -34, 11, 1.6).front, {
    y0: 20,
    y1: 60,
    w: 2.0,
    count: 3,
    margin: 2,
    arch: true,
    trim: "grey",
  });
  for (const sx of [-1, 1])
    for (const sz of [-1, 1]) {
      m.box("cream", sx * 38.8, sz * 30.8, 40, 66.8, 3.2, 3.2, true);
      m.frustum("copper", sx * 38.8, sz * 30.8, 66.8, 86, 4.2, 4.2, 0.2, 0.2, false);
    }
  const n = m.opt.detail ? 5 : 3;
  for (let i = 0; i < n; i++) {
    const u = -30 + (60 * (i + 0.5)) / n;
    m.box("copper", u, -29, 66.8, 71, 1.0, 1.2, false);
    m.frustum("copper", u, -29, 71, 73, 1.4, 1.5, 0, 0, false);
  }
}

/**
 * Washington Square Arch (1892). Real: white marble triumphal arch 23.5 m high, 19 m wide and 9.5 m deep over a 9.2 m wide
 * opening, an entablature and attic with the inscription panel, two figures of Washington on the south face.
 */
function washingtonArch(m: M): void {
  const hw = 4.6;
  const ys = 9.4;
  const outline: [number, number][] = [
    [-9.5, 0],
    [-9.5, 23.5],
    [9.5, 23.5],
    [9.5, 0],
    [hw, 0],
    [hw, ys],
    ...arcPts(0, ys, hw, 0, Math.PI, m.opt.detail ? 14 : 8).slice(1, -1),
    [-hw, ys],
    [-hw, 0],
  ];
  extrude(m, "cream", outline, -6, 6);
  m.box("grey", 0, 0, 20.6, 21.8, 10, 6.6, true);
  m.box("cream", 0, 0, 23.5, 24.6, 10, 6.6, true);
  m.box("grey", 0, -6.1, 15.6, 19.4, 5.5, 0.12, true); // inscription panel
  for (const su of [-1, 1]) {
    for (const f of [-1, 1]) {
      m.box("grey", su * 6.9, f * 5.3, 2, 8, 1.4, 0.5, true); // Washington on pedestals
      m.box("grey", su * 6.9, f * 5.4, 8, 12, 0.6, 0.4, true);
      m.lathe(
        "grey",
        su * 8.4,
        f * 5.3,
        [
          [1.1, 13],
          [0.9, 15],
          [1.1, 17.4],
          [0.01, 17.8],
        ],
        8,
        { flat: true },
      );
    }
  }
}

/**
 * Woolworth Building (1913). Real: neo-Gothic, 241 m; a 60 m square limestone and terracotta base block up to about 95 m with a
 * tall slender tower above it, pinnacled corner turrets, and the steep green copper pyramid crown.
 */
function woolworth(m: M): void {
  m.box("cream", 0, 0, 0, 95, 30, 30, true);
  m.ring("grey", 0, 0, 0, 6, 30.3, 30.3);
  m.ring("cream", 0, 0, 92, 96, 30.8, 30.8);
  const base = rectWalls(0, 0, 30, 30);
  for (const w of wallList(base)) floors(m, w, 7, 90, 4.2, { w: 1.7, pitch: 3.7, margin: 2.5, arch: true });
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) m.pinnacle(sx * 28.5, sz * 28.5, 96, 9, 1.3, "cream", "copper");
  stack(m, "cream", 0, 0, [
    { y0: 95, y1: 200, hu: 13.5, hv: 13.5, cornice: 0.5, win: { pitch: 3.0, w: 1.6, floor: 4.2 } },
  ]);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) m.pinnacle(sx * 12.2, sz * 12.2, 196, 10, 0.9, "cream", "copper");
  m.box("cream", 0, 0, 200, 214, 11.5, 11.5, true);
  const lant = rectWalls(0, 0, 11.5, 11.5);
  for (const w of wallList(lant))
    m.windows(w, { y0: 203, y1: 212, w: 2.2, count: 3, margin: 1.4, arch: true, trim: "cream" });
  m.frustum("copper", 0, 0, 214, 233, 11.8, 11.8, 2.6, 2.6, false);
  m.frustum("copper", 0, 0, 233, 241, 2.6, 2.6, 0.2, 0.2, false);
  m.box("gold", 0, 0, 240, 243, 0.12, 0.12);
}

/**
 * City Hall (1812). Real: Federal style, 66 x 28 m, white marble front, two storeys over a high base, a central portico of
 * six columns under a pediment, a low hipped roof, a clock cupola with a copper dome (38 m).
 */
function cityHall(m: M): void {
  m.box("cream", 0, 0, 0, 15, 33, 14, true);
  m.ring("grey", 0, 0, 0, 3.4, 33.15, 14.15);
  m.ring("cream", 0, 0, 14, 15.8, 33.5, 14.5);
  m.frustum("tin", 0, 0, 15.8, 19.6, 33, 14, 22, 5, true);
  const r = rectWalls(0, 0, 33, 14);
  for (const w of wallList(r)) {
    m.windows(w, { y0: 4.4, y1: 9.2, w: 1.5, pitch: 4.4, margin: 2, arch: true, trim: "cream" });
    m.windows(w, { y0: 10.4, y1: 13.8, w: 1.3, pitch: 4.4, margin: 2, trim: "cream" });
  }
  // portico
  m.box("cream", 0, -16.4, 0, 3.2, 9, 2.4, true);
  for (let i = 0; i < 6; i++) column(m, "cream", -7.5 + i * 3, -18.3, 3.2, 14.6, 0.55, 8);
  m.box("cream", 0, -16.6, 14.6, 15.8, 9.4, 2.9, true);
  m.gable("cream", "cream", 0, -16.6, 15.8, 9.6, 3, 3, false);
  // cupola
  m.box("cream", 0, 0, 19.4, 24, 5, 5, true);
  m.windows(rectWalls(0, 0, 5, 5).front, { y0: 20.5, y1: 23, w: 3, count: 1, margin: 1, arch: true });
  m.s.lit.poly(
    arcPts(0, 22, 1.2, 0, TAU * 0.94, 15).map(([x, y]): V3 => [x, y, -5.06]),
    [0, 0, -1],
  );
  m.box("cream", 0, 0, 24, 25.2, 5.6, 5.6, true);
  for (const [sx, sz] of [
    [-1, -1],
    [1, -1],
    [-1, 1],
    [1, 1],
  ] as const)
    column(m, "cream", sx * 3.6, sz * 3.6, 25.2, 30, 0.35, 6);
  m.lathe(
    "copper",
    0,
    0,
    [
      [5, 25.2],
      [4.6, 28],
      [3.6, 31],
      [2.2, 33.6],
      [0.9, 35.4],
      [0.1, 36.2],
    ],
    12,
    { smooth: true },
  );
  m.box("copper", 0, 0, 36, 39, 0.1, 0.1);
}

/**
 * United Nations Secretariat (1952) with the General Assembly hall. Real: a 154 m, 39-storey slab 87 x 22 m, the long faces
 * a green-blue glass curtain wall, the narrow ends blank white marble; the low General Assembly hall beside it with a
 * sweeping roof, and a row of flagpoles along the entrance drive.
 */
function unHeadquarters(m: M): void {
  m.box("curtain", 0, 0, 0, 154, 44, 11, true);
  const r = rectWalls(0, 0, 44, 11);
  for (const s of [r.front, r.back]) m.windows(s, { y0: 4, y1: 146, w: 1.7, pitch: coarse2(m, 2.4), margin: 1.5 });
  for (const su of [-1, 1]) m.box("cream", su * 43.6, 0, 0, 154, 0.9, 11.2, true);
  m.box("cream", 0, 0, 146, 154.6, 44.4, 11.4, true);
  m.box("cream", 0, 0, 0, 7, 44.4, 11.4, true);
  m.windows(r.front, { y0: 1, y1: 5.5, w: 3, pitch: 5, margin: 2 });
  // the General Assembly hall: a broad low hall with a concave roof
  m.box("cream", 0, 31, 0, 18, 40, 13, true);
  m.frustum("grey", 0, 31, 18, 25, 40, 13, 34, 7);
  m.lathe(
    "steel",
    0,
    31,
    [
      [7, 22],
      [3.4, 26],
      [0.01, 28],
    ],
    10,
    { smooth: true },
  );
  m.windows(rectWalls(0, 31, 40, 13).front, { y0: 2, y1: 14, w: 4, pitch: 6, margin: 3 });
  for (let i = 0; i < 12; i++)
    m.s.steel.tube([-33 + i * 6, 0, -20], [-33 + i * 6, 14, -20], 0.1, 0.1, 4, [1, 1, 1], false, true);
}
const coarse2 = (m: M, p: number): number => (m.opt.detail ? p : p * 1.8);

/**
 * Jane's Carousel pavilion (2011), Brooklyn Bridge Park. Real: a glass box 17.5 m square and 9 m high on a steel frame, a
 * flat roof, the 1922 carousel lit inside.
 */
function janesCarousel(m: M): void {
  const H = 8.6;
  const r = rectWalls(0, 0, 8.5, 8.5);
  for (const w of wallList(r)) m.windows(w, { y0: 0.4, y1: H - 0.4, w: 3.8, count: 4, margin: 0.4 });
  for (const x of [-8.5, -4.25, 0, 4.25, 8.5])
    for (const z of [-8.5, 8.5]) {
      m.box("steel", x, z, 0, H, 0.18, 0.18, true);
      m.box("steel", z, x, 0, H, 0.18, 0.18, true);
    }
  m.box("steel", 0, 0, H, H + 0.7, 8.9, 8.9, true);
  m.box("grey", 0, 0, 0, 0.5, 8.7, 8.7, true);
  // the carousel inside: a platform, a lit canopy, a pole and the ring of horses
  m.lathe(
    "lit",
    0,
    0,
    [
      [5.2, 0.5],
      [5.4, 1.2],
    ],
    14,
  );
  m.lathe(
    "lit",
    0,
    0,
    [
      [5.6, 5.2],
      [4, 6.2],
      [0.01, 7.4],
    ],
    14,
    { smooth: true },
  );
  m.box("steel", 0, 0, 0.5, 5.2, 0.25, 0.25, true);
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * TAU;
    m.box("ledR", Math.cos(a) * 3.8, Math.sin(a) * 3.8, 1.3, 2.9, 0.35, 0.6, true);
  }
}

// ------------------------------------------------------------------------------------------------ dispatch

/** Builds the model of a New York kind (nominal coordinates, see src/track/landmarksNewYork.ts). */
export function buildNewYorkModel(kind: NewYorkKind, m: M, passage = 9, archY = 9): void {
  switch (kind) {
    case "empireState":
      return empireState(m);
    case "chrysler":
      return chrysler(m);
    case "flatiron":
      return flatiron(m);
    case "brooklynBridge":
      return brooklynBridge(m);
    case "brooklynDeck":
      return brooklynDeck(m);
    case "manhattanBridge":
      return manhattanBridge(m);
    case "manhattanDeck":
      return manhattanDeck(m);
    case "manhattanArch":
      return manhattanArch(m, passage, archY);
    case "grandCentral":
      return grandCentral(m);
    case "timesSquare":
      return timesSquare(m);
    case "nypl":
      return nypl(m);
    case "stPatricks":
      return stPatricks(m);
    case "rockefeller30":
      return rockefeller30(m);
    case "atlasStatue":
      return atlasStatue(m);
    case "plazaHotel":
      return plazaHotel(m);
    case "washingtonArch":
      return washingtonArch(m);
    case "woolworth":
      return woolworth(m);
    case "cityHall":
      return cityHall(m);
    case "unHeadquarters":
      return unHeadquarters(m);
    case "janesCarousel":
      return janesCarousel(m);
    case "williamsburgBridge":
      return williamsburgBridge(m);
    default:
      return buildSkyline(kind, m);
  }
}

void pointedArch;
