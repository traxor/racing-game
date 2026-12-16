// Weapon shapes shared by the menu garage and the race models: missiles, the rotary gun, spike strips, mines, the
// harpoon and chains, drawn into a GeoSet at its current transform (pure maths, no Babylon). `detail` replaces the old
// module globals: "far" has fewer segments and no small detail (phones, `low` preset, cars far away).
import type { GeoSet, RGB } from "../../core/geo/GeoSet";

export type Detail = "near" | "far";

const TAU = Math.PI * 2;
export const OLIVE: RGB = [0.22, 0.26, 0.15];
export const GREY: RGB = [0.5, 0.52, 0.55];
export const DARK: RGB = [0.1, 0.1, 0.12];
export const RED: RGB = [0.62, 0.05, 0.04];
export const ORANGE: RGB = [0.95, 0.36, 0.08];
export const YELLOW: RGB = [0.9, 0.68, 0.06];
export const BLUE: RGB = [0.1, 0.25, 0.55];

/** A missile along local +y from the tail (y = 0) to the nose: body, ogive nose, band, four fins and canards. */
export function rocket(
  S: GeoSet,
  len: number,
  r: number,
  body: RGB,
  nose: RGB,
  band: RGB,
  finSpan = 2.2,
  detail: Detail = "near",
): void {
  const LOW = detail === "far";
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
    LOW ? 8 : 20,
    { c: body },
  );
  const ogive: [number, number][] = [];
  const steps = LOW ? 3 : 6;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    ogive.push([r * Math.sqrt(Math.max(0, 1 - t * t * 0.96)), len - noseL + noseL * t]);
  }
  p.lathe(ogive, LOW ? 8 : 20, { c: nose });
  p.lathe(
    [
      [r * 1.004, len * 0.38],
      [r * 1.004, len * 0.43],
    ],
    LOW ? 8 : 20,
    { c: band },
  );
  S.mat("darkMetal").lathe(
    [
      [r * 0.4, -0.012, 1],
      [r * 0.6, -0.012],
      [r * 0.7, 0.03],
      [r * 0.5, 0.05],
    ],
    LOW ? 7 : 14,
    { c: [0.08, 0.08, 0.09] },
  );
  // fins and canards: trapezoid prisms standing out from the body
  for (let k = 0; k < (LOW ? 2 : 4); k++) {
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
    if (!LOW)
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
export function chainCoil(S: GeoSet, turns = 3, linksPerTurn = 13, detail: Detail = "near"): void {
  const LOW = detail === "far";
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
export function chainHang(S: GeoSet, n: number, detail: Detail = "near"): void {
  const LOW = detail === "far";
  if (LOW) n = Math.ceil(n / 3);
  for (let i = 0; i < n; i++) {
    S.push().translate(0, -i * 0.026, 0);
    if (i % 2 === 0) S.rotY(Math.PI / 2);
    S.scale(1, 1.55, 1);
    S.mat("steel").torus(0.013, 0.004, 8, 4, { c: [0.45, 0.46, 0.5] });
    S.pop();
  }
}
