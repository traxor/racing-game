// The weapon models of the race: what a car carries on its roof / nose / tail, what flies and what lies on the road.
// Pure maths (GeoSet -> one vertex-coloured buffer per part, no Babylon): the shapes come from shapes.ts (shared with the
// menu garage), the compositions here are sized for the car (a ~1 m launcher on a 4.4 m body) and for a chase camera
// 7 m behind: bold silhouettes, colour bands instead of small detail.
//
// Frame: +z forward, +y up, x right, origin at the mount point (roof / front / rear, `carBody/profiles.ts mountPoints`).
// Loaded rounds are written LAST in the buffer, one by one (`ModelBuf.roundEnd`): showing n rounds = cutting the
// sub-mesh's indexCount to roundEnd[n], so a half-empty rack is the same mesh with a shorter index range.
import { GeoSet } from "../../core/geo/GeoSet";
import type { RGB } from "../../core/geo/GeoSet";
import { assemble } from "../../core/geo/flatten";
import type { KeyTints, ModelBuf } from "../../core/geo/flatten";
import { harpoon, rocket } from "./shapes";
import type { Detail } from "./shapes";

const PI = Math.PI;
const TAU = PI * 2;

/** One material carries every part, so the garage's material keys become colour multipliers. */
export const KEY_TINTS: KeyTints = {
  paint: [1, 1, 1],
  steel: [0.8, 0.82, 0.86],
  darkMetal: [0.28, 0.29, 0.31],
  rubber: [0.07, 0.07, 0.075],
};

/** Bakes a little occlusion: darker where a part meets the plate or the car (`h` metres up), full above. */
const aoUp =
  (h: number) =>
  (_x: number, y: number): number =>
    0.7 + 0.3 * Math.min(1, Math.max(0, (y + 0.03) / h));

function newSet(detail: Detail, aoH = 0.16): GeoSet {
  const S = new GeoSet(aoUp(aoH));
  S.segScale = detail === "far" ? 0.4 : 1;
  return S;
}

/** Which node of the mount a part hangs on (the gatling's turret yaws, its barrels spin inside it). */
export type PartNode = "root" | "turret" | "barrels";

export interface ModelPart {
  readonly node: PartNode;
  readonly data: ModelBuf;
}

export interface WeaponModel {
  readonly id: string;
  readonly detail: Detail;
  readonly parts: readonly ModelPart[];
  /** Discrete rounds shown by charges (0 = the model has none: it shows whole). */
  readonly rounds: number;
}

/** Local origin of the gatling's turret pivot (in the mount frame) and the barrels' pivot (in the turret frame). */
export const GATLING_TURRET_AT: readonly [number, number, number] = [0, 0.2, 0];
export const GATLING_BARRELS_AT: readonly [number, number, number] = [0, 0.02, 0.3];
/** Where the muzzle flash sits in the turret frame. */
export const GATLING_FLASH_Z = 0.95;

// ---------------------------------------------------------------- palettes
const GREY_OLIVE: RGB = [0.34, 0.38, 0.28];
const OFF_WHITE: RGB = [0.82, 0.82, 0.78];
const ORANGE: RGB = [0.95, 0.38, 0.06];
const YELLOW: RGB = [0.92, 0.7, 0.05];
const RED: RGB = [0.78, 0.09, 0.05];
const CYAN: RGB = [0.1, 0.72, 0.95];
const PLATE: RGB = [0.16, 0.17, 0.19];
const STEEL: RGB = [0.62, 0.64, 0.68];
const DARKEST: RGB = [0.04, 0.04, 0.05];

type Cols = readonly [RGB, RGB, RGB];
/** The look of a flying missile kind (`weapons/MissileVisual.ts` PROJECTILE_LOOKS names the same kinds): body, nose, band. */
export const MISSILE_COLOURS: Readonly<Record<string, Cols>> = {
  missile: [GREY_OLIVE, OFF_WHITE, ORANGE],
  tailgunner: [[0.28, 0.36, 0.46], OFF_WHITE, CYAN],
  hornet: [
    [0.66, 0.52, 0.08],
    [0.14, 0.14, 0.15],
    [0.08, 0.08, 0.09],
  ],
  dart: [[0.62, 0.14, 0.08], OFF_WHITE, YELLOW],
  skyhammer: [[0.56, 0.58, 0.6], [0.14, 0.14, 0.16], RED],
};

