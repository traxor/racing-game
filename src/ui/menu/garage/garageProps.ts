// The things in the room: the weapons bay on the back wall, the shutter wall, the workbench wall, floor clutter,
// signs and the ceiling hoist. Everything is geometry merged by material (core/geo/GeoSet); the camera's box stays free.
import { GeoSet } from "../../../core/geo/GeoSet";
import type { RGB, V3 } from "../../../core/geo/GeoSet";
import { PEGBOARD, PEG_TOOLS, ROOM } from "./garageLayout";
import { cellUv } from "./garageTextures";
import type { CellName } from "./garageTextures";
import {
  OLIVE,
  ORANGE,
  RED,
  YELLOW,
  axleStand,
  chainCoil,
  chainHang,
  compressor,
  drum,
  engineOnStand,
  extinguisher,
  gatling,
  handTool,
  harpoon,
  hoseReel,
  jerryCan,
  mine,
  missileOnCradle,
  partsBin,
  rack,
  spikeStrip,
  toolChest,
  trolleyJack,
  isPartsLow,
  setPartsLow,
  tyre,
  wheel,
} from "./garageParts";

const { x0: X0, x1: X1, z0: Z0, z1: Z1, h: H } = ROOM;
const TAU = Math.PI * 2;

export interface PropsResult {
  /** The ceiling fan's blades (built round its own origin). */
  fan: GeoSet;
  fanAt: V3;
}

type Wall = "back" | "left" | "right" | "front";

/** Local frame on a wall: x runs to the right as the camera sees it (Babylon is left-handed, so that is the mirror of
 *  the right-handed guess), z points out of the wall, origin on its surface. Mirrored here so textures read correctly. */
