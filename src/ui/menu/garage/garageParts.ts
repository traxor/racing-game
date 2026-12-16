// Reusable garage parts, each drawn at the local origin of the GeoSet's current transform: the weapons of the game
// (rockets, gatling, spike strips, mines, harpoon, chain), tyres and wheels, drums and cans, tool chests, racks.
import type { GeoSet, RGB, V3 } from "./garageGeo";
import { cellUv } from "./garageTextures";
import type { CellName } from "./garageTextures";

const TAU = Math.PI * 2;
let LOW = false;
/** Phones: fewer segments and no small detail (chains, nuts, tools). */
export function isPartsLow(): boolean {
  return LOW;
}
export function setPartsLow(low: boolean): void {
  LOW = low;
}
export const OLIVE: RGB = [0.22, 0.26, 0.15];
export const GREY: RGB = [0.5, 0.52, 0.55];
export const DARK: RGB = [0.1, 0.1, 0.12];
export const RED: RGB = [0.62, 0.05, 0.04];
export const ORANGE: RGB = [0.95, 0.36, 0.08];
export const YELLOW: RGB = [0.9, 0.68, 0.06];
export const BLUE: RGB = [0.1, 0.25, 0.55];

/** A missile along local +y from the tail (y = 0) to the nose: body, ogive nose, band, four fins and canards. */
export function rocket(S: GeoSet, len: number, r: number, body: RGB, nose: RGB, band: RGB, finSpan = 2.2): void {
  const p = S.mat("paint");
  const noseL = len * 0.2;
  p.lathe(
    [
      [0.0, 0, 1],
      [r * 0.82, 0, 0],
      [r * 0.9, len * 0.04],
      [r, len * 0.1],
      [r, len - noseL],
    ],
    LOW ? 10 : 20,
    { c: body },
  );
  const ogive: [number, number][] = [];
  for (let i = 0; i <= 6; i++) {
    const t = i / 6;
    ogive.push([r * Math.sqrt(Math.max(0, 1 - t * t * 0.96)), len - noseL + noseL * t]);
  }
  p.lathe(ogive, LOW ? 10 : 20, { c: nose });
  p.lathe(
    [
      [r * 1.004, len * 0.38],
      [r * 1.004, len * 0.43],
    ],
    20,
    { c: band },
  );
  S.mat("darkMetal").lathe(
    [
      [r * 0.4, -0.012, 1],
      [r * 0.6, -0.012],
      [r * 0.7, 0.03],
      [r * 0.5, 0.05],
    ],
    14,
    { c: [0.08, 0.08, 0.09] },
  );
  // fins and canards: trapezoid prisms standing out from the body
  for (let k = 0; k < 4; k++) {
    S.push().rotY((k / 4) * TAU + Math.PI / 4);
    S.mat("paint").prism(
      [
        [r * 0.95, len * 0.02],
        [r * finSpan, len * 0.02],
        [r * finSpan, len * 0.09],
        [r * 0.95, len * 0.2],
      ],
      0.012,
      { c: body },
    );
    S.at(0, len * 0.66, 0, 0, () => {
      S.mat("paint").prism(
        [
          [r * 0.95, 0],
          [r * 1.5, 0.012],
          [r * 1.5, len * 0.03],
          [r * 0.95, len * 0.05],
        ],
        0.008,
        { c: nose },
      );
    });
    S.pop();
  }
}

/** A Seeker or Skyhammer on its cradles, laid along x with its axis at height `y`. */
export function missileOnCradle(S: GeoSet, len: number, r: number, body: RGB, nose: RGB, band: RGB): void {
  S.push().translate(0, r + 0.02, 0);
  S.push()
    .translate(-len / 2, 0, 0)
    .rotZ(-Math.PI / 2);
  rocket(S, len, r, body, nose, band);
  S.pop();
  S.pop();
  for (const x of [-len * 0.28, len * 0.22]) {
    S.at(x, 0, 0, 0, () => {
      S.mat("darkMetal").box(0, 0.012, 0, 0.06, 0.024, 0.2, { c: [0.15, 0.16, 0.18], bevel: 0.004 });
      for (const sz of [-1, 1]) {
        S.push()
          .translate(0, r + 0.02, sz * r * 0.9)
          .rotX(sz * 0.0);
        S.mat("darkMetal").box(0, -r * 0.55, 0, 0.05, r * 1.0, 0.025, { c: [0.15, 0.16, 0.18], bevel: 0.004 });
        S.pop();
      }
      S.mat("rubber").box(0, r + 0.02 - r * 0.9, 0, 0.045, 0.012, r * 1.9);
    });
  }
}

