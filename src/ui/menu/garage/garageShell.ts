// The garage shell: floor, walls, columns, ceiling structure (beams, ducts, pipes, trays), the light frames and the
// turntable stage. Geometry only (core/geo/GeoSet); materials are chosen by key (garageMaterials).
import { GeoSet } from "../../../core/geo/GeoSet";
import type { Geo, RGB, V3 } from "../../../core/geo/GeoSet";
import { FLOOR_DECAL } from "./garageTextures";
import { PHOTO_TILE } from "./garageMaterials";
import { ROOM } from "./garageLayout";

const { x0: X0, x1: X1, z0: Z0, z1: Z1, h: H } = ROOM;

export const C = {
  wainscot: [0.2, 0.24, 0.3] as RGB,
  baseboard: [0.07, 0.08, 0.1] as RGB,
  stripe: [0.85, 0.46, 0.1] as RGB,
  plaster: [0.62, 0.64, 0.7] as RGB,
  plasterWarm: [0.7, 0.66, 0.62] as RGB,
  ceiling: [0.3, 0.31, 0.34] as RGB,
  beam: [0.2, 0.22, 0.26] as RGB,
  steel: [1, 1, 1] as RGB,
  red: [0.62, 0.05, 0.04] as RGB,
  orange: [0.95, 0.36, 0.08] as RGB,
  yellow: [0.9, 0.68, 0.06] as RGB,
  black: [0.05, 0.05, 0.06] as RGB,
  white: [0.82, 0.83, 0.84] as RGB,
  blue: [0.1, 0.25, 0.55] as RGB,
  green: [0.1, 0.4, 0.22] as RGB,
};

type Axis = "+x" | "-x" | "+z" | "-z" | "+y" | "-y";

/** A wall plane cut into cells (so the baked occlusion has vertices to live on), metric UVs. */
export function wallCells(
  g: Geo,
  axis: Axis,
  fixed: number,
  a0: number,
  a1: number,
  b0: number,
  b1: number,
  cell: number,
  tile: number,
  color: RGB,
): void {
  const na = Math.max(1, Math.round((a1 - a0) / cell));
  const nb = Math.max(1, Math.round((b1 - b0) / cell));
  const da = (a1 - a0) / na;
  const db = (b1 - b0) / nb;
  for (let i = 0; i < na; i++) {
    for (let j = 0; j < nb; j++) {
      const p0 = a0 + i * da;
      const p1 = p0 + da;
      const q0 = b0 + j * db;
      const q1 = q0 + db;
      const ca = (p0 + p1) / 2;
      const cb = (q0 + q1) / 2;
      switch (axis) {
        case "+z": // back wall: a = x, b = y
          g.face("+z", ca, cb, fixed, da, db, [p0 / tile, q0 / tile, p1 / tile, q1 / tile], { c: color });
          break;
        case "-z": // front wall
          g.face("-z", ca, cb, fixed, da, db, [-p1 / tile, q0 / tile, -p0 / tile, q1 / tile], { c: color });
          break;
        case "+x": // left wall: a = z, w runs along -z
          g.face("+x", fixed, cb, ca, da, db, [-p1 / tile, q0 / tile, -p0 / tile, q1 / tile], { c: color });
          break;
        case "-x": // right wall
          g.face("-x", fixed, cb, ca, da, db, [p0 / tile, q0 / tile, p1 / tile, q1 / tile], { c: color });
          break;
        case "+y": // floor: a = x, b = z (h runs along -z)
          g.face("+y", ca, fixed, cb, da, db, [p0 / tile, -q1 / tile, p1 / tile, -q0 / tile], { c: color });
          break;
        default: // ceiling
          g.face("-y", ca, fixed, cb, da, db, [p0 / tile, q0 / tile, p1 / tile, q1 / tile], { c: color });
      }
    }
  }
}

