// Landmark colliders (CitySpec.landmarks): the solid boxes of each hand-modelled landmark building, in world space.
// Pure and deterministic (no Babylon, no DOM): Track appends them to `obstacles` as buildings, the AI hazards see them,
// and the browser-only renderer (src/scenery/Landmarks.ts + LandmarkModels.ts) draws the meshes that these boxes
// approximate.
//
// Frame. Every kind is authored in "nominal" real metres in the spec's local frame (u = local x across, v = local z along,
// the front is local -Z) and scaled to the spec's footprint: su = halfWidth / nominal.hw, sv = halfDepth / nominal.hd,
// heights are real height x heightScale. The compass of the local frame follows from "front is -Z" (a pure rotation):
// front south: +u east, +v north. Front north: +u WEST, +v south. Front west: +u south, +v east.
//   stadshuset (front S): tower at the south-east corner = (+u, -v).
//   riksdagshuset (front N): the east building (columns) is at -u, the west building (semicircle) at +u.
//   slottet (front N): the curved outer-courtyard wings are at +u (west), the quay wings at -u (east).
//   storkyrkan, riddarholmskyrkan, tyskaKyrkan (front N): the tower is at the west end = +u.
//   klaraKyrka (front W): the nave runs along local z, the tower is at the front (-v) end.
//   centralstationen (front W): authored with a = along the long facade, b = across (front block at -b, the train hall
//   behind it at +b). If the spec is longer along z than along x the frame is swapped (u = b with the front at -u,
//   v = a, mirrored; the building is symmetric along a); see `modelFrame`.
import type { LandmarkKind, LandmarkSpec } from "../maps/types";
import { NEW_YORK_NOMINAL, NEW_YORK_SOLIDS } from "./landmarksNewYork";

/** One solid box of a landmark: heading 0 = +Z, halfWidth across, halfDepth along, height above the ground. */
export interface LandmarkBox {
  x: number;
  z: number;
  halfWidth: number;
  halfDepth: number;
  heading: number;
  height: number;
}

/** A box in nominal (real metre) landmark coordinates; `rot` turns it about its own centre (heading convention). */
export interface NominalBox {
  u0: number;
  u1: number;
  v0: number;
  v1: number;
  /** Real height, metres. */
  h: number;
  rot?: number;
}

/** Half extents (real metres) the models of each kind are authored in (see LandmarkModels.ts). */
export const LANDMARK_NOMINAL: Record<LandmarkKind, { hw: number; hd: number }> = {
  stadshuset: { hw: 75, hd: 40 },
  rosenbad: { hw: 39, hd: 34 },
  riksdagshuset: { hw: 55, hd: 52 },
  slottet: { hw: 85, hd: 65 },
  storkyrkan: { hw: 30, hd: 17.5 },
  riddarhuset: { hw: 29, hd: 9.5 },
  riddarholmskyrkan: { hw: 33, hd: 12.5 },
  tyskaKyrkan: { hw: 22, hd: 15 },
  /** In the author frame (a along the facade, b across). */
  centralstationen: { hw: 100, hd: 72 },
  klaraKyrka: { hw: 15, hd: 33 },
  ...NEW_YORK_NOMINAL,
  // Thames Reach (London): the extents of the models in LandmarkModelsLondon.ts
  palaceOfWestminster: { hw: 134, hd: 44 },
  towerBridge: { hw: 19, hd: 122 },
  londonEye: { hw: 66, hd: 14 },
  nelsonsColumn: { hw: 6.5, hd: 6.5 },
  westminsterAbbey: { hw: 36, hd: 83 },
  stPauls: { hw: 44, hd: 91 },
  monument: { hw: 3.6, hd: 3.6 },
  countyHall: { hw: 113, hd: 52 },
  nationalGallery: { hw: 96, hd: 69 },
  tateModern: { hw: 83, hd: 46 },
  shard: { hw: 40.5, hd: 30.5 },
  gherkin: { hw: 28.5, hd: 28.5 },
  somersetHouse: { hw: 67, hd: 57 },
  cleopatrasNeedle: { hw: 3, hd: 5.5 },
  hmsBelfast: { hw: 10, hd: 94 },
  towerOfLondon: { hw: 96, hd: 76 },
  horseGuards: { hw: 31, hd: 10 },
  admiraltyArch: { hw: 61, hd: 15 },
  millenniumBridge: { hw: 4, hd: 163 },
  cenotaph: { hw: 2.4, hd: 4.2 },
  walkieTalkie: { hw: 20, hd: 29 },
  cheesegrater: { hw: 16, hd: 27 },
  btTower: { hw: 13, hd: 13 },
  brickViaduct: { hw: 30, hd: 5.5 },
};