/** A rocket along +z (or -z when `back`) from its tail at (x, y, z0). */
function rocketZ(
  S: GeoSet,
  at: readonly [number, number, number],
  len: number,
  r: number,
  cols: Cols,
  detail: Detail,
  back = false,
  finSpan = 2.2,
): void {
  S.push()
    .translate(at[0], at[1], at[2])
    .rotX(back ? -PI / 2 : PI / 2);
  rocket(S, len, r, cols[0], cols[1], cols[2], finSpan, detail);
  S.pop();
}

function plate(S: GeoSet, w: number, d: number, y = 0.02, z = 0): void {
  S.mat("darkMetal").box(0, y, z, w, 0.04, d, { c: PLATE, bevel: 0.008 });
}

function finish(
  id: string,
  detail: Detail,
  statics: GeoSet | null,
  rounds: readonly GeoSet[],
  count = rounds.length,
): WeaponModel {
  return { id, detail, parts: [{ node: "root", data: assemble(statics, rounds, KEY_TINTS) }], rounds: count };
}

// ---------------------------------------------------------------- roof
function seeker(detail: Detail, back: boolean): WeaponModel {
  const cols = MISSILE_COLOURS[back ? "tailgunner" : "missile"]!;
  const len = back ? 0.92 : 1.05;
  const r = back ? 0.068 : 0.078;
  const S = newSet(detail);
  plate(S, 0.34, len * 0.9);
  for (const z of [-len * 0.2, len * 0.22])
    for (const sx of [-1, 1])
      S.mat("darkMetal").box(sx * (r + 0.014), 0.1, z, 0.026, 0.12, 0.07, { c: PLATE, bevel: 0.005 });
  const R = newSet(detail);
  rocketZ(R, [0, 0.145, back ? len / 2 : -len / 2], len, r, cols, detail, back);
  return finish(back ? "tailgunner" : "missile", detail, S, [R]);
}

function darts(detail: Detail): WeaponModel {
  const cols = MISSILE_COLOURS.dart!;
  const S = newSet(detail);
  plate(S, 0.44, 0.9);
  const pos: [number, number][] = [
    [-0.09, 0.115],
    [0.09, 0.115],
    [0, 0.21],
  ];
  for (const z of [-0.16, 0.22]) {
    S.push()
      .translate(0, 0.14, z)
      .rotX(PI / 2);
    S.mat("darkMetal").torus(0.145, 0.014, 18, 5, { c: PLATE });
    S.pop();
  }
  const rounds = pos.map(([x, y]) => {
    const R = newSet(detail);
    rocketZ(R, [x, y, -0.45], 0.92, 0.052, cols, detail, false, 2.4);
    return R;
  });
  return finish("darts", detail, S, rounds);
}

function hornet(detail: Detail): WeaponModel {
  const S = newSet(detail);
  plate(S, 0.52, 0.68, 0.02, 0);
  // the pod: a yellow block with a black band, six tubes on the front face with a missile nose in each
  S.mat("paint").box(0, 0.165, -0.02, 0.5, 0.24, 0.62, { c: [0.7, 0.54, 0.07], bevel: 0.025 });
  S.mat("paint").box(0, 0.165, -0.12, 0.505, 0.245, 0.07, { c: [0.08, 0.08, 0.09] });
  S.mat("darkMetal").box(0, 0.3, -0.02, 0.4, 0.02, 0.5, { c: PLATE, bevel: 0.004 });
  const noseCol = MISSILE_COLOURS.hornet!;
  for (const x of [-0.155, 0, 0.155]) {
    for (const y of [0.115, 0.215]) {
      S.mat("darkMetal").cyl([x, y, 0.28], [x, y, 0.3], 0.062, 0.062, 12, true, { c: DARKEST });
      S.push()
        .translate(x, y, 0.3)
        .rotX(PI / 2);
      // a small ogive nose standing out of the tube
      S.mat("paint").lathe(
        [
          [0.048, -0.04, 0],
          [0.046, 0.0],
          [0.036, 0.04],
          [0.02, 0.07],
          [0.0, 0.085],
        ],
        10,
        { c: ORANGE },
      );
      S.pop();
      if (detail === "near") S.mat("steel").torus(0.064, 0.007, 14, 4, { c: STEEL });
    }
  }
  void noseCol;
  return finish("hornet", detail, S, [], 0);
}