/** Floor, decal layer, four walls in bands, ceiling slab. */
export function buildRoomPlanes(S: GeoSet): void {
  wallCells(S.mat("floor"), "+y", 0, X0, X1, Z0, Z1, 0.8, PHOTO_TILE.floor, [1, 1, 1]);
  // decals sit 3 mm above the floor over the area the texture covers
  const d = FLOOR_DECAL;
  S.mat("decal").face("+y", (d.x0 + d.x1) / 2, 0.003, (d.z0 + d.z1) / 2, d.x1 - d.x0, d.z1 - d.z0, [0, 0, 1, 1], {
    c: [1, 1, 1],
  });

  const t = PHOTO_TILE.wall;
  const bands: [number, number, RGB][] = [
    [0, 0.14, C.baseboard],
    [0.14, 1.3, C.wainscot],
    [1.3, 1.4, C.stripe],
    [1.4, H, C.plaster],
  ];
  for (const [y0, y1, col] of bands) {
    const warm = col === C.plaster;
    wallCells(S.mat("wall"), "+z", Z0, X0, X1, y0, y1, 0.8, t, warm ? C.plasterWarm : col);
    wallCells(S.mat("wall"), "+x", X0, Z0, Z1, y0, y1, 0.8, t, col);
    wallCells(S.mat("wall"), "-x", X1, Z0, Z1, y0, y1, 0.8, t, col);
    wallCells(S.mat("wall"), "-z", Z1, X0, X1, y0, y1, 1.6, t, col);
  }
  wallCells(S.mat("conc"), "-y", H, X0, X1, Z0, Z1, 1.2, 2.4, C.ceiling);
}

/** An I-section steel member along an axis: `length` along local y after the caller's transform. */
function iBeam(g: Geo, len: number, w: number, d: number, tf: number, c: RGB): void {
  g.box(0, 0, 0, d, len, tf * 0.45, { c, bevel: 0.004 });
  g.box(0, 0, -w / 2 + tf / 2, d, len, tf, { c, bevel: 0.006 });
  g.box(0, 0, w / 2 - tf / 2, d, len, tf, { c, bevel: 0.006 });
}

/** Structural columns on the walls, with hazard bands at the foot. */
export function buildColumns(S: GeoSet): void {
  const place = (x: number, z: number, faceRot: number): void => {
    S.at(x, H / 2, z, faceRot, () => {
      iBeam(S.mat("paint"), H, 0.34, 0.2, 0.035, C.beam);
      // base plate, bolts and a guard
      S.mat("darkMetal").box(0, -H / 2 + 0.01, 0, 0.5, 0.02, 0.4, { c: [0.3, 0.3, 0.32], bevel: 0.004 });
    });
    S.at(x, 0, z, faceRot, () => {
      S.mat("hazard").box(0, 0.55, 0, 0.4, 1.1, 0.42, { uvTile: 0.5, bevel: 0.01 });
      S.mat("steel").box(0, 1.1, 0, 0.42, 0.02, 0.44, { bevel: 0.005 });
      for (const sx of [-1, 1])
        for (const sz of [-1, 1])
          S.mat("steel").cyl([sx * 0.2, 0.02, sz * 0.15], [sx * 0.2, 0.05, sz * 0.15], 0.018, 0.018, 6, true);
    });
  };
  for (const x of [-4.4, 4.4]) place(x, Z0 + 0.2, 0);
  place(X0 + 0.2, Z0 + 0.2, 0);
  place(X1 - 0.2, Z0 + 0.2, 0);
  for (const z of [0.2, 5.4, 10.6]) {
    place(X0 + 0.2, z, Math.PI / 2);
    place(X1 - 0.2, z, Math.PI / 2);
  }
}