/** Where Riksdagshuset's arch / passage gap is left clear in the nominal model when the spec has no `passage`. */
export const DEFAULT_PASSAGE = 5;

/** Kinds authored with the long facade along a, which swap to (u = b, v = a) when the spec is longer along z. */
const SWAPPABLE: ReadonlySet<LandmarkKind> = new Set<LandmarkKind>(["centralstationen"]);

export interface ModelFrame {
  /** True: author frame (a, b) maps to local (v, u) with the front at -u. */
  swap: boolean;
  /** Nominal half extents in LOCAL axes (u, v). */
  nomHw: number;
  nomHd: number;
  /** Scale of local u / v. */
  su: number;
  sv: number;
}

export function modelFrame(spec: LandmarkSpec): ModelFrame {
  const nom = LANDMARK_NOMINAL[spec.kind];
  const swap = SWAPPABLE.has(spec.kind) && spec.halfDepth > spec.halfWidth;
  const nomHw = swap ? nom.hd : nom.hw;
  const nomHd = swap ? nom.hw : nom.hd;
  return { swap, nomHw, nomHd, su: spec.halfWidth / nomHw, sv: spec.halfDepth / nomHd };
}

const B = (u0: number, u1: number, v0: number, v1: number, h: number, rot?: number): NominalBox =>
  rot === undefined ? { u0, u1, v0, v1, h } : { u0, u1, v0, v1, h, rot };

/** Slottet's two curved wings (half ellipse round the outer courtyard, open to the west = +u), as chord boxes. */
export const SLOTTET_ARC = { cu: 60, a: 22, b: 45, phi: 80, steps: 8 };
export function slottetArcPoints(side: -1 | 1): [number, number][] {
  const { cu, a, b, phi, steps } = SLOTTET_ARC;
  const pts: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const p = ((i / steps) * phi * Math.PI) / 180;
    pts.push([cu + a * Math.sin(p), side * b * Math.cos(p)]);
  }
  return pts;
}
function slottetArcBoxes(): NominalBox[] {
  const out: NominalBox[] = [];
  for (const side of [-1, 1] as const) {
    const pts = slottetArcPoints(side);
    for (const [i0, i1] of [
      [0, 4],
      [4, 8],
    ] as const) {
      const [u0, v0] = pts[i0]!;
      const [u1, v1] = pts[i1]!;
      const len = Math.hypot(u1 - u0, v1 - v0);
      const cu = (u0 + u1) / 2;
      const cv = (v0 + v1) / 2;
      out.push(B(cu - 2.2, cu + 2.2, cv - len / 2, cv + len / 2, 12, Math.atan2(u1 - u0, v1 - v0)));
    }
  }
  return out;
}