/** The six-barrel rotary gun assembly lying along x: barrels, clamps, drive housing, feed belt. */
export function gatling(S: GeoSet): void {
  const steel = S.mat("steel");
  // hub and barrels
  steel.cyl([-0.55, 0, 0], [0.62, 0, 0], 0.045, 0.045, 14, true, { c: [0.35, 0.36, 0.4] });
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * TAU;
    const y = Math.cos(a) * 0.068;
    const z = Math.sin(a) * 0.068;
    steel.cyl([-0.2, y, z], [0.95, y, z], 0.021, 0.019, 10, true, { c: [0.22, 0.23, 0.26] });
    S.mat("darkMetal").cyl([0.95, y, z], [0.99, y, z], 0.023, 0.025, 10, true, { c: [0.06, 0.06, 0.07] });
  }
  for (const x of [0.1, 0.52, 0.9]) {
    S.mat("darkMetal").cyl([x, 0, 0], [x + 0.035, 0, 0], 0.1, 0.1, 18, true, { c: [0.2, 0.21, 0.24] });
  }
  // drive housing, motor, feed
  S.mat("paint").box(-0.45, 0, 0, 0.55, 0.26, 0.3, { c: [0.25, 0.27, 0.22], bevel: 0.03 });
  S.mat("paint").box(-0.78, 0, 0, 0.12, 0.22, 0.26, { c: [0.2, 0.21, 0.2], bevel: 0.025 });
  S.mat("darkMetal").cyl([-0.9, 0, 0], [-0.78, 0, 0], 0.09, 0.09, 16, true, { c: [0.12, 0.12, 0.14] });
  S.mat("paint").box(-0.35, 0.2, 0, 0.3, 0.06, 0.24, { c: [0.35, 0.3, 0.12], bevel: 0.015 });
  for (let i = 0; i < 9; i++) {
    S.at(-0.5 + i * 0.065, 0.28 + 0.02 * Math.sin(i * 0.7), 0.0, 0, () => {
      S.mat("steel").box(0, 0, 0, 0.04, 0.045, 0.06, { c: [0.7, 0.55, 0.28], bevel: 0.006 });
    });
  }
  S.mat("steel").cyl([-0.1, 0.12, -0.14], [-0.1, 0.12, 0.14], 0.012, 0.012, 8, true);
}

/** A spike strip: folded steel plate with a row of spikes. */
export function spikeStrip(S: GeoSet, len = 1.5): void {
  S.mat("darkMetal").box(0, 0.01, 0, len, 0.02, 0.2, { c: [0.14, 0.15, 0.17], bevel: 0.004 });
  const n = Math.round(len / 0.1);
  for (let i = 0; i < n; i++) {
    const x = -len / 2 + 0.05 + (i * (len - 0.1)) / (n - 1);
    for (const z of [-0.05, 0.05])
      S.mat("steel").cyl([x, 0.02, z], [x, 0.11, z], 0.013, 0.0015, 7, false, { c: [0.85, 0.86, 0.9] });
  }
  for (let k = 1; k < 4; k++) S.mat("paint").box(-len / 2 + (k * len) / 4, 0.021, 0, 0.012, 0.004, 0.2, { c: YELLOW });
  S.mat("steel").box(-len / 2, 0.012, 0, 0.02, 0.02, 0.21, { bevel: 0.004 });
}

/** A proximity mine: a disc with a raised dome, a ring and yellow stripes. */
export function mine(S: GeoSet): void {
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
    { c: [0.24, 0.27, 0.18] },
  );
  S.mat("paint").torus(0.17, 0.006, 28, 5, { c: YELLOW });
  S.mat("darkMetal").cyl([0, 0.1, 0], [0, 0.125, 0], 0.03, 0.025, 12, true, { c: [0.1, 0.1, 0.1] });
  S.mat("steel").cyl([0, 0.125, 0], [0, 0.135, 0], 0.012, 0.012, 8, true);
  for (let i = 0; i < 3; i++) {
    S.push().rotY((i / 3) * TAU);
    S.mat("steel").box(0.2, 0.045, 0, 0.04, 0.03, 0.05, { bevel: 0.005 });
    S.pop();
  }
}

/** A harpoon along local +x: shaft, barbed head, fletching, cable eye. */
export function harpoon(S: GeoSet, len = 1.9): void {
  S.mat("steel").cyl([0, 0, 0], [len, 0, 0], 0.016, 0.016, 10, true, { c: [0.45, 0.46, 0.5] });
  S.mat("steel").cyl([len, 0, 0], [len + 0.3, 0, 0], 0.038, 0.002, 12, true, { c: [0.85, 0.86, 0.9] });
  for (let k = 0; k < 4; k++) {
    S.push()
      .translate(len, 0, 0)
      .rotX((k / 4) * TAU);
    S.mat("steel").prism(
      [
        [0.0, 0.03],
        [-0.14, 0.11],
        [-0.12, 0.03],
      ],
      0.01,
      { c: [0.85, 0.86, 0.9] },
    );
    S.pop();
  }
  for (let k = 0; k < 3; k++) {
    S.push().rotX((k / 3) * TAU);
    S.mat("paint").prism(
      [
        [0.05, 0.012],
        [0.2, 0.09],
        [0.28, 0.09],
        [0.28, 0.012],
      ],
      0.008,
      { c: ORANGE },
    );
    S.pop();
  }
  S.mat("darkMetal").torus(0.02, 0.005, 12, 5, { c: [0.3, 0.3, 0.32] });
}