/** Beams, ducts, pipes, trays and suspension: the ceiling's structure. */
export function buildCeiling(S: GeoSet): void {
  const beam = S.mat("paint");
  // cross beams (along x) tight against the slab
  for (const z of [-6.2, -2.2, 1.8, 5.8, 9.8, 13.8]) {
    S.at(0, H - 0.17, z, 0, () => {
      S.rotZ(Math.PI / 2);
      iBeam(beam, X1 - X0 - 0.1, 0.3, 0.3, 0.025, C.beam);
    });
  }
  // longitudinal girders below them with bolt plates at the crossings
  for (const x of [-6, 0, 6]) {
    S.at(x, H - 0.55, (Z0 + Z1) / 2, 0, () => {
      S.rotX(Math.PI / 2);
      iBeam(beam, Z1 - Z0 - 0.1, 0.38, 0.4, 0.03, [0.24, 0.26, 0.3]);
    });
    for (const z of [-6.2, -2.2, 1.8, 5.8, 9.8, 13.8]) {
      S.mat("darkMetal").box(x, H - 0.38, z, 0.42, 0.012, 0.42, { c: [0.28, 0.28, 0.3], bevel: 0.004 });
      for (const sx of [-1, 1])
        for (const sz of [-1, 1])
          S.mat("steel").cyl(
            [x + sx * 0.16, H - 0.38, z + sz * 0.16],
            [x + sx * 0.16, H - 0.4, z + sz * 0.16],
            0.014,
            0.014,
            6,
            true,
          );
    }
  }
  // rectangular galvanised duct along z, with flange collars and hanger rods
  const dx = -5.0;
  const dy = 4.95;
  S.mat("galv").box(dx, dy, (Z0 + Z1) / 2, 0.7, 0.46, Z1 - Z0 - 0.4, { c: [0.8, 0.82, 0.86], bevel: 0.012 });
  for (let z = Z0 + 0.8; z < Z1 - 0.4; z += 1.5) {
    S.mat("galv").box(dx, dy, z, 0.78, 0.54, 0.06, { c: [0.7, 0.72, 0.76], bevel: 0.01 });
    for (const sx of [-1, 1])
      S.mat("darkMetal").cyl([dx + sx * 0.3, dy + 0.27, z], [dx + sx * 0.3, H - 0.55, z], 0.008, 0.008, 5, false, {
        c: [0.3, 0.3, 0.32],
      });
    S.mat("darkMetal").box(dx, dy - 0.25, z, 0.76, 0.02, 0.03, { c: [0.3, 0.3, 0.32] });
  }
  // round spiral duct along the back wall
  S.at(0, 5.05, Z0 + 0.55, 0, () => {
    S.rotZ(Math.PI / 2);
    S.mat("galv").cyl([0, -(X1 - X0) / 2 + 0.2, 0], [0, (X1 - X0) / 2 - 0.2, 0], 0.3, 0.3, 20, true, {
      c: [0.8, 0.82, 0.86],
    });
    for (let x = -7.4; x < 7.5; x += 1.2)
      S.mat("galv").cyl([0, x, 0], [0, x + 0.05, 0], 0.318, 0.318, 20, true, { c: [0.66, 0.68, 0.72] });
  });
  for (let x = -7.4; x < 7.5; x += 2.4) {
    S.mat("darkMetal").box(x, 5.4, Z0 + 0.55, 0.04, 0.55, 0.04, { c: [0.3, 0.3, 0.32] });
    S.mat("darkMetal").box(x, 4.76, Z0 + 0.55, 0.12, 0.02, 0.6, { c: [0.3, 0.3, 0.32] });
  }
  // sprinkler main (red) along z with heads, and a branch across the back
  const rp = (a: V3, b: V3, r: number): void => S.mat("paint").cyl(a, b, r, r, 10, true, { c: [0.7, 0.04, 0.03] });
  rp([6.6, 5.45, Z0 + 0.3], [6.6, 5.45, Z1 - 0.3], 0.055);
  for (let z = Z0 + 1.2; z < Z1 - 0.5; z += 2.2) {
    rp([6.6, 5.45, z], [6.6, 5.2, z], 0.02);
    S.mat("steel").cyl([6.6, 5.2, z], [6.6, 5.14, z], 0.022, 0.02, 8, true);
    S.mat("steel").cyl([6.6, 5.14, z], [6.6, 5.1, z], 0.006, 0.006, 6, true);
    S.mat("paint").cyl([6.6, 5.1, z], [6.6, 5.08, z], 0.02, 0.02, 8, true, { c: [0.8, 0.1, 0.05] });
    S.mat("darkMetal").box(6.6, 5.5, z + 0.5, 0.1, 0.04, 0.03, { c: [0.3, 0.3, 0.32] });
  }
  rp([-7.4, 5.2, Z0 + 1.1], [7.4, 5.2, Z0 + 1.1], 0.04);
  for (let x = -6.2; x < 7; x += 2.4) {
    rp([x, 5.2, Z0 + 1.1], [x, 5.0, Z0 + 1.1], 0.018);
    S.mat("steel").cyl([x, 5.0, Z0 + 1.1], [x, 4.94, Z0 + 1.1], 0.02, 0.018, 8, true);
  }
  // cable trays along the back wall and the left wall, with cable bundles
  const tray = (x: number, y: number, z: number, along: "x" | "z", len: number): void => {
    S.at(x, y, z, along === "x" ? 0 : Math.PI / 2, () => {
      S.mat("galv").box(0, 0, 0, len, 0.012, 0.3, { c: [0.7, 0.72, 0.76] });
      S.mat("galv").box(0, 0.04, -0.15, len, 0.08, 0.012, { c: [0.7, 0.72, 0.76] });
      S.mat("galv").box(0, 0.04, 0.15, len, 0.08, 0.012, { c: [0.7, 0.72, 0.76] });
      for (let u = -len / 2 + 0.2; u < len / 2; u += 0.3)
        S.mat("galv").box(u, -0.008, 0, 0.018, 0.008, 0.3, { c: [0.62, 0.64, 0.68] });
      const cables: [number, RGB][] = [
        [-0.08, [0.05, 0.05, 0.06]],
        [0, [0.7, 0.05, 0.04]],
        [0.07, [0.05, 0.05, 0.06]],
      ];
      for (const [cz, cc] of cables)
        S.mat("rubber").cyl([-len / 2 + 0.05, 0.03, cz], [len / 2 - 0.05, 0.03, cz], 0.022, 0.022, 7, false, { c: cc });
      for (let u = -len / 2 + 0.6; u < len / 2; u += 1.2) {
        S.mat("darkMetal").box(u, -0.07, 0.16, 0.03, 0.12, 0.28, { c: [0.3, 0.3, 0.32] });
      }
    });
  };
  tray(0, 4.45, Z0 + 0.22, "x", X1 - X0 - 0.4);
  tray(X0 + 0.22, 4.2, 4, "z", Z1 - Z0 - 4.0);
}