function skyhammer(detail: Detail): WeaponModel {
  const cols = MISSILE_COLOURS.skyhammer!;
  const S = newSet(detail, 0.3);
  plate(S, 0.5, 0.5);
  // a collar and two braces standing the missile up
  S.mat("darkMetal").cyl([0, 0.04, 0], [0, 0.14, 0], 0.16, 0.13, 16, true, { c: PLATE });
  for (const sx of [-1, 1]) {
    S.mat("darkMetal").cyl([sx * 0.2, 0.04, 0], [sx * 0.085, 0.4, 0], 0.022, 0.022, 7, true, { c: PLATE });
    S.mat("darkMetal").box(sx * 0.1, 0.4, 0, 0.05, 0.05, 0.1, { c: PLATE, bevel: 0.006 });
  }
  const R = newSet(detail, 0.3);
  R.push().translate(0, 0.13, 0);
  rocket(R, 0.82, 0.105, cols[0], cols[1], cols[2], 1.9, detail);
  // a second, thin warning band low on the body
  R.mat("paint").lathe(
    [
      [0.1055, 0.13],
      [0.1055, 0.17],
    ],
    20,
    { c: cols[2] },
  );
  R.pop();
  return finish("skyhammer", detail, S, [R]);
}

function gatling(detail: Detail): WeaponModel {
  const base = newSet(detail);
  base.mat("darkMetal").box(0, 0.03, 0, 0.42, 0.06, 0.42, { c: PLATE, bevel: 0.01 });
  base.mat("darkMetal").cyl([0, 0.06, 0], [0, 0.16, 0], 0.115, 0.1, 16, true, { c: [0.2, 0.21, 0.24] });
  base.mat("steel").torus(0.115, 0.012, 16, 4, { c: STEEL });

  // the turret frame: origin at GATLING_TURRET_AT
  const turret = newSet(detail, 0.3);
  turret.mat("paint").box(0, 0.06, -0.02, 0.27, 0.2, 0.34, { c: [0.3, 0.34, 0.22], bevel: 0.025 });
  turret.mat("paint").box(0, 0.19, -0.04, 0.2, 0.05, 0.26, { c: [0.22, 0.25, 0.17], bevel: 0.012 });
  turret.mat("paint").box(0.17, 0.08, -0.02, 0.1, 0.12, 0.2, { c: [0.7, 0.52, 0.12], bevel: 0.015 }); // the ammo box
  turret.mat("darkMetal").cyl([0, 0.02, 0.15], [0, 0.02, 0.3], 0.09, 0.08, 14, true, { c: [0.14, 0.15, 0.17] });
  turret.mat("steel").box(0, 0.045, -0.2, 0.16, 0.1, 0.06, { c: [0.45, 0.46, 0.5], bevel: 0.01 });

  // the barrels' frame: origin at GATLING_BARRELS_AT, spinning about z
  const barrels = newSet(detail, 0.3);
  barrels.mat("steel").cyl([0, 0, -0.12], [0, 0, 0.52], 0.04, 0.04, 12, true, { c: [0.35, 0.36, 0.4] });
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * TAU;
    const y = Math.sin(a) * 0.062;
    const x = Math.cos(a) * 0.062;
    barrels.mat("steel").cyl([x, y, -0.1], [x, y, 0.58], 0.02, 0.018, 8, true, { c: [0.2, 0.21, 0.24] });
    if (detail === "near")
      barrels.mat("darkMetal").cyl([x, y, 0.58], [x, y, 0.6], 0.016, 0.016, 8, true, { c: DARKEST });
  }
  for (const z of detail === "far" ? [0.3] : [0.0, 0.3, 0.5]) {
    barrels.mat("darkMetal").cyl([0, 0, z], [0, 0, z + 0.035], 0.095, 0.095, 16, true, { c: [0.22, 0.23, 0.26] });
  }
  return {
    id: "gatling",
    detail,
    parts: [
      { node: "root", data: assemble(base, [], KEY_TINTS) },
      { node: "turret", data: assemble(turret, [], KEY_TINTS) },
      { node: "barrels", data: assemble(barrels, [], KEY_TINTS) },
    ],
    rounds: 0,
  };
}