/** A coil of heavy chain on the floor: links alternate in orientation round a helix. */
export function chainCoil(S: GeoSet, turns = 3, linksPerTurn = 13): void {
  if (LOW) {
    S.mat("steel").torus(0.3, 0.03, 14, 5, { c: [0.5, 0.5, 0.54] });
    return;
  }
  const R = 0.3;
  const total = turns * linksPerTurn;
  for (let i = 0; i < total; i++) {
    const a = (i / linksPerTurn) * TAU;
    const y = 0.02 + (i / linksPerTurn) * 0.034;
    S.push()
      .translate(Math.cos(a) * R, y, Math.sin(a) * R)
      .rotY(-a);
    if (i % 2 === 0) S.rotX(Math.PI / 2);
    S.rotZ(Math.PI / 2);
    S.scale(1, 1, 1.5);
    S.mat("steel").torus(0.026, 0.0065, 10, 5, { c: [0.5, 0.5, 0.54] });
    S.pop();
  }
}

/** A chain hanging straight down from the origin: `n` links 3 cm long. */
export function chainHang(S: GeoSet, n: number): void {
  if (LOW) n = Math.ceil(n / 3);
  for (let i = 0; i < n; i++) {
    S.push().translate(0, -i * 0.026, 0);
    if (i % 2 === 0) S.rotY(Math.PI / 2);
    S.scale(1, 1.55, 1);
    S.mat("steel").torus(0.013, 0.004, 8, 4, { c: [0.45, 0.46, 0.5] });
    S.pop();
  }
}

/** A tyre with its axis along local y (the caller rotates it). Radius `ro`, width `w`, bore `ri`. */
export function tyre(S: GeoSet, ro = 0.33, w = 0.24, ri = 0.2): void {
  const hw = w / 2;
  S.mat("rubber").lathe(
    [
      [ri, hw * 0.9, 0],
      [ri, -hw * 0.9, 0],
      [ri + 0.03, -hw],
      [ro - 0.07, -hw * 1.04],
      [ro - 0.02, -hw * 0.82],
      [ro, -hw * 0.58],
      [ro - 0.007, -hw * 0.46],
      [ro, -hw * 0.34],
      [ro, -hw * 0.08],
      [ro - 0.007, 0],
      [ro, hw * 0.08],
      [ro, hw * 0.34],
      [ro - 0.007, hw * 0.46],
      [ro, hw * 0.58],
      [ro - 0.02, hw * 0.82],
      [ro - 0.07, hw * 1.04],
      [ri + 0.03, hw],
      [ri, hw * 0.9],
    ],
    LOW ? 14 : 32,
    { c: [0.07, 0.07, 0.08] },
  );
}

/** A race wheel (axis along local y): rim barrel, five spokes, hub, nuts, fitted tyre optional. */
export function wheel(S: GeoSet, withTyre: boolean, rimCol: RGB = [0.7, 0.72, 0.76]): void {
  const ri = 0.2;
  if (withTyre) tyre(S, 0.33, 0.24, ri);
  S.mat("steel").lathe(
    [
      [0.17, 0.115, 0],
      [0.205, 0.105, 0],
      [0.2, 0.0, 0],
      [0.205, -0.105, 0],
      [0.17, -0.115, 0],
    ],
    32,
    { c: rimCol },
  );
  S.mat("darkMetal").lathe(
    [
      [0.0, 0.03, 1],
      [0.06, 0.05, 0],
      [0.065, 0.075, 0],
      [0.0, 0.08, 0],
    ],
    16,
    { c: [0.2, 0.2, 0.22] },
  );
  for (let k = 0; k < 5; k++) {
    S.push().rotY((k / 5) * TAU);
    S.mat("steel").prism(
      [
        [0.05, 0.015],
        [0.19, 0.04],
        [0.19, -0.02],
        [0.05, -0.02],
      ],
      0.02,
      { c: rimCol },
    );
    S.pop();
    const a = (k / 5) * TAU + 0.31;
    S.mat("steel").cyl(
      [Math.cos(a) * 0.045, 0.07, Math.sin(a) * 0.045],
      [Math.cos(a) * 0.045, 0.085, Math.sin(a) * 0.045],
      0.01,
      0.01,
      6,
      true,
      { c: [0.9, 0.9, 0.92] },
    );
  }
}