/** A hanging linear tube fixture: housing, emissive tube, two suspension cables. */
function tubeLight(S: GeoSet, x: number, y: number, z: number, len: number, emissiveKey: string): void {
  S.at(x, y, z, 0, () => {
    S.mat("paint").box(0, 0, 0, len, 0.07, 0.18, { c: [0.7, 0.72, 0.74], bevel: 0.015 });
    S.mat("paint").box(0, -0.045, 0.09, len, 0.02, 0.012, { c: [0.7, 0.72, 0.74] });
    S.mat("paint").box(0, -0.045, -0.09, len, 0.02, 0.012, { c: [0.7, 0.72, 0.74] });
    S.mat(emissiveKey).box(0, -0.043, 0, len - 0.08, 0.028, 0.1, { bevel: 0.01 });
    for (const sx of [-1, 1]) {
      S.mat("darkMetal").cyl(
        [sx * (len / 2 - 0.15), 0.035, 0],
        [sx * (len / 2 - 0.15), H - y - 0.05, 0],
        0.005,
        0.005,
        4,
        false,
        { c: [0.3, 0.3, 0.32] },
      );
      S.mat("darkMetal").box(sx * (len / 2 - 0.15), 0.04, 0, 0.03, 0.025, 0.03, { c: [0.3, 0.3, 0.32] });
    }
  });
}

/** Tube lights over the room, and the old flickering one (own material). */
export function buildHangingLights(S: GeoSet): void {
  const zs = [-5.2, -2.2, 0.8, 3.8, 6.8, 9.8, 12.8];
  for (const z of zs) {
    tubeLight(S, -3.8, 4.5, z, 1.5, "eWhite");
    tubeLight(S, 3.8, 4.5, z, 1.5, "eWhite");
  }
  for (const z of [-5.2, 0.8, 6.8]) {
    tubeLight(S, -7.0, 4.4, z, 1.5, "eWhite");
    tubeLight(S, 7.0, 4.4, z, 1.5, "eWhite");
  }
  tubeLight(S, -6.2, 4.15, -4.4, 1.5, "eFlicker");
}

/** The softbox over the car: a frame of diffuser panels, mullions, accent LEDs and suspension. */
export function buildSoftbox(S: GeoSet): void {
  const y = 4.95;
  const W = 6.4;
  const D = 3.6;
  S.at(0, y, 0, 0, () => {
    const frame = S.mat("darkMetal");
    frame.box(0, 0.1, -D / 2, W + 0.2, 0.2, 0.12, { c: [0.16, 0.17, 0.19], bevel: 0.02 });
    frame.box(0, 0.1, D / 2, W + 0.2, 0.2, 0.12, { c: [0.16, 0.17, 0.19], bevel: 0.02 });
    frame.box(-W / 2, 0.1, 0, 0.12, 0.2, D, { c: [0.16, 0.17, 0.19], bevel: 0.02 });
    frame.box(W / 2, 0.1, 0, 0.12, 0.2, D, { c: [0.16, 0.17, 0.19], bevel: 0.02 });
    frame.box(0, 0.19, 0, W, 0.02, D, { c: [0.1, 0.1, 0.12] });
    // four long, crisp strips with dark gaps: they print as lines in the paint
    const strips = 4;
    const sd = 0.36;
    const gap = (D - 0.3 - strips * sd) / (strips - 1);
    for (let j = 0; j < strips; j++) {
      const cz = -D / 2 + 0.15 + sd / 2 + j * (sd + gap);
      S.mat("eWhite").box(0, 0.004, cz, W - 0.3, 0.012, sd);
      frame.box(0, 0.016, cz - sd / 2 - 0.012, W - 0.26, 0.03, 0.024, { c: [0.14, 0.15, 0.17] });
      frame.box(0, 0.016, cz + sd / 2 + 0.012, W - 0.26, 0.03, 0.024, { c: [0.14, 0.15, 0.17] });
    }
    // accent LED lines along the long sides
    S.mat("eCyan").box(0, -0.012, D / 2 + 0.065, W + 0.1, 0.012, 0.014);
    S.mat("eAmber").box(0, -0.012, -D / 2 - 0.065, W + 0.1, 0.012, 0.014);
    for (const sx of [-1, 1])
      for (const sz of [-1, 1]) {
        S.mat("steel").cyl(
          [sx * (W / 2 - 0.2), 0.2, sz * (D / 2 - 0.1)],
          [sx * (W / 2 - 0.5), H - y, sz * (D / 2 - 0.5)],
          0.007,
          0.007,
          5,
          false,
        );
        S.mat("darkMetal").box(sx * (W / 2 - 0.2), 0.22, sz * (D / 2 - 0.1), 0.06, 0.03, 0.06, { c: [0.3, 0.3, 0.32] });
      }
  });
}