function onWall(S: GeoSet, wall: Wall, along: number, y: number, f: () => void): void {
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

/** A flat picture from the decor atlas with a thin dark frame, on the local wall plane. */
function picture(S: GeoSet, x: number, y: number, w: number, h: number, cell: CellName, tilt = 0): void {
  S.push().translate(x, y, 0).rotZ(tilt);
  S.mat("darkMetal").box(0, 0, 0.012, w + 0.04, h + 0.04, 0.024, { c: [0.1, 0.1, 0.12], bevel: 0.004 });
  S.mat("decor").face("+z", 0, 0, 0.0245, w, h, cellUv(cell));
  S.pop();
}

const PENS: readonly RGB[] = [
  [0.9, 0.2, 0.1],
  [0.1, 0.4, 0.8],
  [0.1, 0.1, 0.1],
];
const BIN_COLORS: readonly RGB[] = [
  [0.8, 0.5, 0.1],
  [0.1, 0.3, 0.6],
  [0.7, 0.1, 0.08],
  [0.15, 0.15, 0.17],
];
const LEVELS = [0.3, 1.1, 1.9] as const;
const DECK = 0.066;

// ---------------------------------------------------------------- weapons bay (back wall)

function rackSeekers(S: GeoSet): void {
  for (const [i, z] of [0.2, 0.5].entries()) {
    S.at(0, LEVELS[2] + DECK, z, 0, () => {
      missileOnCradle(S, 1.7, 0.085, OLIVE, [0.7, 0.7, 0.66], i ? YELLOW : ORANGE);
    });
  }
  // darts: three small rockets in a bundle
  for (const [k, z] of [0.18, 0.34, 0.5].entries()) {
    S.at(-0.1, LEVELS[1] + DECK, z, 0, () => {
      missileOnCradle(S, 1.1, 0.05, k === 1 ? [0.5, 0.12, 0.08] : OLIVE, [0.6, 0.6, 0.58], YELLOW);
    });
  }
  for (const x of [-0.6, 0.0, 0.6]) {
    S.at(x, LEVELS[0] + DECK, 0.35, 0, () => ammoCrate(S, 0.5, 0.28, 0.4, x < 0 ? OLIVE : [0.35, 0.3, 0.2]));
  }
}

function ammoCrate(S: GeoSet, w: number, h: number, d: number, col: RGB): void {
  S.mat("paint").box(0, h / 2, 0, w, h, d, { c: col, bevel: 0.012 });
  S.mat("steel").box(0, h + 0.01, 0, w * 0.9, 0.02, d * 0.12, { bevel: 0.004 });
  S.mat("steel").box(0, h * 0.7, d / 2 + 0.006, w * 0.14, h * 0.1, 0.014);
  S.mat("decor").face("+z", -w * 0.15, h * 0.5, d / 2 + 0.002, w * 0.4, h * 0.45, cellUv("crate"));
}

function rackHeavy(S: GeoSet): void {
  // Skyhammer on top: a big missile with a wide dark band
  S.at(0, LEVELS[2] + DECK, 0.34, 0, () => missileOnCradle(S, 1.95, 0.125, [0.58, 0.6, 0.62], [0.12, 0.12, 0.14], RED));
  // hornet pods: a block of launch tubes
  S.at(-0.2, LEVELS[1] + DECK, 0.35, 0, () => {
    S.mat("paint").box(0, 0.19, 0, 0.9, 0.38, 0.46, { c: [0.2, 0.22, 0.16], bevel: 0.02 });
    for (let i = 0; i < 3; i++)
      for (let j = 0; j < 2; j++) {
        const x = -0.3 + i * 0.3;
        const y = 0.1 + j * 0.18;
        S.mat("darkMetal").cyl([x, y, 0.23], [x, y, 0.245], 0.065, 0.065, 12, true, { c: [0.03, 0.03, 0.04] });
        S.mat("steel").torus(0.068, 0.006, 14, 5, { c: [0.6, 0.6, 0.62] });
      }
    S.at(0.65, 0.0, 0.0, 0, () => ammoCrate(S, 0.4, 0.3, 0.4, [0.35, 0.3, 0.2]));
  });
  // mines stacked on the bottom shelf
  for (const [i, x] of [-0.5, 0.0, 0.5].entries()) {
    for (let j = 0; j < 3 - (i % 2); j++) {
      S.at(x, LEVELS[0] + DECK + j * 0.11, 0.35, i * 0.8, () => mine(S));
    }
  }
}

function rackGear(S: GeoSet): void {
  S.at(0, LEVELS[2] + DECK + 0.12, 0.35, 0, () => gatling(S));
  S.at(0, LEVELS[2] + DECK + 0.07, 0.35, 0, () => {
    S.mat("darkMetal").box(-0.4, -0.02, 0, 0.1, 0.05, 0.36, { c: [0.15, 0.16, 0.18] });
    S.mat("darkMetal").box(0.5, -0.02, 0, 0.1, 0.05, 0.3, { c: [0.15, 0.16, 0.18] });
  });
  // spike strips stacked in the middle, one hanging half off
  for (let i = 0; i < 4; i++) S.at(0, LEVELS[1] + DECK + i * 0.125, 0.3 + (i % 2) * 0.02, 0, () => spikeStrip(S, 1.6));
  S.at(0.2, LEVELS[1] + DECK + 0.5, 0.3, 0.05, () => spikeStrip(S, 1.6));
  // a harpoon and a coil below
  S.at(-0.2, LEVELS[0] + DECK + 0.05, 0.5, 0.08, () => harpoon(S, 1.7));
  S.at(-0.2, LEVELS[0] + DECK + 0.05, 0.25, -0.05, () => harpoon(S, 1.7));
  S.at(0.65, LEVELS[0] + DECK, 0.35, 0, () => chainCoil(S, 3, 13));
}

function rackMisc(S: GeoSet): void {
  // smoke canisters in a row, a stack of flare tubes and a boxed barrier part
  for (let i = 0; i < 8; i++) {
    const x = -0.82 + i * 0.235;
    S.mat("paint").cyl([x, LEVELS[2] + DECK, 0.3], [x, LEVELS[2] + DECK + 0.45, 0.3], 0.07, 0.07, 12, true, {
      c: i % 2 ? [0.55, 0.57, 0.6] : [0.7, 0.7, 0.72],
    });
    S.mat("paint").cyl([x, LEVELS[2] + DECK + 0.45, 0.3], [x, LEVELS[2] + DECK + 0.5, 0.3], 0.05, 0.05, 12, true, {
      c: ORANGE,
    });
  }
  for (const z of [0.2, 0.4, 0.6]) {
    S.at(0, LEVELS[1] + DECK, z, 0, () => missileOnCradle(S, 1.5, 0.045, [0.5, 0.52, 0.55], ORANGE, YELLOW));
  }
  S.mat("paint").box(-0.5, LEVELS[0] + DECK + 0.2, 0.35, 0.8, 0.4, 0.5, { c: [0.25, 0.27, 0.3], bevel: 0.015 });
  S.mat("paint").box(-0.5, LEVELS[0] + DECK + 0.42, 0.35, 0.82, 0.03, 0.52, { c: [0.9, 0.7, 0.08] });
  S.mat("decor").face("+z", -0.5, LEVELS[0] + DECK + 0.22, 0.601, 0.5, 0.2, cellUv("hazardLabel"));
  S.at(0.4, LEVELS[0] + DECK, 0.35, 0, () => {
    for (let i = 0; i < 3; i++)
      S.at(i * 0.0, i * 0.2, 0, 0, () => {
        S.mat("paint").box(0, 0.09, 0, 0.7, 0.18, 0.4, { c: [0.7, 0.4, 0.1], bevel: 0.015 });
        S.mat("paint").box(0, 0.07, 0.201, 0.5, 0.03, 0.003, { c: [0.1, 0.1, 0.1] });
      });
  });
}

const CLUTTER_COLS: readonly RGB[] = [
  [0.8, 0.5, 0.1],
  [0.1, 0.3, 0.6],
  [0.7, 0.1, 0.08],
  [0.15, 0.17, 0.2],
  [0.75, 0.7, 0.1],
];

/** Small bins, cans and a coiled hose along the front edge of each shelf: varied by rack and level so nothing repeats. */
function shelfClutter(S: GeoSet, seed: number): void {
  if (isPartsLow()) return;
  for (let lv = 0; lv < LEVELS.length; lv++) {
    const y = LEVELS[lv]! + DECK;
    for (let i = 0; i < 6; i++) {
      const k = (seed * 7 + lv * 3 + i) % 5;
      const x = -0.95 + i * 0.36 + ((seed + lv) % 3) * 0.04;
      if (k === 0) S.at(x, y, 0.68, 0.1 * i, () => jerryCan(S, CLUTTER_COLS[(i + lv) % 5]!));
      else if (k === 1)
        S.at(x, y, 0.66, 0, () => partsBin(S, 0.22, 0.09, 0.14, CLUTTER_COLS[(i + seed) % 5]!, [0.7, 0.7, 0.72]));
      else if (k === 2)
        S.at(x, y + 0.022, 0.66, 0, () => S.mat("rubber").torus(0.1, 0.022, 14, 6, { c: [0.1, 0.1, 0.11] }));
      else if (k === 3) S.at(x, y, 0.66, i, () => ammoCrate(S, 0.26, 0.15, 0.2, CLUTTER_COLS[(lv + i) % 5]!));
      else
        S.mat("paint").cyl([x, y, 0.66], [x, y + 0.2, 0.66], 0.045, 0.045, 10, true, {
          c: CLUTTER_COLS[(seed + i) % 5]!,
        });
    }
  }
}

function weaponsBay(S: GeoSet): void {
  const racks: [number, (S: GeoSet) => void][] = [
    [-6.4, rackSeekers],
    [-3.0, rackHeavy],
    [3.0, rackGear],
    [6.4, rackMisc],
  ];
  for (const [ri, [x, f]] of racks.entries()) {
    onWall(S, "back", x, 0, () => {
      S.at(0, 0, 0.02, 0, () => {
        rack(S, 2.2, 2.4, 0.78, LEVELS);
        S.at(0, 0, 0, 0, () => {
          f(S);
          shelfClutter(S, ri);
        });
      });
    });
  }
  // a dim shelf tag on each rack
  for (const x of [-6.4, -3.0, 3.0, 6.4]) {
    onWall(S, "back", x, 0, () => {
      S.mat("decor").face("+z", -0.8, 1.02, 0.82, 0.3, 0.11, cellUv("shelfTag"));
      S.mat("decor").face("+z", -0.8, 0.22, 0.82, 0.3, 0.11, cellUv("shelfTag"));
    });
  }
  // centre: the wall around the neon sign
  onWall(S, "back", 0, 0, () => {
    // neon backplate and its frame
    S.mat("darkMetal").box(0, 3.65, 0.03, 4.0, 1.34, 0.06, { c: [0.06, 0.06, 0.08], bevel: 0.01 });
    S.mat("neon").face("+z", 0, 3.65, 0.065, 3.88, 1.21, [0, 0, 1, 1]);
    for (const sx of [-1, 1])
      for (const sy of [-1, 1])
        S.mat("steel").cyl(
          [sx * 1.85, 3.65 + sy * 0.55, 0.06],
          [sx * 1.85, 3.65 + sy * 0.55, 0.085],
          0.02,
          0.02,
          8,
          true,
        );
    for (const sx of [-0.9, 0.9]) S.mat("steel").cyl([sx, 4.32, 0.03], [sx, 5.4, 0.03], 0.008, 0.008, 5, false);
    // standoffs on the corners and the power cables running up to a box
    for (const sx of [-1.7, 0, 1.7])
      for (const sy of [-0.5, 0.5])
        S.mat("steel").cyl([sx, 3.65 + sy, 0.0], [sx, 3.65 + sy, 0.09], 0.014, 0.014, 6, true);
    S.mat("paint").box(1.2, 4.55, 0.06, 0.22, 0.16, 0.1, { c: [0.45, 0.47, 0.5], bevel: 0.01 });
    S.mat("rubber").tube(
      [
        [1.2, 4.55, 0.11],
        [1.05, 4.42, 0.1],
        [0.6, 4.4, 0.08],
        [0.2, 4.44, 0.06],
        [0.0, 4.3, 0.04],
      ],
      0.008,
      5,
      false,
      { c: [0.06, 0.06, 0.07] },
    );
    // lap-time whiteboard and a blueprint either side, below the sign
    picture(S, -1.25, 1.8, 1.28, 0.8, "whiteboard");
    picture(S, 0.75, 1.9, 0.6, 0.84, "blueprint");
    picture(S, 1.5, 1.9, 0.6, 0.84, "exploded", 0.02);
    picture(S, -0.1, 2.5, 0.6, 0.84, "poster", -0.015);
    S.mat("steel").box(-1.25, 1.33, 0.05, 1.32, 0.03, 0.06, { bevel: 0.006 });
    for (let i = 0; i < 3; i++) S.mat("plastic").box(-1.7 + i * 0.07, 1.37, 0.06, 0.012, 0.012, 0.09, { c: PENS[i]! });
  });
  // the floor in front of the middle: a pallet of mines, a missile trolley, spare chain
  onWall(S, "back", 0, 0, () => {
    pallet(S, -1.1, 0.6, 0.9, 0.6);
    for (let i = 0; i < 4; i++) {
      S.at(-1.3 + (i % 2) * 0.45, 0.15 + Math.floor(i / 2) * 0.11, 0.6 + (i % 2) * 0.1, i * 1.1, () => mine(S));
    }
    S.at(0.9, 0, 0.75, 0.0, () => chainCoil(S, 3, 12));
    // missile trolley
    S.at(0.0, 0, 0.9, 0.0, () => {
      S.mat("darkMetal").box(0, 0.35, 0, 2.0, 0.05, 0.42, { c: [0.12, 0.12, 0.14], bevel: 0.006 });
      for (const sx of [-0.8, 0.8]) {
        S.mat("paint").box(sx, 0.55, 0, 0.06, 0.4, 0.4, { c: ORANGE, bevel: 0.006 });
        S.mat("rubber").cyl([sx, 0.07, -0.26], [sx, 0.07, 0.26], 0.07, 0.07, 12, true);
        for (const sz of [-1, 1])
          S.mat("darkMetal").box(sx, 0.2, sz * 0.2, 0.05, 0.26, 0.04, { c: [0.12, 0.12, 0.14] });
      }
      S.at(0, 0.38, 0, 0, () => missileOnCradle(S, 1.8, 0.1, [0.5, 0.52, 0.5], [0.15, 0.15, 0.17], ORANGE));
    });
  });
}

function pallet(S: GeoSet, x: number, z: number, w: number, d: number): void {
  S.at(x, 0, z, 0, () => {
    S.mat("wood").box(0, 0.11, 0, w, 0.025, d, { uvTile: 0.4 });
    for (const px of [-w / 2 + 0.05, 0, w / 2 - 0.05]) S.mat("wood").box(px, 0.05, 0, 0.1, 0.08, d, { uvTile: 0.4 });
    for (let i = 0; i < 5; i++)
      S.mat("wood").box(0, 0.135, -d / 2 + 0.06 + (i * (d - 0.12)) / 4, w, 0.015, 0.09, { uvTile: 0.4 });
  });
}

// ---------------------------------------------------------------- left wall: roller shutter and stock

function shutterWall(S: GeoSet): void {
  const w = 4.8;
  const hDoor = 3.5;
  onWall(S, "left", -3.2, 0, () => {
    // the dark opening behind the slats, a lit night leak under the bottom bar
    S.mat("darkMetal").box(0, hDoor / 2, 0.02, w + 0.3, hDoor + 0.2, 0.04, { c: [0.03, 0.04, 0.06] });
    const pitch = 0.16;
    const n = Math.floor(hDoor / pitch);
    for (let i = 0; i < n - 2; i++) {
      const y = 0.5 + i * pitch;
      S.mat("galv").box(0, y, 0.07, w, pitch - 0.03, 0.03, { c: [0.8, 0.82, 0.86], bevel: 0.012 });
    }
    S.mat("eCyan").box(0, 0.17, 0.05, w - 0.1, 0.2, 0.01);
    S.mat("paint").box(0, 0.37, 0.085, w, 0.09, 0.04, { c: [0.15, 0.16, 0.2], bevel: 0.006 });
    // rails and the hazard-striped box at the top
    for (const sx of [-1, 1]) {
      S.mat("paint").box(sx * (w / 2 + 0.12), hDoor / 2, 0.08, 0.14, hDoor, 0.14, {
        c: [0.14, 0.15, 0.19],
        bevel: 0.01,
      });
      S.mat("hazard").box(sx * (w / 2 + 0.12), 0.5, 0.09, 0.15, 1.0, 0.15, { uvTile: 0.5 });
    }
    S.mat("hazard").box(0, hDoor + 0.2, 0.15, w + 0.5, 0.34, 0.3, { uvTile: 0.5, bevel: 0.01 });
    S.mat("steel").box(0.9, 1.05, 0.1, 0.1, 0.08, 0.05, { bevel: 0.005 });
    // a pull chain and the control box
    S.mat("steel").tube(
      [
        [1.6, hDoor, 0.2],
        [1.62, 2.3, 0.22],
        [1.6, 1.4, 0.2],
      ],
      0.006,
      5,
      true,
    );
    S.mat("paint").box(w / 2 + 0.5, 1.4, 0.08, 0.2, 0.28, 0.12, { c: [0.7, 0.72, 0.76], bevel: 0.01 });
    S.mat("eAmber").box(w / 2 + 0.5, 1.5, 0.145, 0.05, 0.05, 0.01);
    S.mat("eGreen").box(w / 2 + 0.5, 1.4, 0.145, 0.05, 0.05, 0.01);
    S.mat("eLed").box(w / 2 + 0.5, 1.3, 0.145, 0.05, 0.05, 0.01);
    picture(S, -w / 2 - 0.5, 2.0, 0.28, 0.28, "warning");
    picture(S, w / 2 + 0.9, 2.2, 0.28, 0.28, "exit");
  });
  // the road marking in front of the door: a stripe on the floor
  onWall(S, "left", -3.2, 0.001, () => {
    for (let i = 0; i < 12; i++) S.mat("paint").box(-2.2 + i * 0.4, 0.0, 0.7, 0.2, 0.002, 0.6, { c: YELLOW });
  });

  // left wall, behind the shutter: tool chests, a wheel stack
  onWall(S, "left", 2.4, 0, () => {
    S.at(-0.4, 0, 0.45, 0, () => toolChest(S, 1.0, 1.0, 0.5, RED, 6));
    S.at(0.7, 0, 0.45, 0, () => toolChest(S, 0.7, 0.8, 0.5, [0.12, 0.12, 0.14], 4));
    S.at(0.95, 0.8, 0.3, 0.3, () => handTool(S, "pliers", 20));
  });
  onWall(S, "left", 3.2, 0, () => {
    // wall: a notice board of safety signs and a first aid box
    picture(S, -0.3, 1.7, 0.28, 0.28, "noSmoking");
    picture(S, 0.3, 1.7, 0.28, 0.28, "ppe");
    picture(S, 0.9, 1.7, 0.28, 0.28, "electric");
    S.mat("paint").box(-1.2, 1.5, 0.07, 0.34, 0.3, 0.1, { c: [0.1, 0.5, 0.25], bevel: 0.01 });
    S.mat("decor").face("+z", -1.2, 1.5, 0.121, 0.2, 0.2, cellUv("firstAid"));
  });

  // tyre stacks against the wall, between the columns
  onWall(S, "left", 7.4, 0, () => {
    for (const [lx, n] of [
      [-0.5, 5],
      [0.35, 4],
    ] as const)
      for (let i = 0; i < n; i++) S.at(lx, 0.12 + i * 0.25, 0.5, i * 0.7 + lx, () => tyre(S, 0.33, 0.24, 0.2));
  });
}

// ---------------------------------------------------------------- right wall: workbench

function benchWall(S: GeoSet): void {
  // bench: steel frame, wooden top, lower shelf, vice, tools
  onWall(S, "right", -3.3, 0, () => {
    const w = 4.4;
    const d = 0.7;
    S.mat("paint").box(0, 0.88, d / 2, w, 0.05, d, { c: [0.9, 0.9, 0.9] });
    S.mat("wood").box(0, 0.915, d / 2, w, 0.04, d + 0.02, { uvTile: 0.6, bevel: 0.005 });
    for (const sx of [-1, 1]) {
      S.mat("paint").box(sx * (w / 2 - 0.05), 0.44, 0.06, 0.08, 0.86, 0.08, { c: [0.12, 0.13, 0.17], bevel: 0.006 });
      S.mat("paint").box(sx * (w / 2 - 0.05), 0.44, d - 0.06, 0.08, 0.86, 0.08, {
        c: [0.12, 0.13, 0.17],
        bevel: 0.006,
      });
    }
    S.mat("paint").box(0, 0.25, d / 2, w - 0.1, 0.03, d - 0.1, { c: [0.12, 0.13, 0.17] });
    // drawers
    for (const x of [-1.5, 1.5]) {
      S.mat("paint").box(x, 0.65, d - 0.02, 1.0, 0.45, 0.04, { c: [0.6, 0.05, 0.04], bevel: 0.006 });
      S.mat("steel").cyl([x - 0.15, 0.78, d + 0.04], [x + 0.15, 0.78, d + 0.04], 0.01, 0.01, 6, true);
    }
    // vice
    S.at(-1.9, 0.935, 0.42, 0, () => {
      S.mat("paint").box(0, 0.07, 0, 0.22, 0.14, 0.16, { c: [0.15, 0.17, 0.3], bevel: 0.01 });
      S.mat("steel").box(0, 0.16, 0.1, 0.2, 0.06, 0.04, { bevel: 0.005 });
      S.mat("steel").cyl([0.14, 0.08, 0.0], [0.3, 0.08, 0.0], 0.012, 0.012, 6, true);
      S.mat("steel").cyl([0.3, 0.08, -0.04], [0.3, 0.08, 0.04], 0.008, 0.008, 6, true);
    });
    // bench grinder
    S.at(-0.9, 0.935, 0.35, 0.0, () => {
      S.mat("paint").box(0, 0.1, 0, 0.36, 0.2, 0.22, { c: [0.1, 0.4, 0.55], bevel: 0.02 });
      for (const sx of [-1, 1]) {
        S.mat("steel").cyl([sx * 0.22, 0.13, 0], [sx * 0.2, 0.13, 0], 0.08, 0.08, 18, true, { c: [0.55, 0.45, 0.4] });
        S.mat("darkMetal").box(sx * 0.2, 0.17, 0.1, 0.05, 0.12, 0.012, { c: [0.15, 0.15, 0.17] });
      }
    });
    // drill press: stand against the wall on the bench
    S.at(0.3, 0.935, 0.2, 0.0, () => {
      S.mat("paint").box(0, 0.025, 0, 0.3, 0.05, 0.34, { c: [0.18, 0.2, 0.22], bevel: 0.01 });
      S.mat("steel").cyl([0, 0.05, -0.12], [0, 1.0, -0.12], 0.04, 0.04, 12, true, { c: [0.55, 0.58, 0.62] });
      S.mat("paint").box(0, 0.88, -0.02, 0.18, 0.22, 0.3, { c: [0.1, 0.4, 0.55], bevel: 0.015 });
      S.mat("steel").cyl([0, 0.78, 0.1], [0, 0.4, 0.1], 0.012, 0.012, 8, true);
      S.mat("steel").cyl([0.1, 0.8, 0.05], [0.28, 0.74, 0.05], 0.007, 0.007, 6, true);
      S.mat("steel").box(0, 0.32, 0.1, 0.22, 0.012, 0.22);
    });
    // parts trays
    for (let i = 0; i < 4; i++)
      S.at(0.9 + i * 0.3, 0.935, 0.5, 0, () => partsBin(S, 0.26, 0.1, 0.18, BIN_COLORS[i]!, [0.7, 0.7, 0.72]));
    // monitor and laptop
    S.at(1.95, 0.935, 0.3, 0.12, () => {
      S.mat("plastic").box(0, 0.015, 0, 0.3, 0.03, 0.2, { c: [0.1, 0.1, 0.12], bevel: 0.005 });
      S.mat("plastic").box(0, 0.12, -0.02, 0.04, 0.2, 0.04, { c: [0.1, 0.1, 0.12] });
      S.mat("plastic").box(0, 0.38, 0, 0.64, 0.38, 0.04, { c: [0.05, 0.05, 0.06], bevel: 0.006 });
      S.mat("screen").face("+z", 0, 0.38, 0.0205, 0.6, 0.34, [0, 0, 1, 1]);
    });
    S.at(1.35, 0.935, 0.5, -0.3, () => {
      S.mat("plastic").box(0, 0.01, 0, 0.32, 0.02, 0.22, { c: [0.18, 0.18, 0.2], bevel: 0.004 });
      S.push().translate(0, 0.02, -0.11).rotX(-0.35);
      S.mat("plastic").box(0, 0.1, 0, 0.32, 0.2, 0.012, { c: [0.12, 0.12, 0.14], bevel: 0.004 });
      S.mat("screen").face("+z", 0, 0.1, 0.0065, 0.29, 0.18, [0, 0, 1, 1]);
      S.pop();
    });
    // task lamp, clamp-on at the back, glowing head
    S.at(-0.2, 0.935, 0.12, 0, () => {
      S.mat("steel").box(0, 0.03, 0, 0.08, 0.06, 0.06, { c: [0.2, 0.2, 0.22], bevel: 0.006 });
      S.mat("steel").tube(
        [
          [0, 0.06, 0],
          [0.05, 0.4, 0.05],
          [0.28, 0.55, 0.2],
        ],
        0.008,
        6,
        true,
        { c: [0.15, 0.15, 0.17] },
      );
      S.push().translate(0.28, 0.55, 0.2).rotZ(-0.5).rotX(0.3);
      S.mat("paint").cyl([0, 0, 0], [0.14, -0.02, 0], 0.03, 0.065, 12, true, { c: [0.8, 0.45, 0.06] });
      S.mat("eWarm").cyl([0.14, -0.02, 0], [0.145, -0.022, 0], 0.055, 0.055, 12, true);
      S.pop();
    });
    // a soldering station and a few cans
    S.at(0.62, 0.935, 0.55, 0.3, () => {
      S.mat("paint").box(0, 0.04, 0, 0.14, 0.08, 0.12, { c: [0.1, 0.1, 0.12], bevel: 0.006 });
      S.mat("eAmber").box(0, 0.06, 0.061, 0.06, 0.02, 0.004);
    });
    for (const [x, z] of [
      [1.6, 0.18],
      [1.72, 0.24],
    ]) {
      S.mat("paint").cyl([x!, 0.935, z!], [x!, 1.0, z!], 0.035, 0.035, 10, true, { c: [0.6, 0.1, 0.06] });
    }
  });

  // pegboard above the bench, with every tool in its place
  onWall(S, "right", -3.3, 1.6, () => {
    const pw = PEGBOARD.w / 100;
    const ph = PEGBOARD.h / 100;
    S.mat("darkMetal").box(0, ph / 2, 0.012, pw + 0.04, ph + 0.04, 0.024, { c: [0.12, 0.13, 0.16] });
    S.mat("peg").face("+z", 0, ph / 2, 0.026, pw, ph, [0, 0, 1, 1]);
    for (const t of PEG_TOOLS) {
      S.push()
        .translate(t.x / 100 - pw / 2, t.y / 100, 0.03)
        .rotZ(-t.rot);
      if (
        t.kind === "tape" ||
        t.kind === "saw" ||
        t.kind === "hammer" ||
        t.kind === "mallet" ||
        t.kind === "spanner" ||
        t.kind === "screwdriver" ||
        t.kind === "ratchet" ||
        t.kind === "pliers"
      )
        handTool(S, t.kind, t.len);
      S.pop();
    }
    // light bar over the board
    S.mat("steel").box(0, ph + 0.12, 0.1, pw * 0.8, 0.05, 0.1, { bevel: 0.006 });
    S.mat("eWhite").box(0, ph + 0.1, 0.15, pw * 0.76, 0.02, 0.03);
  });

  // right wall, beyond the bench: lap board, fuse box, shelf with oil
  onWall(S, "right", -6.2, 0, () => {
    picture(S, 0.0, 2.2, 0.6, 0.84, "trackMap");
  });
  onWall(S, "right", 0.9, 0, () => {
    picture(S, -0.7, 1.7, 0.52, 0.28, "fuse");
    S.mat("paint").box(-0.7, 1.7, 0.05, 0.56, 0.34, 0.1, { c: [0.2, 0.22, 0.26], bevel: 0.01 });
    S.mat("decor").face("+z", -0.7, 1.7, 0.101, 0.52, 0.28, cellUv("fuse"));
    S.mat("paint").box(0.3, 1.35, 0.05, 0.3, 0.4, 0.1, { c: [0.12, 0.45, 0.25], bevel: 0.01 });
    S.mat("decor").face("+z", 0.3, 1.35, 0.101, 0.2, 0.2, cellUv("firstAid"));
    S.mat("eLed").box(-0.7, 1.95, 0.06, 0.03, 0.03, 0.01);
    // conduit running from the fuse box up to the ceiling
    S.mat("galv").cyl([-0.9, 1.88, 0.04], [-0.9, H - 0.4, 0.04], 0.018, 0.018, 8, true);
    S.mat("galv").cyl([-0.7, 1.88, 0.04], [-0.7, 1.95, 0.04], 0.018, 0.018, 8, true);
  });
  // floor: tool chest, compressor, hose reel, extinguisher
  onWall(S, "right", 1.5, 0, () => {
    S.at(0.0, 0, 0.45, 0, () => toolChest(S, 1.1, 1.05, 0.5, RED, 7));
    S.at(1.3, 0, 0.45, 0, () => toolChest(S, 0.7, 0.85, 0.5, [0.12, 0.12, 0.14], 4));
    S.at(-1.3, 0, 0.62, Math.PI / 2, () => compressor(S));
    S.mat("eLed").box(-1.5, 0.82, 0.56, 0.04, 0.04, 0.01);
  });
  onWall(S, "right", 5.6, 0, () => {
    S.at(0.0, 1.35, 0, 0, () => hoseReel(S));
    S.at(-0.9, 0.9, 0, 0, () => extinguisher(S));
    S.at(0.9, 0.9, 0, 0, () => extinguisher(S));
    S.at(0.0, 0.0, 0.5, 0, () => {
      for (let i = 0; i < 3; i++)
        S.at(-0.6 + i * 0.5, 0, 0.1 + (i % 2) * 0.05, 0.3 * i, () =>
          drum(S, i === 1 ? [0.1, 0.25, 0.5] : [0.5, 0.08, 0.06], i === 1 ? "drumFuel" : "drumOil"),
        );
    });
  });
  onWall(S, "right", 9.6, 0, () => {
    S.at(0, 0, 0.7, 0, () => {
      S.at(0.2, 0.0, 0, 0.2, () => jerryCan(S, [0.7, 0.12, 0.08]));
      S.at(-0.2, 0.0, 0.1, -0.3, () => jerryCan(S, [0.7, 0.12, 0.08]));
      S.at(0.0, 0.0, -0.3, 0.1, () => jerryCan(S, [0.2, 0.3, 0.15]));
    });
    picture(S, 0, 2.2, 0.6, 0.84, "poster", 0.02);
  });
}

// ---------------------------------------------------------------- left side floor: engine, jack, stands

function floorClutter(S: GeoSet): void {
  onWall(S, "left", 9.3, 0, () => {
    S.at(0, 0, 0.8, 0.1, () => engineOnStand(S));
    S.at(1.7, 0, 1.4, -0.4, () => trolleyJack(S));
  });
  onWall(S, "left", 11.4, 0, () => {
    for (const [i, lx] of [-0.1, 0.35].entries())
      S.at(lx, 0, 0.9 + i * 0.4, i * 0.5, () => axleStand(S, 0.42 + i * 0.1));
    for (const [i, lx] of [-1.0, -0.4, 0.9].entries())
      S.at(lx, 0, 0.42 + (i % 2) * 0.08, i * 0.7, () =>
        drum(S, i === 1 ? [0.1, 0.25, 0.5] : [0.15, 0.15, 0.17], i === 1 ? "drumFuel" : "drumOil"),
      );
  });
  // a loose tyre stack and a wheel against the left wall near the front
  onWall(S, "left", 13.2, 0, () => {
    for (let i = 0; i < 6; i++) S.at(0, 0.12 + i * 0.25, 0.5, i * 0.5, () => tyre(S, 0.33, 0.24, 0.2));
    S.at(0.8, 0.18, 0.5, 0.0, () => wheel(S, true));
  });
  // near the right-hand wall at the front: tyre rack with a few race tyres
  onWall(S, "right", 12.8, 0, () => {
    rack(S, 2.4, 1.9, 0.6, [0.3, 1.1]);
    for (let i = 0; i < 4; i++) S.at(-0.9 + i * 0.6, 0.45, 0.3, 0, () => wheel(S, true));
  });
  // bigger silhouettes between the back racks and the turntable
  onWall(S, "back", -4.7, 0, () => {
    S.at(0, 0, 1.7, 0.25, () => {
      toolChest(S, 0.9, 1.0, 0.5, [0.12, 0.13, 0.16], 5);
      S.mat("paint").box(0, 0.62, 0.3, 0.8, 0.11, 0.3, { c: [0.1, 0.1, 0.12], bevel: 0.01 });
      S.mat("steel").box(0.05, 0.69, 0.33, 0.25, 0.04, 0.1);
      S.at(0.8, 0, 0.1, 0.8, () => jerryCan(S, [0.7, 0.12, 0.08]));
    });
  });
  onWall(S, "back", 4.8, 0, () => {
    S.at(0, 0, 1.9, 0.7, () => engineOnStand(S));
    for (let i = 0; i < 4; i++) S.at(-1.5, 0.12 + i * 0.25, 1.3, i * 0.9, () => tyre(S, 0.33, 0.24, 0.2));
  });
}

// ---------------------------------------------------------------- front wall and ceiling

function frontWall(S: GeoSet): void {
  onWall(S, "front", 0, 0, () => {
    // two doors with push bars and an exit sign
    S.mat("paint").box(-3.2, 1.1, 0.05, 1.6, 2.2, 0.1, { c: [0.1, 0.12, 0.2], bevel: 0.01 });
    S.mat("paint").box(-3.2, 2.35, 0.05, 1.7, 0.1, 0.12, { c: [0.1, 0.12, 0.16] });
    S.mat("steel").box(-3.2, 1.05, 0.12, 1.2, 0.04, 0.04, { bevel: 0.005 });
    S.mat("eGreen").box(-3.2, 2.6, 0.06, 0.4, 0.14, 0.04);
    picture(S, 3.0, 2.2, 0.6, 0.84, "poster");
    picture(S, 4.0, 2.2, 0.6, 0.84, "calendar");
    picture(S, 0.0, 2.8, 0.45, 0.45, "clock");
  });
  // two shelving bays along the wall behind the camera: wheels, tyres, cans (kept inside the 1 m the camera leaves free)
  for (const x of [-0.5, 2.2]) {
    onWall(S, "front", x, 0, () => {
      S.at(0, 0, 0.1, 0, () => {
        rack(S, 2.2, 2.1, 0.7, [0.3, 1.0, 1.7]);
        for (let i = 0; i < 3; i++) S.at(-0.6 + i * 0.6, 1.7 + 0.07 + 0.12, 0.35, i, () => wheel(S, true));
        for (let i = 0; i < 3; i++)
          S.at(-0.6 + i * 0.6, 1.0 + 0.07 + 0.12, 0.35, 0, () => wheel(S, false, [0.2, 0.22, 0.26]));
        S.at(-0.5, 0.37, 0.35, 0, () => ammoCrate(S, 0.6, 0.3, 0.45, [0.3, 0.3, 0.34]));
        S.at(0.4, 0.37, 0.35, 0, () => jerryCan(S, [0.2, 0.3, 0.15]));
        S.at(0.7, 0.37, 0.35, 0, () => jerryCan(S, [0.7, 0.12, 0.08]));
      });
    });
  }
}

function ceilingProps(S: GeoSet): PropsResult {
  // chain hoist on a rail along x
  const y = H - 0.7;
  S.at(0, y, -4.6, 0, () => {
    S.mat("paint").box(-1.5, 0, 0, 8.6, 0.12, 0.2, { c: [0.14, 0.15, 0.2], bevel: 0.01 });
    for (const x of [-4.5, -1.5, 1.5]) S.mat("steel").cyl([x, 0.06, 0], [x, 0.7, 0], 0.01, 0.01, 6, false);
    S.at(-3.2, 0, 0, 0, () => {
      S.mat("paint").box(0, -0.18, 0, 0.5, 0.2, 0.28, { c: ORANGE, bevel: 0.02 });
      S.mat("paint").box(0, -0.18, 0.15, 0.4, 0.06, 0.01, { c: [0.1, 0.1, 0.1] });
      S.mat("darkMetal").box(0, -0.05, 0, 0.18, 0.1, 0.2);
      S.mat("rubber").cyl([-0.18, -0.02, -0.12], [-0.18, -0.02, 0.12], 0.04, 0.04, 8, true);
      S.mat("rubber").cyl([0.18, -0.02, -0.12], [0.18, -0.02, 0.12], 0.04, 0.04, 8, true);
      S.at(0.1, -0.28, 0, 0, () => chainHang(S, 36));
      S.mat("steel").box(0.1, -1.28, 0, 0.08, 0.12, 0.05, { c: [0.2, 0.2, 0.22], bevel: 0.01 });
      S.mat("paint").tube(
        [
          [0.1, -1.34, 0],
          [0.18, -1.45, 0],
          [0.1, -1.55, 0],
          [0.0, -1.5, 0],
        ],
        0.012,
        6,
        true,
        { c: ORANGE },
      );
      S.mat("steel").tube(
        [
          [0.5, -0.1, 0.1],
          [0.6, -0.6, 0.12],
          [0.55, -1.1, 0.12],
        ],
        0.006,
        5,
        true,
      );
      S.mat("paint").box(0.55, -1.2, 0.12, 0.05, 0.12, 0.04, { c: YELLOW });
    });
  });
  // the fan: a stem here, blades in their own set
  const fanAt: V3 = [-4.6, 5.3, 4.5];
  S.at(fanAt[0], 0, fanAt[2], 0, () => {
    S.mat("darkMetal").cyl([0, fanAt[1] + 0.2, 0], [0, H - 0.3, 0], 0.025, 0.025, 8, true);
    S.mat("paint").cyl([0, fanAt[1] + 0.08, 0], [0, fanAt[1] + 0.2, 0], 0.09, 0.05, 14, true, { c: [0.15, 0.16, 0.2] });
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * TAU;
      S.mat("steel").cyl([0, H - 0.5, 0], [Math.cos(a) * 0.35, H - 0.1, Math.sin(a) * 0.35], 0.004, 0.004, 4, false);
    }
  });
  const fan = new GeoSet(null);
  fan.mat("paint").cyl([0, -0.02, 0], [0, 0.08, 0], 0.13, 0.1, 16, true, { c: [0.12, 0.13, 0.16] });
  for (let k = 0; k < 4; k++) {
    fan.push().rotY((k / 4) * TAU);
    fan.mat("paint").prism(
      [
        [0.12, -0.08],
        [0.95, -0.12],
        [0.95, 0.1],
        [0.12, 0.08],
      ],
      0.012,
      { c: [0.14, 0.15, 0.18] },
    );
    fan.pop();
  }
  fan.mat("eLed").box(0, -0.03, 0, 0.04, 0.012, 0.04);
  return { fan, fanAt };
}

export function buildProps(S: GeoSet, low: boolean): PropsResult {
  setPartsLow(low);
  weaponsBay(S);
  shutterWall(S);
  benchWall(S);
  floorClutter(S);
  frontWall(S);
  return ceilingProps(S);
}