/** A 205 l drum on the floor with rolled ribs, bungs and a label: `label` picks the sticker. */
export function drum(S: GeoSet, col: RGB, label: CellName | null): void {
  const r = 0.29;
  const h = 0.88;
  S.mat("paint").lathe(
    [
      [0, 0.0, 1],
      [r - 0.015, 0.0, 0],
      [r, 0.012],
      [r, 0.12],
      [r - 0.012, 0.135],
      [r, 0.15],
      [r, h * 0.45],
      [r - 0.012, h * 0.45 + 0.02],
      [r, h * 0.45 + 0.04],
      [r, h - 0.15],
      [r - 0.012, h - 0.135],
      [r, h - 0.12],
      [r, h - 0.012],
      [r - 0.015, h],
      [0, h],
    ],
    28,
    { c: col },
  );
  S.mat("steel").torus(r - 0.005, 0.01, 28, 5, { c: [0.6, 0.6, 0.62] });
  S.push().translate(0, h, 0);
  S.mat("steel").torus(r - 0.005, 0.01, 28, 5, { c: [0.6, 0.6, 0.62] });
  S.mat("darkMetal").cyl([0.14, 0, 0.08], [0.14, 0.018, 0.08], 0.032, 0.032, 10, true, { c: [0.05, 0.05, 0.06] });
  S.mat("steel").cyl([-0.1, 0, -0.12], [-0.1, 0.014, -0.12], 0.022, 0.022, 10, true, { c: [0.75, 0.75, 0.78] });
  S.pop();
  if (label) S.mat("decor").band(r + 0.002, h * 0.22, h * 0.22 + 0.32, -0.95, 0.95, 12, cellUv(label));
}

/** A jerry can: body, recessed handle, spout and cap. */
export function jerryCan(S: GeoSet, col: RGB): void {
  const p = S.mat("paint");
  p.box(0, 0.25, 0, 0.34, 0.5, 0.16, { c: col, bevel: 0.025 });
  p.box(0, 0.5, 0, 0.2, 0.04, 0.12, { c: col, bevel: 0.01 });
  p.box(0.07, 0.56, 0, 0.12, 0.1, 0.05, { c: col, bevel: 0.015 });
  S.mat("darkMetal").box(0.07, 0.585, 0, 0.1, 0.03, 0.04, { c: [0.05, 0.05, 0.05] });
  p.cyl([-0.1, 0.5, 0], [-0.12, 0.6, 0], 0.025, 0.02, 8, true, { c: col });
  S.mat("steel").cyl([-0.12, 0.6, 0], [-0.125, 0.625, 0], 0.03, 0.03, 8, true, { c: [0.15, 0.15, 0.15] });
  // pressed X ribs on the side
  for (const sz of [-1, 1]) {
    p.box(0, 0.25, sz * 0.082, 0.25, 0.012, 0.004, { c: [col[0] * 0.7, col[1] * 0.7, col[2] * 0.7] });
    p.box(0, 0.2, sz * 0.082, 0.012, 0.28, 0.004, { c: [col[0] * 0.7, col[1] * 0.7, col[2] * 0.7] });
  }
  S.mat("decor").face("+z", 0, 0.28, 0.083, 0.2, 0.2, cellUv("canLabel"));
  S.mat("decor").face("-z", 0, 0.28, -0.083, 0.2, 0.2, cellUv("canLabel"));
}

/** A fire extinguisher with a hose, gauge and a wall bracket (back at z = 0). */
export function extinguisher(S: GeoSet): void {
  S.at(0, 0, 0.1, 0, () => {
    S.mat("paint").lathe(
      [
        [0, 0.0, 1],
        [0.055, 0.0, 0],
        [0.075, 0.03],
        [0.078, 0.2],
        [0.078, 0.42],
        [0.06, 0.5],
        [0.03, 0.54],
        [0.0, 0.54],
      ],
      18,
      { c: [0.72, 0.05, 0.04] },
    );
    S.mat("steel").box(0, 0.58, 0, 0.12, 0.05, 0.05, { bevel: 0.01 });
    S.mat("steel").cyl([0, 0.54, 0], [0, 0.58, 0], 0.025, 0.02, 8, true);
    S.mat("paint").box(0.075, 0.6, 0, 0.14, 0.012, 0.03, { c: [0.1, 0.1, 0.1] });
    S.mat("rubber").tube(
      [
        [-0.03, 0.58, 0.03],
        [-0.1, 0.5, 0.07],
        [-0.09, 0.28, 0.09],
        [-0.06, 0.2, 0.08],
      ],
      0.012,
      6,
      true,
    );
    S.mat("steel").cyl([-0.06, 0.2, 0.08], [-0.05, 0.14, 0.085], 0.018, 0.012, 8, true);
    S.mat("decor").face("+z", 0, 0.32, 0.079, 0.1, 0.1, cellUv("fire"));
    S.mat("darkMetal").box(0, 0.3, -0.08, 0.16, 0.03, 0.04, { c: [0.1, 0.1, 0.1] });
    S.mat("darkMetal").box(0, 0.3, 0.0, 0.18, 0.03, 0.01, { c: [0.1, 0.1, 0.1] });
  });
}