function chainshot(detail: Detail): WeaponModel {
  const S = newSet(detail);
  plate(S, 0.52, 0.7, 0.02, -0.02);
  S.mat("paint").box(0, 0.12, -0.18, 0.46, 0.15, 0.34, { c: [0.3, 0.33, 0.26], bevel: 0.02 });
  S.mat("paint").box(0, 0.12, -0.18, 0.465, 0.04, 0.345, { c: YELLOW });
  const rounds: GeoSet[] = [];
  for (const sx of [-1, 1]) {
    S.mat("darkMetal").cyl([sx * 0.125, 0.17, -0.05], [sx * 0.125, 0.17, 0.3], 0.082, 0.085, 14, true, {
      c: [0.2, 0.21, 0.24],
    });
    if (detail === "near")
      S.mat("darkMetal").cyl([sx * 0.125, 0.17, 0.3], [sx * 0.125, 0.17, 0.32], 0.095, 0.095, 14, true, { c: DARKEST });
    // the loaded weight in the muzzle and its chain looped back over the block to a ring bolt
    const W = newSet(detail);
    W.push().translate(sx * 0.125, 0.17, 0.3);
    W.mat("steel").lathe(
      [
        [0.0, -0.085, 1],
        [0.06, -0.06],
        [0.082, -0.01],
        [0.075, 0.03],
        [0.04, 0.07],
        [0.0, 0.085],
      ],
      14,
      { c: [0.66, 0.68, 0.72] },
    );
    W.pop();
    const links = detail === "far" ? 4 : 7;
    for (let i = 0; i < links; i++) {
      const t = (i + 0.5) / links;
      W.push().translate(sx * (0.125 * (1 - t)), 0.205 + 0.11 * Math.sin(t * PI), 0.3 - 0.52 * t);
      W.rotX(-0.35 * Math.cos(t * PI));
      if (i % 2) W.rotZ(PI / 2);
      W.scale(1, 1, 1.5);
      W.mat("steel").torus(0.026, 0.0075, 8, 4, { c: [0.55, 0.56, 0.6] });
      W.pop();
    }
    rounds.push(W);
  }
  S.mat("steel").cyl([0, 0.2, -0.24], [0, 0.26, -0.24], 0.022, 0.022, 8, true, { c: STEEL });
  return finish("chainshot", detail, S, rounds);
}

// ---------------------------------------------------------------- front
function grapple(detail: Detail): WeaponModel {
  const S = newSet(detail, 0.2);
  // a low launcher in the nose: a flat housing with two bores and a hinge bar
  S.mat("paint").box(0, 0.0, -0.02, 0.44, 0.1, 0.34, { c: [0.22, 0.24, 0.2], bevel: 0.02 });
  S.mat("paint").box(0, 0.055, -0.02, 0.445, 0.02, 0.345, { c: ORANGE });
  const rounds: GeoSet[] = [];
  for (const sx of [-1, 1]) {
    S.mat("darkMetal").cyl([sx * 0.12, 0.01, 0.14], [sx * 0.12, 0.01, 0.17], 0.055, 0.055, 12, true, { c: DARKEST });
    S.mat("steel").torus(0.058, 0.007, 14, 4, { c: STEEL });
    const R = newSet(detail, 0.2);
    // the loaded harpoon points forward out of the bore
    R.push()
      .translate(sx * 0.12, 0.01, -0.25)
      .rotY(-PI / 2)
      .scale(0.8);
    harpoon(R, 0.5);
    R.pop();
    rounds.push(R);
  }
  return finish("grapple", detail, S, rounds);
}

// ---------------------------------------------------------------- rear
function mineRack(detail: Detail, body: RGB = [0.5, 0.06, 0.04]): WeaponModel {
  const S = newSet(detail, 0.12);
  S.mat("darkMetal").box(0, 0.015, 0, 0.5, 0.03, 0.4, { c: PLATE, bevel: 0.006 });
  for (const sx of [-1, 1]) S.mat("darkMetal").box(sx * 0.235, 0.05, 0, 0.03, 0.06, 0.4, { c: PLATE, bevel: 0.006 });
  S.mat("darkMetal").box(0, 0.05, 0.19, 0.5, 0.06, 0.03, { c: PLATE, bevel: 0.006 });
  const R = newSet(detail, 0.12);
  R.push().translate(0, 0.03, 0).scale(0.68);
  mineModel(R, body);
  R.pop();
  return finish("mine", detail, S, [R]);
}

