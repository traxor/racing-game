// The upper half of the walls, which would otherwise be empty plaster: windows with a faint night sky, conduit and
// junction boxes, cable trays with drooping cables, pennants and number plates, a wall fan, a speaker, an air line with
// quick couplers, trophy body panels and caged bulkhead lamps over the racks. Geometry only, merged by material.
import { GeoSet } from "../../../core/geo/GeoSet";
import type { RGB, V3 } from "../../../core/geo/GeoSet";
import { ROOM, wallPoint } from "./garageLayout";
import type { WallName } from "./garageLayout";

const TAU = Math.PI * 2;
const { x0: X0, x1: X1, z0: Z0, z1: Z1 } = ROOM;

/** Local frame on a wall (see garageProps.onWall): x to the right as the camera sees it, z out of the wall. */
function onWall(S: GeoSet, wall: WallName, along: number, y: number, f: () => void): void {
  const run = (): void => {
    S.push().scale(-1, 1, 1);
    f();
    S.pop();
  };
  switch (wall) {
    case "back":
      S.at(along, y, Z0, 0, run);
      break;
    case "left":
      S.at(X0, y, along, Math.PI / 2, run);
      break;
    case "right":
      S.at(X1, y, along, -Math.PI / 2, run);
      break;
    default:
      S.at(along, y, Z1, Math.PI, run);
  }
}
void wallPoint;

const BLUES: readonly RGB[] = [
  [0.9, 0.35, 0.08],
  [0.1, 0.6, 0.75],
  [0.85, 0.85, 0.82],
  [0.62, 0.06, 0.05],
  [0.9, 0.7, 0.08],
];

/** A steel-framed window of small panes: dark frame, mullions, a dim night-blue pane that glows a little. */
function window(S: GeoSet, w: number, h: number): void {
  S.mat("darkMetal").box(0, 0, 0.03, w + 0.12, h + 0.12, 0.06, { c: [0.1, 0.11, 0.13], bevel: 0.008 });
  S.mat("eNight").box(0, 0, 0.062, w, h, 0.004);
  const cols = Math.max(2, Math.round(w / 0.45));
  for (let i = 1; i < cols; i++)
    S.mat("darkMetal").box(-w / 2 + (i * w) / cols, 0, 0.07, 0.025, h, 0.02, { c: [0.1, 0.11, 0.13] });
  S.mat("darkMetal").box(0, 0, 0.07, w, 0.025, 0.02, { c: [0.1, 0.11, 0.13] });
  S.mat("galv").box(0, -h / 2 - 0.08, 0.06, w + 0.2, 0.025, 0.14, { c: [0.5, 0.52, 0.56], bevel: 0.004 });
}

/** A run of conduit along x with a junction box and a bend up. */
function conduit(S: GeoSet, len: number, rise: number): void {
  const pts: V3[] = [
    [-len / 2, 0, 0.06],
    [len / 2 - 0.25, 0, 0.06],
    [len / 2, 0.12, 0.06],
    [len / 2, rise - 0.12, 0.06],
    [len / 2, rise, 0.06],
  ];
  S.mat("galv").tube(pts, 0.022, 8, true, { c: [0.7, 0.72, 0.76] });
  for (const x of [-len * 0.35, 0, len * 0.35])
    S.mat("steel").box(x, 0, 0.035, 0.07, 0.06, 0.02, { c: [0.8, 0.8, 0.84] });
  S.mat("paint").box(-len * 0.12, 0, 0.07, 0.22, 0.2, 0.1, { c: [0.45, 0.47, 0.5], bevel: 0.012 });
  for (const sx of [-1, 1])
    for (const sy of [-1, 1])
      S.mat("steel").cyl(
        [-len * 0.12 + sx * 0.08, sy * 0.07, 0.125],
        [-len * 0.12 + sx * 0.08, sy * 0.07, 0.14],
        0.01,
        0.01,
        6,
        true,
      );
}

/** A cable tray along x with a few cables drooping out of it. */
function cableTray(S: GeoSet, len: number): void {
  S.mat("galv").box(0, 0, 0.12, len, 0.04, 0.24, { c: [0.6, 0.62, 0.66], bevel: 0.004 });
  S.mat("galv").box(0, 0.05, 0.005 + 0.02, len, 0.1, 0.012, { c: [0.6, 0.62, 0.66] });
  for (let i = 0; i < 4; i++) {
    const z = 0.04 + i * 0.05;
    S.mat("rubber").cyl([-len / 2, 0.03, z], [len / 2, 0.03, z], 0.012, 0.012, 5, true, {
      c: i % 2 ? [0.08, 0.08, 0.1] : [0.5, 0.1, 0.06],
    });
  }
  // two cables sag out of the tray and hang
  for (const [x, c] of [
    [-len * 0.15, [0.08, 0.08, 0.1]],
    [len * 0.25, [0.5, 0.1, 0.06]],
  ] as const) {
    const path: V3[] = [];
    for (let k = 0; k <= 8; k++) {
      const t = k / 8;
      path.push([x + t * 0.5, -0.5 * Math.sin(t * Math.PI * 0.5) * 0.9 - 0.02, 0.1 + 0.05 * Math.sin(t * Math.PI)]);
    }
    S.mat("rubber").tube(path, 0.011, 5, true, { c });
  }
}