/** A rolling tool chest, front toward +z: carcase, drawers with bar handles, castors, tool tray on top. */
export function toolChest(S: GeoSet, w: number, h: number, d: number, col: RGB, drawers: number): void {
  const casterH = 0.1;
  const p = S.mat("paint");
  p.box(0, casterH + (h - casterH) / 2, 0, w, h - casterH, d, { c: col, bevel: 0.012 });
  p.box(0, h + 0.01, 0, w + 0.02, 0.025, d + 0.02, { c: [col[0] * 0.55, col[1] * 0.55, col[2] * 0.55], bevel: 0.008 });
  const gap = 0.012;
  const innerH = h - casterH - 0.06;
  const dh = innerH / drawers;
  for (let i = 0; i < drawers; i++) {
    const y = casterH + 0.03 + dh * (i + 0.5);
    p.box(0, y, d / 2 + 0.004, w - 0.06, dh - gap, 0.014, {
      c: [col[0] * 1.08, col[1] * 1.08, col[2] * 1.08],
      bevel: 0.006,
    });
    S.mat("steel").cyl(
      [-w / 2 + 0.12, y + dh * 0.22, d / 2 + 0.03],
      [w / 2 - 0.12, y + dh * 0.22, d / 2 + 0.03],
      0.011,
      0.011,
      8,
      true,
    );
    for (const sx of [-1, 1])
      S.mat("steel").cyl(
        [sx * (w / 2 - 0.12), y + dh * 0.22, d / 2 + 0.012],
        [sx * (w / 2 - 0.12), y + dh * 0.22, d / 2 + 0.03],
        0.006,
        0.006,
        6,
        false,
      );
    S.mat("darkMetal").box(0, y - dh * 0.5 + gap * 0.5, d / 2 + 0.001, w - 0.04, gap, 0.01, { c: [0.03, 0.03, 0.04] });
  }
  // side handles, castors
  for (const sx of [-1, 1]) {
    S.mat("steel").cyl(
      [sx * (w / 2 + 0.03), h - 0.2, -d * 0.25],
      [sx * (w / 2 + 0.03), h - 0.2, d * 0.25],
      0.012,
      0.012,
      8,
      true,
    );
    S.mat("steel").cyl(
      [sx * (w / 2 + 0.01), h - 0.2, -d * 0.25],
      [sx * (w / 2 + 0.03), h - 0.2, -d * 0.25],
      0.007,
      0.007,
      6,
      false,
    );
    S.mat("steel").cyl(
      [sx * (w / 2 + 0.01), h - 0.2, d * 0.25],
      [sx * (w / 2 + 0.03), h - 0.2, d * 0.25],
      0.007,
      0.007,
      6,
      false,
    );
    for (const sz of [-1, 1]) {
      S.at(sx * (w / 2 - 0.08), 0, sz * (d / 2 - 0.08), 0, () => {
        S.mat("darkMetal").box(0, casterH - 0.015, 0, 0.07, 0.03, 0.07, { c: [0.12, 0.12, 0.14] });
        S.mat("rubber").cyl([-0.02, 0.045, 0], [0.02, 0.045, 0], 0.045, 0.045, 12, true);
      });
    }
  }
  // tool tray on top: a low case with a few tools
  S.mat("plastic").box(0, h + 0.05, 0, w * 0.5, 0.05, d * 0.6, { c: [0.1, 0.1, 0.12], bevel: 0.006 });
  S.mat("steel").box(-w * 0.1, h + 0.08, 0, 0.22, 0.015, 0.03, { bevel: 0.004 });
  S.mat("plastic").box(w * 0.12, h + 0.085, 0.02, 0.1, 0.04, 0.05, { c: ORANGE, bevel: 0.006 });
}

/** One steel rack: uprights, orange beams, decks. `levels` are beam heights; front toward +z, back at z = 0. */
export function rack(S: GeoSet, w: number, h: number, d: number, levels: readonly number[]): void {
  const post: RGB = [0.14, 0.17, 0.24];
  const beam: RGB = [0.95, 0.4, 0.08];
  for (const sx of [-1, 1])
    for (const z of [0.04, d - 0.04]) {
      S.mat("paint").box(sx * (w / 2 - 0.03), h / 2, z, 0.06, h, 0.06, { c: post, bevel: 0.006 });
      S.mat("darkMetal").box(sx * (w / 2 - 0.03), 0.01, z, 0.12, 0.02, 0.12, { c: [0.2, 0.2, 0.22] });
    }
  for (const y of levels) {
    for (const z of [0.06, d - 0.06]) S.mat("paint").box(0, y, z, w - 0.1, 0.1, 0.04, { c: beam, bevel: 0.006 });
    S.mat("wood").box(0, y + 0.058, d / 2, w - 0.1, 0.016, d - 0.1, { uvTile: 0.6 });
  }
  // diagonal bracing at the back
  S.mat("darkMetal").cyl(
    [-w / 2 + 0.05, 0.1, 0.02],
    [w / 2 - 0.05, levels[levels.length - 1]!, 0.02],
    0.008,
    0.008,
    5,
    false,
    { c: [0.2, 0.2, 0.22] },
  );
}