/** A mine: a dome on a disc, a ring, a sensor and three lugs, centred on the origin, 0.48 m wide. */
export function mineModel(S: GeoSet, body: RGB, ring: RGB = YELLOW): void {
  S.mat("paint").lathe(
    [
      [0, 0.0, 1],
      [0.23, 0.0, 0],
      [0.24, 0.02],
      [0.235, 0.05],
      [0.2, 0.065],
      [0.12, 0.085],
      [0.05, 0.1],
      [0, 0.105],
    ],
    28,
    { c: body },
  );
  S.mat("paint").torus(0.17, 0.008, 28, 5, { c: ring });
  S.mat("darkMetal").cyl([0, 0.1, 0], [0, 0.125, 0], 0.03, 0.025, 12, true, { c: [0.1, 0.1, 0.1] });
  S.mat("steel").cyl([0, 0.125, 0], [0, 0.135, 0], 0.012, 0.012, 8, true, { c: STEEL });
  for (let i = 0; i < 3; i++) {
    S.push().rotY((i / 3) * TAU);
    S.mat("steel").box(0.2, 0.045, 0, 0.04, 0.03, 0.05, { c: STEEL, bevel: 0.005 });
    S.pop();
  }
}

function spikesRack(detail: Detail): WeaponModel {
  const S = newSet(detail, 0.12);
  S.mat("darkMetal").box(0, 0.02, 0, 0.5, 0.04, 0.24, { c: PLATE, bevel: 0.006 });
  // two folded yellow plates with black chevrons, spikes on the top one
  S.mat("paint").box(0, 0.058, 0, 0.48, 0.035, 0.22, { c: YELLOW, bevel: 0.006 });
  S.mat("paint").box(0, 0.094, -0.02, 0.46, 0.035, 0.18, { c: [0.85, 0.65, 0.05], bevel: 0.006 });
  for (let i = 0; i < 6; i++)
    S.mat("paint").box(-0.2 + i * 0.08, 0.1135, -0.02, 0.035, 0.004, 0.18, { c: [0.06, 0.06, 0.07] });
  const n = detail === "far" ? 6 : 12;
  for (let i = 0; i < n; i++) {
    const x = -0.21 + (i * 0.42) / (n - 1);
    S.mat("steel").cyl([x, 0.112, -0.02], [x, 0.2, -0.02], 0.016, 0.002, 6, false, { c: [0.9, 0.92, 0.96] });
  }
  return finish("spikes", detail, S, [], 0);
}

function oilDrum(detail: Detail): WeaponModel {
  const S = newSet(detail, 0.25);
  S.mat("darkMetal").box(0, 0.015, 0, 0.3, 0.03, 0.3, { c: PLATE, bevel: 0.006 });
  S.mat("paint").cyl([0, 0.03, 0.02], [0, 0.31, 0.02], 0.115, 0.115, 16, true, { c: [0.08, 0.08, 0.09] });
  S.mat("paint").cyl([0, 0.14, 0.02], [0, 0.2, 0.02], 0.1165, 0.1165, 16, false, { c: [0.9, 0.55, 0.05] });
  S.mat("steel").cyl([0, 0.31, 0.02], [0, 0.34, 0.02], 0.04, 0.03, 10, true, { c: STEEL });
  // a nozzle pointing back and down
  S.push()
    .translate(0, 0.33, 0.02)
    .rotX(-PI / 2 - 0.5);
  S.mat("steel").cyl([0, 0, 0], [0, 0.2, 0], 0.022, 0.026, 8, true, { c: STEEL });
  S.pop();
  S.mat("darkMetal").cyl([0.115, 0.14, 0.02], [-0.115, 0.14, 0.02], 0.004, 0.004, 4, false, { c: PLATE });
  return finish("oil", detail, S, [], 0);
}