/** Solid masses per kind (nominal metres, real heights), inside the nominal half extents. */
const SOLIDS: Record<LandmarkKind, NominalBox[]> = {
  stadshuset: [
    B(-75, 75, -40, -22, 24), // south (water) wing
    B(-75, 75, 22, 40, 24), // north wing
    B(-75, -57, -22, 22, 24), // west wing
    B(57, 75, -22, 22, 24), // east wing
    B(55, 71, -40, -24, 106), // the tower, south-east corner
  ],
  rosenbad: [
    B(-33, 33, -28, 28, 25), // the body (the model's HU x HV; a wider box stood up to 3 m in front of the facades, unseen)
    // the round corner bays (R = 6 on the body's corners): a square just inside each circle
    B(-37.3, -28.7, -32.3, -23.7, 25),
    B(28.7, 37.3, -32.3, -23.7, 25),
    B(-37.3, -28.7, 23.7, 32.3, 25),
    B(28.7, 37.3, 23.7, 32.3, 25),
  ],
  riksdagshuset: [
    B(-55, 0, -50, 50, 25), // east building (clipped at the passage)
    B(0, 27, -25, 25, 24), // west building, rectangular part
    B(30, 46, -14, 14, 24), // west building, inside the semicircle
  ],
  slottet: [
    B(-60, 60, -55, -37, 28), // north wing
    B(-60, 60, 37, 55, 28), // south wing
    B(-60, -42, -37, 37, 28), // east wing
    B(42, 60, -37, 37, 28), // west wing
    B(-85, -60, -55, -38, 28), // quay wings
    B(-85, -60, 38, 55, 28),
    ...slottetArcBoxes(),
  ],
  storkyrkan: [B(-30, 14, -17, 17, 22), B(14, 30, -8, 8, 66)],
  riddarhuset: [B(-29, 29, -9.5, 9.5, 20)],
  riddarholmskyrkan: [B(-33, 21, -12.5, 12.5, 16), B(21, 33, -6, 6, 36)],
  tyskaKyrkan: [B(-20, 14, -10, 10, 16), B(-6, 4, -15, 15, 16), B(12, 22, -5, 5, 56)],
  centralstationen: [B(-100, 100, -65, -29, 18), B(-26, 26, -72, -65, 24), B(-75, 75, -29, 72, 12)],
  klaraKyrka: [B(-9, 9, -22, 22, 17), B(-15, 15, -4, 6, 17), B(-7, 7, -33, -21, 56)],
  ...NEW_YORK_SOLIDS,
  palaceOfWestminster: [
    B(-118, 112, -42.5, -16.5, 24), // the river front
    B(-100, 100, -16.5, 43.5, 18), // the main body
    B(112.5, 127.5, -36, -21, 96), // Elizabeth Tower
    B(-131.5, -108.5, -30, -7, 98.5), // Victoria Tower
  ],
  towerBridge: [
    B(-17.5, 17.5, 21.7, 39.3, 64), // the two towers (clipped at the road's passage)
    B(-17.5, 17.5, -39.3, -21.7, 64),
    B(10.7, 18.3, 112.5, 121.5, 24), // the four abutment towers
    B(-18.3, -10.7, 112.5, 121.5, 24),
    B(10.7, 18.3, -121.5, -112.5, 24),
    B(-18.3, -10.7, -121.5, -112.5, 24),
  ],
  londonEye: [B(-9, 9, 1, 14, 15)], // the A-frame and the boarding pier
  nelsonsColumn: [B(-2.9, 2.9, -2.9, 2.9, 46)],
  westminsterAbbey: [
    B(-17, 17, -80, -64, 30), // the west front
    B(-10, 10, -64, 59, 30), // nave and choir
    B(-17, 17, -70, 6, 14), // the aisles
    B(-35, 35, -1, 21, 31), // the transepts
    B(-8.5, 8.5, 59, 78, 20), // Henry VII's Lady Chapel
    B(4.2, 17.8, -79.5, -64.5, 68), // the west towers
    B(-17.8, -4.2, -79.5, -64.5, 68),
  ],
  stPauls: [
    B(-22, 22, -67, 76, 18), // nave, aisles and choir
    B(-43, 43, -17, 5, 28), // transepts
    B(-18.5, 18.5, -24.5, 12.5, 55), // the dome drum
    B(-15, 15, -79.5, -68, 24), // the portico
    B(17.4, 30.6, -77.2, -60.8, 65), // the west towers
    B(-30.6, -17.4, -77.2, -60.8, 65),
    B(-14, 14, 76, 90, 28), // the apse
  ],
  monument: [B(-3.2, 3.2, -3.2, 3.2, 13), B(-1.7, 1.7, -1.7, 1.7, 48)],
  countyHall: [
    B(-110, 110, -50, -32, 30),
    B(-24, 24, -42, -24, 36),
    B(94, 112, -42, 2, 32),
    B(-112, -94, -42, 2, 32),
    B(-98, 98, 26, 50, 28),
    B(94, 112, -8, 48, 30),
    B(-112, -94, -8, 48, 30),
    B(-94, 94, -8, 8, 26),
  ],
  nationalGallery: [
    B(-95, 95, -60, -20, 19), // the main range
    B(-13, 13, -67, -57, 18), // the portico
    B(74.5, 93.5, -60, -36, 24), // the end pavilions
    B(-93.5, -74.5, -60, -36, 24),
    B(-8.4, 8.4, -28.4, -11.6, 38), // the dome
    B(-80, 80, 0, 60, 14), // the rear galleries
  ],
  tateModern: [
    B(-82, 82, -45, -1, 33), // the turbine hall block
    B(-4.6, 4.6, -27.6, -18.4, 99), // the chimney
    B(-52, 52, 1, 45, 24), // the Switch House
    B(-40, 40, 7, 39, 64),
  ],
  shard: [B(-40, 40, -30, 30, 7), B(-26, 26, -26, 26, 120)],
  gherkin: [B(-28, 28, -28, 28, 6), B(-16, 16, -16, 16, 60)],
  somersetHouse: [B(-67, 67, -52, -34, 22), B(-67, 67, 34, 52, 24), B(-67, -49, -34, 34, 22), B(49, 67, -34, 34, 22)],
  cleopatrasNeedle: [B(-1.6, 1.6, -1.6, 1.6, 21)],
  hmsBelfast: [B(-9, 9, -90, 90, 11), B(-6, 6, 19, 37, 24), B(-4, 4, 2, 14, 27), B(-4, 4, -20, -8, 27)],
  towerOfLondon: [B(-93, -87, -73, 73, 12), B(87, 93, -73, 73, 12), B(-90, 90, -73, -67, 12), B(-90, 90, 67, 73, 12), B(-10, 22, -12, 24, 37)],
  horseGuards: [B(-30, 30, -8, 8, 14), B(-28, -12, -9, 9, 15), B(12, 28, -9, 9, 15), B(-4.4, 4.4, -3.4, 5.4, 23)],
  admiraltyArch: [B(-60, -6, -14, 14, 20), B(6, 60, -14, 14, 20)],
  millenniumBridge: [B(-2.6, 2.6, -65, -59, 7), B(-2.6, 2.6, 59, 65, 7)],
  cenotaph: [B(-2.2, 2.2, -3.4, 3.4, 11)],
  walkieTalkie: [B(-14, 14, -20, 20, 100)],
  cheesegrater: [B(-15, 15, -26, 26, 60)],
  btTower: [B(-7.5, 7.5, -7.5, 7.5, 120)],
  brickViaduct: [B(-30, 30, -5.5, 5.5, 10.4)],
};