/** A rolled steel wire basket / parts bin (open box) with a few contents. */
export function partsBin(S: GeoSet, w: number, h: number, d: number, col: RGB, fill: RGB): void {
  const t = 0.008;
  const p = S.mat("plastic");
  p.box(0, t / 2, 0, w, t, d, { c: col });
  p.box(0, h / 2, d / 2 - t / 2, w, h, t, { c: col });
  p.box(0, h / 2, -d / 2 + t / 2, w, h * 0.7, t, { c: col });
  p.box(-w / 2 + t / 2, h / 2, 0, t, h, d, { c: col });
  p.box(w / 2 - t / 2, h / 2, 0, t, h, d, { c: col });
  S.mat("steel").box(0, h * 0.75, d / 2 + 0.001, w * 0.4, 0.02, 0.003, { c: [0.9, 0.9, 0.9] });
  for (let i = 0; i < 9; i++) {
    const x = -w * 0.36 + (i % 3) * w * 0.3;
    const z = -d * 0.28 + Math.floor(i / 3) * d * 0.3;
    S.mat("steel").cyl([x, 0.01, z], [x, 0.01 + h * 0.3, z], 0.012, 0.012, 6, true, { c: fill });
  }
}

/** A hand tool laid out for the pegboard, along local +y with its centre at the origin, facing +z. */
export function handTool(S: GeoSet, kind: string, len: number): void {
  if (LOW) return;
  const L = len / 100;
  const t = 0.012; // depth
  const steel = S.mat("steel");
  switch (kind) {
    case "spanner": {
      steel.box(0, 0, 0, 0.022, L, t, { c: [0.7, 0.72, 0.76], bevel: 0.003 });
      for (const sy of [-1, 1]) {
        S.push().translate(0, sy * L * 0.5, 0);
        steel.cyl([0, 0, -t / 2], [0, 0, t / 2], 0.027, 0.027, 14, true, { c: [0.7, 0.72, 0.76] });
        S.mat("darkMetal").box(0, sy * 0.022, 0, 0.026, 0.026, t + 0.002, { c: [0.1, 0.1, 0.12] });
        S.pop();
      }
      break;
    }
    case "hammer":
    case "mallet": {
      S.mat("wood").box(0, 0, 0, 0.026, L, 0.026, { bevel: 0.006, uvTile: 0.5 });
      const head = kind === "hammer" ? steel : S.mat("rubber");
      head.box(0, L / 2 - 0.03, 0, 0.1, kind === "hammer" ? 0.05 : 0.09, 0.04, {
        c: kind === "hammer" ? [0.55, 0.57, 0.6] : [0.1, 0.1, 0.1],
        bevel: 0.006,
      });
      break;
    }
    case "screwdriver": {
      steel.cyl([0, -L * 0.1, 0], [0, L / 2, 0], 0.0045, 0.0035, 6, true, { c: [0.6, 0.62, 0.66] });
      S.mat("plastic").cyl([0, -L / 2, 0], [0, -L * 0.1, 0], 0.0145, 0.016, 8, true, { c: ORANGE });
      break;
    }
    case "ratchet": {
      steel.box(0, 0, 0, 0.02, L, t, { c: [0.7, 0.72, 0.76], bevel: 0.004 });
      steel.cyl([0, L / 2, -t / 2], [0, L / 2, t / 2], 0.027, 0.027, 14, true, { c: [0.7, 0.72, 0.76] });
      S.mat("rubber").box(0, -L * 0.15, 0, 0.026, L * 0.55, t + 0.004, { bevel: 0.005 });
      break;
    }
    case "pliers": {
      for (const sx of [-1, 1]) {
        S.push()
          .translate(sx * 0.012, 0, 0)
          .rotZ(sx * 0.05);
        steel.box(0, L * 0.18, 0, 0.012, L * 0.5, t, { c: [0.6, 0.62, 0.66], bevel: 0.003 });
        S.mat("plastic").box(0, -L * 0.25, 0, 0.022, L * 0.45, t + 0.002, { c: RED, bevel: 0.005 });
        S.pop();
      }
      steel.cyl([0, L * 0.02, -t], [0, L * 0.02, t], 0.007, 0.007, 8, true);
      break;
    }
    case "saw": {
      S.push().rotZ(Math.PI / 2);
      steel.box(0, 0, 0, 0.1, L, 0.003, { c: [0.7, 0.72, 0.76] });
      S.mat("plastic").box(0, -L / 2 - 0.05, 0, 0.1, 0.14, 0.03, { c: ORANGE, bevel: 0.01 });
      S.pop();
      break;
    }
    default: {
      S.mat("plastic").cyl([0, 0, -0.02], [0, 0, 0.02], L / 2, L / 2, 14, true, { c: YELLOW });
      S.mat("plastic").cyl([0, 0, -0.021], [0, 0, 0.021], L / 4, L / 4, 10, true, { c: [0.1, 0.1, 0.1] });
    }
  }
}