function barrierBlock(detail: Detail): WeaponModel {
  const S = newSet(detail, 0.2);
  S.mat("darkMetal").box(0, 0.015, 0, 0.5, 0.03, 0.24, { c: PLATE, bevel: 0.006 });
  S.mat("paint").box(0, 0.12, 0, 0.5, 0.18, 0.2, { c: [0.9, 0.9, 0.86], bevel: 0.012 });
  for (let i = 0; i < 4; i++) {
    S.mat("paint").box(-0.1875 + i * 0.125, 0.12, 0, 0.0625, 0.182, 0.202, { c: ORANGE });
  }
  S.mat("darkMetal").cyl([-0.26, 0.22, 0], [0.26, 0.22, 0], 0.016, 0.016, 8, true, { c: PLATE });
  S.mat("darkMetal").box(0, 0.12, 0.103, 0.46, 0.03, 0.008, { c: PLATE });
  return finish("barrier", detail, S, [], 0);
}

function smokeRow(detail: Detail): WeaponModel {
  const S = newSet(detail, 0.12);
  // three upright canisters on a plate: pale bodies, a fat red cap and a hazard-yellow band, bold from the chase camera
  S.mat("darkMetal").box(0, 0.015, 0, 0.56, 0.03, 0.3, { c: PLATE, bevel: 0.006 });
  for (const x of [-0.17, 0, 0.17]) {
    S.mat("paint").cyl([x, 0.03, 0], [x, 0.27, 0], 0.075, 0.075, 14, true, { c: [0.78, 0.8, 0.82] });
    S.mat("paint").cyl([x, 0.07, 0], [x, 0.12, 0], 0.079, 0.079, 14, false, { c: YELLOW });
    S.mat("paint").cyl([x, 0.27, 0], [x, 0.3, 0], 0.075, 0.04, 14, true, { c: RED });
    S.mat("darkMetal").cyl([x, 0.3, 0], [x, 0.33, 0], 0.025, 0.025, 8, true, { c: DARKEST });
  }
  S.mat("darkMetal").box(0, 0.2, 0, 0.5, 0.02, 0.02, { c: PLATE });
  return finish("smoke", detail, S, [], 0);
}

function flareBlock(detail: Detail): WeaponModel {
  const S = newSet(detail, 0.2);
  S.mat("darkMetal").box(0, 0.015, 0, 0.42, 0.03, 0.3, { c: PLATE, bevel: 0.006 });
  // the block leans back: two fat tubes point up and to the rear, each with a bright flare
  S.push().translate(0, 0.05, 0).rotX(-0.62);
  S.mat("paint").box(0, 0.11, 0, 0.38, 0.14, 0.24, { c: [0.3, 0.34, 0.28], bevel: 0.014 });
  S.mat("paint").box(0, 0.11, 0, 0.385, 0.03, 0.245, { c: YELLOW });
  const rounds: GeoSet[] = [];
  for (const sx of [-1, 1]) {
    S.mat("darkMetal").cyl([sx * 0.09, 0.17, 0], [sx * 0.09, 0.2, 0], 0.07, 0.07, 12, true, { c: DARKEST });
    const R = newSet(detail, 0.2);
    R.push()
      .translate(0, 0.05, 0)
      .rotX(-0.62)
      .translate(sx * 0.09, 0.17, 0);
    R.mat("paint").cyl([0, 0, 0], [0, 0.18, 0], 0.05, 0.05, 10, true, { c: [0.8, 0.12, 0.07] });
    R.mat("paint").cyl([0, 0.18, 0], [0, 0.24, 0], 0.05, 0.03, 10, true, { c: [1.0, 0.55, 0.1] });
    R.pop();
    rounds.push(R);
  }
  S.pop();
  return finish("flares", detail, S, rounds);
}