/** A caged bulkhead lamp: a warm glowing dome behind a wire cage, on a short arm. */
function bulkhead(S: GeoSet): void {
  S.mat("darkMetal").box(0, 0, 0.03, 0.12, 0.12, 0.06, { c: [0.2, 0.2, 0.22], bevel: 0.01 });
  S.mat("eWarm").lathe(
    [
      [0, 0.22],
      [0.09, 0.2],
      [0.13, 0.12],
      [0.14, 0.05],
      [0.12, 0.0],
    ],
    12,
    { c: [1, 1, 1] },
  );
  S.push()
    .translate(0, 0, 0.0)
    .rotX(Math.PI / 2);
  S.pop();
  for (let k = 0; k < 6; k++) {
    const a = (k / 6) * TAU;
    S.mat("steel").tube(
      [
        [0.12 * Math.cos(a), 0.0, 0.12 * Math.sin(a)],
        [0.17 * Math.cos(a), 0.12, 0.17 * Math.sin(a)],
        [0.0, 0.26, 0.0],
      ],
      0.004,
      4,
      false,
    );
  }
}

/** A round wall fan: ring, grille, hub, four blades, a bracket. */
function wallFan(S: GeoSet): void {
  S.mat("darkMetal").box(0, -0.35, 0.05, 0.1, 0.5, 0.1, { c: [0.15, 0.16, 0.18] });
  S.push().translate(0, 0, 0.18);
  S.mat("paint").torus(0.32, 0.018, 24, 6, { c: [0.12, 0.13, 0.16] });
  S.mat("paint").torus(0.2, 0.006, 20, 4, { c: [0.12, 0.13, 0.16] });
  S.mat("paint").cyl([0, 0, -0.04], [0, 0, 0.04], 0.06, 0.06, 12, true, { c: [0.8, 0.45, 0.08] });
  for (let k = 0; k < 4; k++) {
    S.push().rotZ((k / 4) * TAU + 0.3);
    S.mat("steel").prism(
      [
        [0.05, -0.03],
        [0.3, -0.07],
        [0.3, 0.05],
        [0.05, 0.03],
      ],
      0.006,
      { c: [0.7, 0.72, 0.76] },
    );
    S.pop();
  }
  S.pop();
}

function speaker(S: GeoSet): void {
  S.mat("plastic").box(0, 0, 0.12, 0.34, 0.5, 0.24, { c: [0.06, 0.06, 0.07], bevel: 0.02 });
  S.mat("darkMetal").cyl([0, 0.1, 0.24], [0, 0.1, 0.255], 0.1, 0.1, 16, true, { c: [0.15, 0.15, 0.17] });
  S.mat("darkMetal").cyl([0, -0.13, 0.24], [0, -0.13, 0.255], 0.06, 0.06, 16, true, { c: [0.15, 0.15, 0.17] });
  S.mat("steel").box(0, 0.32, 0.05, 0.06, 0.2, 0.06);
}

/** A hanging trophy body panel: a curved door skin with a number, hung on two chains. */
function trophyPanel(S: GeoSet, col: RGB, w: number, h: number): void {
  S.mat("paint").box(0, 0, 0.05, w, h, 0.03, { c: col, bevel: 0.012 });
  S.mat("paint").box(0, 0, 0.07, w * 0.8, h * 0.15, 0.012, { c: [0.1, 0.1, 0.12] });
  S.mat("paint").box(w * 0.15, -h * 0.1, 0.07, w * 0.28, h * 0.28, 0.012, { c: [0.92, 0.92, 0.9], bevel: 0.006 });
  S.mat("rubber").box(-w * 0.1, -h * 0.28, 0.065, w * 0.5, 0.02, 0.01);
  for (const sx of [-1, 1])
    S.mat("steel").tube(
      [
        [sx * w * 0.4, h / 2, 0.05],
        [sx * w * 0.4, h / 2 + 0.3, 0.05],
      ],
      0.006,
      4,
      false,
    );
}

/** An air line along x with quick couplers and a drop. */
function airLine(S: GeoSet, len: number): void {
  S.mat("paint").cyl([-len / 2, 0, 0.07], [len / 2, 0, 0.07], 0.02, 0.02, 8, true, { c: [0.1, 0.3, 0.7] });
  for (let i = 0; i < 4; i++) {
    const x = -len / 2 + (len * (i + 0.5)) / 4;
    S.mat("paint").box(x, 0, 0.07, 0.04, 0.05, 0.05, { c: [0.1, 0.3, 0.7] });
    S.mat("paint").cyl([x, 0, 0.07], [x, -0.22, 0.09], 0.01, 0.01, 6, true, { c: [0.1, 0.3, 0.7] });
    S.mat("steel").cyl([x, -0.22, 0.09], [x, -0.3, 0.09], 0.016, 0.016, 8, true, { c: [0.9, 0.9, 0.7] });
  }
  for (let i = 0; i <= 4; i++)
    S.mat("darkMetal").box(-len / 2 + (len * i) / 4, 0, 0.04, 0.03, 0.08, 0.04, { c: [0.15, 0.15, 0.17] });
}