/** A small V8 on an engine stand: block, heads, intake, headers, pulleys, stand with castors; length ~0.95 m along x. */
export function engineOnStand(S: GeoSet): void {
  const y0 = 0.58;
  const alu: RGB = [0.55, 0.57, 0.6];
  S.mat("steel").box(0, y0 + 0.16, 0, 0.62, 0.3, 0.36, { c: [0.3, 0.31, 0.34], bevel: 0.02 });
  for (const sz of [-1, 1]) {
    S.push()
      .translate(0, y0 + 0.4, sz * 0.14)
      .rotX(sz * 0.4);
    S.mat("steel").box(0, 0, 0, 0.58, 0.14, 0.16, { c: alu, bevel: 0.015 });
    for (let i = 0; i < 4; i++)
      S.mat("darkMetal").box(-0.22 + i * 0.147, 0.085, 0, 0.14, 0.03, 0.17, { c: [0.7, 0.05, 0.04], bevel: 0.008 });
    S.pop();
  }
  S.mat("steel").box(0, y0 + 0.5, 0, 0.5, 0.08, 0.26, { c: [0.45, 0.46, 0.5], bevel: 0.02 });
  S.mat("steel").cyl([-0.18, y0 + 0.54, 0], [-0.18, y0 + 0.66, 0], 0.05, 0.05, 12, true, { c: [0.3, 0.3, 0.33] });
  for (const sz of [-1, 1]) {
    const pts: V3[] = [
      [-0.25, y0 + 0.36, sz * 0.26],
      [-0.12, y0 + 0.24, sz * 0.36],
      [0.12, y0 + 0.2, sz * 0.38],
      [0.3, y0 + 0.14, sz * 0.36],
    ];
    S.mat("darkMetal").tube(pts, 0.03, 8, true, { c: [0.5, 0.28, 0.14] });
  }
  S.mat("steel").cyl([0.31, y0 + 0.16, 0], [0.4, y0 + 0.16, 0], 0.1, 0.1, 18, true, { c: [0.15, 0.15, 0.17] });
  S.mat("steel").cyl([0.4, y0 + 0.16, 0], [0.44, y0 + 0.16, 0], 0.07, 0.07, 14, true, { c: [0.6, 0.62, 0.66] });
  S.mat("rubber").cyl([-0.31, y0 + 0.16, 0], [-0.4, y0 + 0.16, 0], 0.11, 0.11, 18, true);
  // stand: base frame, upright, bell-housing plate
  const f = S.mat("paint");
  f.box(0, 0.09, 0, 0.18, 0.04, 0.7, { c: [0.1, 0.1, 0.12], bevel: 0.006 });
  f.box(-0.3, 0.09, 0, 0.04, 0.04, 0.6, { c: [0.1, 0.1, 0.12], bevel: 0.006 });
  f.box(0.3, 0.09, 0, 0.04, 0.04, 0.6, { c: [0.1, 0.1, 0.12], bevel: 0.006 });
  for (const sx of [-1, 1]) f.box(sx * 0.3, 0.3, 0, 0.04, 0.45, 0.04, { c: [0.1, 0.1, 0.12], bevel: 0.006 });
  f.box(0, y0 + 0.13, 0.19, 0.8, 0.04, 0.04, { c: [0.1, 0.1, 0.12], bevel: 0.006 });
  f.box(0, y0 + 0.13, -0.19, 0.8, 0.04, 0.04, { c: [0.1, 0.1, 0.12], bevel: 0.006 });
  for (const sx of [-1, 1])
    for (const sz of [-1, 1]) {
      S.mat("rubber").cyl([sx * 0.3 - 0.015, 0.05, sz * 0.3], [sx * 0.3 + 0.015, 0.05, sz * 0.3], 0.05, 0.05, 10, true);
      S.mat("darkMetal").box(sx * 0.3, 0.1, sz * 0.3, 0.05, 0.03, 0.05, { c: [0.12, 0.12, 0.14] });
    }
  S.mat("plastic").box(0.15, y0 + 0.22, 0.2, 0.1, 0.05, 0.002, { c: YELLOW });
}

/** Trolley jack: low red body, long handle, lifting arm, castors; long axis along x. */
export function trolleyJack(S: GeoSet): void {
  const p = S.mat("paint");
  p.box(0, 0.1, 0, 0.7, 0.1, 0.2, { c: [0.72, 0.05, 0.04], bevel: 0.015 });
  p.box(-0.2, 0.2, 0, 0.2, 0.1, 0.16, { c: [0.72, 0.05, 0.04], bevel: 0.015 });
  p.box(0.25, 0.14, 0, 0.18, 0.06, 0.12, { c: [0.7, 0.05, 0.04], bevel: 0.01 });
  S.mat("steel").cyl([0.33, 0.17, 0], [0.33, 0.2, 0], 0.05, 0.05, 12, true);
  S.mat("steel").cyl([0.33, 0.2, 0], [0.33, 0.215, 0], 0.035, 0.035, 12, true, { c: [0.1, 0.1, 0.1] });
  S.mat("steel").tube(
    [
      [-0.28, 0.16, 0],
      [-0.7, 0.55, 0],
      [-0.95, 0.72, 0],
    ],
    0.014,
    8,
    true,
  );
  S.mat("rubber").cyl([-0.95, 0.72, -0.07], [-0.95, 0.72, 0.07], 0.018, 0.018, 8, true);
  for (const sx of [-0.3, 0.3])
    for (const sz of [-1, 1]) {
      S.mat("rubber").cyl([sx, 0.045, sz * 0.12], [sx, 0.045, sz * 0.15], 0.045, 0.045, 12, true);
    }
}