function boostBottle(detail: Detail): WeaponModel {
  const S = newSet(detail, 0.2);
  const blue: RGB = [0.1, 0.3, 0.72];
  S.mat("darkMetal").box(0, 0.015, 0, 0.3, 0.03, 0.5, { c: PLATE, bevel: 0.006 });
  // the bottle lies along z: a proper rounded body (lathe about its axis), a white stripe, a chrome valve and a gauge
  S.push()
    .translate(0, 0.14, 0.02)
    .rotX(PI / 2);
  S.mat("paint").lathe(
    [
      [0.0, -0.2, 1],
      [0.05, -0.19],
      [0.09, -0.15],
      [0.105, -0.08],
      [0.105, 0.1],
      [0.09, 0.16],
      [0.05, 0.2],
      [0.03, 0.215],
    ],
    detail === "far" ? 8 : 18,
    { c: blue },
  );
  S.mat("paint").lathe(
    [
      [0.1065, -0.03],
      [0.1065, 0.05],
    ],
    detail === "far" ? 8 : 18,
    { c: OFF_WHITE },
  );
  S.pop();
  // the valve and gauge on top, a bell nozzle at the back glowing orange inside
  S.mat("steel").cyl([0, 0.24, 0.12], [0, 0.31, 0.12], 0.03, 0.03, 10, true, { c: [0.8, 0.82, 0.86] });
  S.mat("paint").box(0, 0.33, 0.12, 0.12, 0.05, 0.02, { c: RED });
  S.push()
    .translate(0, 0.14, -0.22)
    .rotX(-PI / 2);
  S.mat("steel").lathe(
    [
      [0.035, 0.0, 1],
      [0.05, 0.05],
      [0.09, 0.15],
    ],
    detail === "far" ? 8 : 14,
    { c: [0.55, 0.56, 0.6] },
  );
  S.pop();
  for (const z of [-0.08, 0.14]) S.mat("darkMetal").box(0, 0.14, z, 0.26, 0.02, 0.03, { c: PLATE });
  return finish("boost", detail, S, [], 0);
}

// ---------------------------------------------------------------- registry
export const WEAPON_MODEL_IDS = [
  "missile",
  "tailgunner",
  "darts",
  "hornet",
  "skyhammer",
  "gatling",
  "chainshot",
  "grapple",
  "mine",
  "spikes",
  "oil",
  "barrier",
  "smoke",
  "flares",
  "boost",
] as const;
export type WeaponModelId = (typeof WEAPON_MODEL_IDS)[number];

/** Builds the model of a mounted item at a detail level (a pure function of its arguments). */
export function buildWeaponModel(id: WeaponModelId, detail: Detail): WeaponModel {
  switch (id) {
    case "missile":
      return seeker(detail, false);
    case "tailgunner":
      return seeker(detail, true);
    case "darts":
      return darts(detail);
    case "hornet":
      return hornet(detail);
    case "skyhammer":
      return skyhammer(detail);
    case "gatling":
      return gatling(detail);
    case "chainshot":
      return chainshot(detail);
    case "grapple":
      return grapple(detail);
    case "mine":
      return mineRack(detail);
    case "spikes":
      return spikesRack(detail);
    case "oil":
      return oilDrum(detail);
    case "barrier":
      return barrierBlock(detail);
    case "smoke":
      return smokeRow(detail);
    case "flares":
      return flareBlock(detail);
    case "boost":
      return boostBottle(detail);
  }
}

// ---------------------------------------------------------------- in flight
export const PROJECTILE_MODEL_KINDS = [
  "missile",
  "tailgunner",
  "hornet",
  "dart",
  "skyhammer",
  "grapple",
  "chainshot",
] as const;
export type ProjectileModelKind = (typeof PROJECTILE_MODEL_KINDS)[number];

/** The same round as the loaded one at flight size (node frame: +z forward, as MissileVisual places the exhaust glow behind it). */
export function buildProjectileModel(kind: ProjectileModelKind, detail: Detail): ModelBuf {
  const S = newSet(detail, 0.1);
  S.segScale = detail === "far" ? 0.4 : 1;
  switch (kind) {
    case "skyhammer": {
      const c = MISSILE_COLOURS.skyhammer!;
      rocketZ(S, [0, 0, -1.175], 2.93, 0.15, c, detail, false, 2.6);
      S.push()
        .translate(0, 0, -1.175)
        .rotX(PI / 2);
      S.mat("paint").lathe(
        [
          [0.151, 2.93 * 0.15],
          [0.151, 2.93 * 0.2],
        ],
        20,
        { c: c[2] },
      );
      S.pop();
      break;
    }
    case "grapple": {
      // a harpoon: shaft, barbed head, fletching and the cable ring at the tail
      S.push()
        .translate(0, 0, -0.6)
        .rotY(-PI / 2)
        .scale(1.05);
      harpoon(S, 1.0);
      S.pop();
      break;
    }
    case "chainshot": {
      const span = 5; // TUNING.weapons.chainshot.spanM (a unit check keeps them equal)
      const steel: RGB = [0.66, 0.68, 0.72];
      for (const sx of [-1, 1]) {
        S.push().translate((sx * span) / 2, 0, 0);
        S.mat("steel").lathe(
          [
            [0.0, -0.225, 1],
            [0.12, -0.19],
            [0.2, -0.1],
            [0.225, 0.0],
            [0.2, 0.1],
            [0.12, 0.19],
            [0.0, 0.225],
          ],
          detail === "far" ? 10 : 18,
          { c: steel },
        );
        S.mat("darkMetal").torus(0.225, 0.02, 18, 4, { c: [0.5, 0.52, 0.56] });
        S.pop();
      }
      const links = 7;
      const pitch = span / (links + 1);
      for (let i = 1; i <= links; i++) {
        S.push().translate(-span / 2 + pitch * i, 0, 0);
        if (i % 2 === 0) S.rotX(PI / 2);
        S.scale(1.6, 1, 1);
        S.mat("steel").torus(0.1, 0.034, 12, 5, { c: [0.7, 0.72, 0.76] });
        S.pop();
      }
      break;
    }
    default: {
      // missile / tailgunner / hornet / dart: one shape, the node's scale makes the kind (PROJECTILE_LOOKS.scale)
      rocketZ(S, [0, 0, -0.75], 2.0, 0.14, MISSILE_COLOURS[kind]!, detail, false, 2.2);
    }
  }
  return assemble(S, [], KEY_TINTS);
}