/** The nominal solids of a kind in LOCAL coordinates of the spec (applies the swap, the passage clip). */
export function nominalSolids(spec: LandmarkSpec, f: ModelFrame = modelFrame(spec)): NominalBox[] {
  let boxes = SOLIDS[spec.kind].map((b) => (f.swap ? { u0: b.v0, u1: b.v1, v0: b.u0, v1: b.u1, h: b.h } : b));
  if (spec.passage && spec.passage > 0) {
    const pn = spec.passage / f.su;
    const out: NominalBox[] = [];
    for (const b of boxes) {
      if (b.u1 <= -pn || b.u0 >= pn) out.push(b);
      else {
        if (b.u0 < -pn) out.push({ ...b, u1: -pn });
        if (b.u1 > pn) out.push({ ...b, u0: pn });
      }
    }
    boxes = out;
  }
  return boxes;
}

/** The collider boxes of a landmark, inside its footprint (LandmarkSpec half extents). With `passage`, nothing stands
 *  within `passage` metres of the local x = 0 line. */
export function landmarkBoxes(spec: LandmarkSpec): LandmarkBox[] {
  const f = modelFrame(spec);
  const c = Math.cos(spec.heading);
  const s = Math.sin(spec.heading);
  const avg = (f.su + f.sv) / 2;
  return nominalSolids(spec, f).map((b) => {
    const uc = ((b.u0 + b.u1) / 2) * f.su;
    const vc = ((b.v0 + b.v1) / 2) * f.sv;
    const rotated = b.rot !== undefined;
    return {
      // local (u across, v along) -> world: x = cx + u c + v s, z = cz - u s + v c
      x: spec.x + uc * c + vc * s,
      z: spec.z - uc * s + vc * c,
      halfWidth: ((b.u1 - b.u0) / 2) * (rotated ? avg : f.su),
      halfDepth: ((b.v1 - b.v0) / 2) * (rotated ? avg : f.sv),
      heading: spec.heading + (b.rot ?? 0),
      height: b.h * spec.heightScale,
    };
  });
}