function pennants(S: GeoSet, n: number, spacing: number): void {
  S.mat("rubber").tube(
    [
      [(-n * spacing) / 2, 0.05, 0.05],
      [0, -0.12, 0.06],
      [(n * spacing) / 2, 0.05, 0.05],
    ],
    0.006,
    4,
    false,
  );
  for (let i = 0; i < n; i++) {
    const x = ((i + 0.5) / n - 0.5) * n * spacing;
    const sag = -0.12 * (1 - Math.pow((2 * (i + 0.5)) / n - 1, 2)) + 0.04;
    S.push().translate(x, sag, 0.06);
    S.mat("paint").prism(
      [
        [0, 0],
        [0.14, 0],
        [0.0, -0.26],
      ],
      0.004,
      { c: BLUES[i % BLUES.length] },
    );
    S.pop();
  }
}

function numberPlates(S: GeoSet, n: number): void {
  for (let i = 0; i < n; i++) {
    S.mat("paint").box(i * 0.34, 0, 0.02, 0.3, 0.15, 0.012, {
      c: i % 3 === 0 ? [0.9, 0.7, 0.08] : [0.88, 0.88, 0.85],
      bevel: 0.006,
    });
    S.mat("rubber").box(i * 0.34, 0, 0.028, 0.11, 0.1, 0.004, { c: [0.08, 0.08, 0.09] });
    for (const sx of [-1, 1])
      S.mat("steel").cyl([i * 0.34 + sx * 0.12, 0, 0.026], [i * 0.34 + sx * 0.12, 0, 0.034], 0.008, 0.008, 5, true);
  }
}

export function buildDecor(S: GeoSet, low: boolean): void {
  // back wall
  for (const x of [-6.4, -3.0, 3.0, 6.4]) onWall(S, "back", x, 3.1, () => bulkhead(S));
  onWall(S, "back", -6.3, 4.4, () => window(S, 2.2, 0.7));
  onWall(S, "back", 6.3, 4.4, () => window(S, 2.2, 0.7));
  onWall(S, "back", 0, 4.9, () => conduit(S, 6.5, 0.7));
  onWall(S, "back", -3.0, 3.75, () => pennants(S, 8, 0.28));
  onWall(S, "back", 3.2, 3.75, () => pennants(S, 8, 0.28));
  onWall(S, "back", 6.2, 3.35, () => numberPlates(S, 4));
  onWall(S, "back", -5.0, 3.35, () => numberPlates(S, 3));
  if (low) {
    // phones: windows, lamps and the long runs only
    onWall(S, "left", 6.0, 4.4, () => window(S, 2.6, 0.7));
    onWall(S, "right", 7.0, 4.4, () => window(S, 2.6, 0.7));
    return;
  }
  // left (shutter) wall
  onWall(S, "left", 6.0, 4.4, () => window(S, 2.6, 0.7));
  onWall(S, "left", 11.0, 4.4, () => window(S, 2.6, 0.7));
  onWall(S, "left", 3.2, 3.6, () => cableTray(S, 3.4));
  onWall(S, "left", 8.0, 3.0, () => airLine(S, 3.0));
  onWall(S, "left", 9.0, 2.2, () => trophyPanel(S, [0.62, 0.06, 0.05], 1.0, 0.6));
  onWall(S, "left", 11.2, 2.4, () => trophyPanel(S, [0.1, 0.35, 0.55], 0.8, 0.5));
  onWall(S, "left", 6.0, 3.0, () => speaker(S));
  onWall(S, "left", 4.0, 4.9, () => conduit(S, 3.6, 0.6));
  // right (bench) wall
  onWall(S, "right", 7.0, 4.4, () => window(S, 2.6, 0.7));
  onWall(S, "right", 11.5, 4.4, () => window(S, 2.6, 0.7));
  onWall(S, "right", -3.3, 3.6, () => cableTray(S, 4.2));
  onWall(S, "right", 3.2, 3.5, () => wallFan(S));
  onWall(S, "right", 6.3, 3.2, () => airLine(S, 3.0));
  onWall(S, "right", 9.6, 3.3, () => pennants(S, 7, 0.28));
  onWall(S, "right", 3.2, 4.9, () => conduit(S, 4.0, 0.6));
  onWall(S, "right", -6.1, 3.1, () => bulkhead(S));
  onWall(S, "right", -0.5, 3.1, () => bulkhead(S));
  // front wall
  onWall(S, "front", -3.0, 4.4, () => window(S, 2.4, 0.7));
  onWall(S, "front", 3.5, 4.4, () => window(S, 2.4, 0.7));
  onWall(S, "front", 3.5, 3.5, () => numberPlates(S, 4));
  void Z1;
}