// ---------------------------------------------------------------- on the road
export type HazardModelKind = "mine" | "spikes" | "barrier";
export interface HazardDims {
  /** Spikes: m across the road and along it. Barrier: length, height, depth. */
  length: number;
  width: number;
  height: number;
}

const CONCRETE: RGB = [0.52, 0.52, 0.5];

/**
 * The visible body of a hazard lying on the road, origin on the ground at its centre (the lamp, the warning strips and the
 * trigger ring of the gameplay stay separate emissive meshes in HazardFx). One mesh each (before: 4, 4 and 9).
 */
export function buildHazardModel(kind: HazardModelKind, d: HazardDims): ModelBuf {
  const S = newSet("near", 0.12);
  if (kind === "mine") {
    // the loaded mine, grown from 0.48 m to 0.86 m
    S.push().scale(1.8);
    mineModel(S, [0.55, 0.05, 0.04]);
    S.pop();
  } else if (kind === "spikes") {
    const L = d.length;
    const W = d.width * 0.9;
    const BASE = 0.08;
    // a dark plate with yellow / black chevron blocks and two rows of steel cones
    S.mat("darkMetal").box(0, BASE / 2, 0, L, BASE, W, { c: [0.16, 0.17, 0.19], bevel: 0.012 });
    const stripes = Math.round(L / 0.25);
    for (let i = 0; i < stripes; i += 2) {
      S.mat("paint").box(-L / 2 + (i + 0.5) * (L / stripes), BASE + 0.002, 0, L / stripes, 0.006, W * 0.98, {
        c: [0.9, 0.68, 0.04],
      });
    }
    const n = 20;
    for (let i = 0; i < n; i++) {
      const x = -L / 2 + (L / n) * (i + 0.5);
      const z = (i % 2 === 0 ? 1 : -1) * W * 0.13;
      S.mat("steel").cyl([x, BASE, z], [x, BASE + 0.33, z], 0.05, 0.004, 7, true, { c: [0.9, 0.92, 0.96] });
    }
  } else {
    // a jersey block: wide foot, sloped waist, narrow top slab with orange / white warning bands
    const L = d.length;
    const H = d.height;
    const D = d.width;
    S.mat("paint").box(0, H * 0.18, 0, L, H * 0.36, D, { c: CONCRETE, bevel: 0.025 });
    S.mat("paint").box(0, H * 0.5, 0, L * 0.995, H * 0.3, D * 0.7, { c: CONCRETE, bevel: 0.02 });
    S.mat("paint").box(0, H * 0.83, 0, L, H * 0.34, D * 0.5, { c: CONCRETE, bevel: 0.02 });
    const n = 6;
    for (let i = 0; i < n; i++) {
      const w = L / n;
      S.mat("paint").box(-L / 2 + w * (i + 0.5), H * 0.9, 0, w * 0.98, H * 0.12, D * 0.52, {
        c: i % 2 === 0 ? [0.85, 0.28, 0.04] : [0.88, 0.88, 0.84],
      });
    }
  }
  return assemble(S, [], KEY_TINTS);
}