/** An axle stand: tripod base, column, saddle. */
export function axleStand(S: GeoSet, h: number): void {
  for (let k = 0; k < 3; k++) {
    const a = (k / 3) * TAU;
    S.mat("paint").cyl([0, 0.05, 0], [Math.cos(a) * 0.2, 0.012, Math.sin(a) * 0.2], 0.014, 0.014, 6, true, {
      c: [0.9, 0.35, 0.06],
    });
  }
  S.mat("paint").cyl([0, 0.05, 0], [0, h, 0], 0.03, 0.03, 8, true, { c: [0.9, 0.35, 0.06] });
  S.mat("steel").cyl([0, h * 0.5, 0], [0, h * 0.5 + 0.02, 0], 0.036, 0.036, 8, true);
  S.mat("paint").box(0, h + 0.015, 0, 0.1, 0.03, 0.06, { c: [0.9, 0.35, 0.06], bevel: 0.006 });
}

/** A wall-mounted hose reel: drum, hose wound round it, bracket. */
export function hoseReel(S: GeoSet): void {
  S.mat("darkMetal").box(0, 0, 0.025, 0.5, 0.5, 0.05, { c: [0.15, 0.16, 0.18], bevel: 0.01 });
  S.push()
    .translate(0, 0, 0.1)
    .rotX(Math.PI / 2);
  S.mat("paint").cyl([0, -0.07, 0], [0, 0.07, 0], 0.2, 0.2, 24, true, { c: [0.9, 0.7, 0.08] });
  S.mat("paint").cyl([0, -0.09, 0], [0, -0.07, 0], 0.22, 0.22, 24, true, { c: [0.15, 0.15, 0.17] });
  S.mat("paint").cyl([0, 0.07, 0], [0, 0.09, 0], 0.22, 0.22, 24, true, { c: [0.15, 0.15, 0.17] });
  for (let i = 0; i < 4; i++) S.mat("rubber").torus(0.2 + 0.0, 0.012, 24, 6, { c: [0.1, 0.1, 0.11] });
  S.pop();
  S.mat("rubber").tube(
    [
      [0.18, -0.05, 0.18],
      [0.3, -0.3, 0.2],
      [0.34, -0.6, 0.2],
      [0.2, -0.85, 0.16],
    ],
    0.016,
    7,
    true,
  );
  S.mat("steel").cyl([0, 0, 0.1], [0, 0, 0.17], 0.025, 0.025, 8, true);
}

/** Air compressor: horizontal tank on a frame, motor, gauge, wheels; long axis along x. */
export function compressor(S: GeoSet): void {
  S.push()
    .translate(0, 0.42, 0)
    .rotZ(Math.PI / 2);
  S.mat("paint").lathe(
    [
      [0, -0.5, 1],
      [0.14, -0.5],
      [0.22, -0.42],
      [0.23, -0.3],
      [0.23, 0.3],
      [0.22, 0.42],
      [0.14, 0.5],
      [0, 0.5],
    ],
    24,
    { c: [0.08, 0.28, 0.5] },
  );
  S.pop();
  S.mat("darkMetal").box(0, 0.12, 0, 0.9, 0.04, 0.42, { c: [0.12, 0.12, 0.14], bevel: 0.008 });
  for (const sx of [-0.35, 0.35])
    S.mat("darkMetal").box(sx, 0.2, 0, 0.04, 0.16, 0.36, { c: [0.12, 0.12, 0.14], bevel: 0.006 });
  S.mat("paint").box(0.1, 0.75, 0, 0.45, 0.16, 0.3, { c: [0.7, 0.07, 0.05], bevel: 0.02 });
  S.mat("steel").cyl([0.1, 0.83, -0.08], [0.1, 0.9, -0.08], 0.07, 0.07, 14, true, { c: [0.35, 0.36, 0.4] });
  S.mat("steel").cyl([0.1, 0.83, 0.08], [0.1, 0.88, 0.08], 0.055, 0.055, 14, true, { c: [0.35, 0.36, 0.4] });
  S.mat("steel").cyl([-0.28, 0.58, 0.2], [-0.28, 0.6, 0.2], 0.04, 0.04, 14, true, { c: [0.95, 0.95, 0.9] });
  S.mat("steel").tube(
    [
      [-0.3, 0.62, 0.0],
      [-0.3, 0.7, 0.0],
      [-0.1, 0.74, 0.0],
    ],
    0.01,
    6,
    true,
  );
  S.mat("steel").cyl([0.42, 0.38, 0.0], [0.5, 0.38, 0.0], 0.02, 0.02, 8, true);
  for (const sz of [-1, 1]) {
    S.mat("rubber").cyl([-0.38, 0.1, sz * 0.24], [-0.38, 0.1, sz * 0.28], 0.1, 0.1, 14, true);
    S.mat("steel").cyl([-0.38, 0.1, sz * 0.285], [-0.38, 0.1, sz * 0.29], 0.04, 0.04, 10, true);
  }
}