/** The turntable platter (rotates with the car: built in its own set) and the static plinth, rim and light ring. */
export function buildPlatter(S: GeoSet): void {
  const R = ROOM.tableR;
  const top = ROOM.tableTop;
  const g = S.mat("tread");
  g.lathe(
    [
      [0, top, 1],
      [R - 0.04, top, 0],
    ],
    72,
    { uvTile: 0.6 },
  );
  // radial seams, a zero mark and bolts
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    S.at(Math.cos(a) * R * 0.5, top, Math.sin(a) * R * 0.5, -a, () => {
      S.mat("darkMetal").box(0, 0.0015, 0, R - 0.1, 0.003, 0.012, { c: [0.1, 0.1, 0.12] });
    });
  }
  for (let i = 0; i < 24; i++) {
    const a = (i / 24) * Math.PI * 2;
    const rr = R - 0.3;
    for (const k of [0.45, 0.9]) {
      S.mat("steel").cyl(
        [Math.cos(a) * rr * k, top, Math.sin(a) * rr * k],
        [Math.cos(a) * rr * k, top + 0.01, Math.sin(a) * rr * k],
        0.022,
        0.02,
        6,
        true,
      );
    }
  }
  S.at(R - 0.45, top + 0.002, 0, 0, () => {
    S.mat("eAmber").box(0, 0, 0, 0.3, 0.004, 0.07);
  });
}

export function buildStage(S: GeoSet): void {
  const R = ROOM.tableR;
  const top = ROOM.tableTop;
  // light ring in a groove between platter and rim, rim, plinth shadow gap
  S.mat("eAmber").lathe(
    [
      [R - 0.04, top - 0.012, 1],
      [R + 0.03, top - 0.012],
    ],
    96,
  );
  S.mat("galv").lathe(
    [
      [R + 0.03, top - 0.012, 1],
      [R + 0.03, top, 0],
      [R + 0.07, top + 0.012, 0],
      [R + 0.19, top + 0.012, 0],
      [R + 0.22, top, 0],
      [R + 0.24, 0.03, 1],
      [R + 0.24, 0.0, 0],
    ],
    96,
    { uvTile: 0.5, c: [0.45, 0.46, 0.5] },
  );
  S.mat("rubber").lathe(
    [
      [R + 0.24, 0.0, 1],
      [R + 0.28, 0.0, 0],
      [R + 0.28, 0.012, 0],
      [R + 0.24, 0.03, 0],
    ],
    96,
  );
  for (let i = 0; i < 36; i++) {
    const a = ((i + 0.5) / 36) * Math.PI * 2;
    const rr = R + 0.13;
    S.mat("darkMetal").cyl(
      [Math.cos(a) * rr, top + 0.012, Math.sin(a) * rr],
      [Math.cos(a) * rr, top + 0.022, Math.sin(a) * rr],
      0.016,
      0.014,
      6,
      true,
      { c: [0.18, 0.18, 0.2] },
    );
  }
  // painted hazard ring on the floor
  const periods = Math.round((Math.PI * 2 * (R + 0.6)) / 0.4 / 2);
  S.mat("hazard").ring(R + 0.32, R + 0.95, 0.005, 96, periods, ((0.63 / 0.8) * 1) / 1);
  S.mat("eAmber").ring(R + 0.28, R + 0.3, 0.006, 96, 1, 1);
}
