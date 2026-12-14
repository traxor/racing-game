// Long Test (dev map, plan v31 WP7): a procedural ~15 km closed loop over hills with the Pinewood forest biome. The
// measuring stick for the long-map technology: tiled terrain with LODs, a chunked road, per-km scenery and pickup
// density, sector times and the radar minimap. Not a racing design: the loop is a wobbly circle with five tighter bends.
// Listed in DEV_MAPS (debug mode only). `?map=long-test&debug`.
import { PINEWOOD_RIDGE } from "./pinewoodRidge";
import { generateLoop } from "./longLoop";
import type { LoopSpec } from "./longLoop";
import type { ItemRow, MapDefinition, TrackPlacement } from "./types";
import { TrackSpline } from "../track/TrackSpline";

export const LONG_TEST_LOOP: LoopSpec = {
  radius: 2080,
  harmonics: [
    [0.16, 2, 0.6],
    [0.1, 3, 2.1],
    [0.06, 5, 4],
    [0.035, 9, 1],

  ],
  // 24 bends (an S-bend pair every ~1.1 km, radius ~60-80 m), alternating sides: a road trip, not a speed ring
  bumps: Array.from({ length: 24 }, (_, i): [number, number, number] => [
    0.13 + i * 0.26,
    0.045 + 0.004 * (i % 3),
    (i % 2 ? -1 : 1) * (46 + 4 * (i % 4)),
  ]),
  // rolling hills, up to ~60 m between the lowest and highest point, grades well under 8%
  hills: [
    [16, 3, 1.0],
    [7, 7, 0.4],
    [3, 13, 2.2],
  ],
  baseHeight: 30,
  startAngle: 4.387,
  spacing: 20,
};

const HALF_WIDTH = 7;
const loop = generateLoop(LONG_TEST_LOOP);
/** The lap length: the spline's, so the spawn sits 5 m before the start line exactly. */
export const LONG_TEST_LENGTH = new TrackSpline(loop.points, HALF_WIDTH).length;

const at = (distance: number, lateral = 0): TrackPlacement => ({ distance, lateral });

// Pickup density per km as Pinewood's (7 rows + 5 singles on ~3.1 km): rows every ~420 m, singles in between.
const ROWS = 36;
const rowGap = LONG_TEST_LENGTH / ROWS;
const itemRows: ItemRow[] = [];
for (let i = 0; i < ROWS; i++) {
  itemRows.push({ distance: 380 + i * rowGap, count: 3 + (i % 3), spacing: i % 3 === 2 ? 2.6 : i % 3 === 1 ? 2.8 : undefined });
}
const pickups: TrackPlacement[] = [];
for (let i = 0; i < 24; i++) pickups.push(at(210 + rowGap * 0.5 + i * (LONG_TEST_LENGTH / 24) * 1.0, i % 2 ? -2 : 2.5));
const boostPads: TrackPlacement[] = [];
for (let i = 0; i < 8; i++) boostPads.push(at(900 + i * (LONG_TEST_LENGTH / 8)));
// six repair kits, 2.5 km apart, off the line
const repairKits: TrackPlacement[] = [];
for (let i = 0; i < 6; i++) repairKits.push(at(1300 + i * (LONG_TEST_LENGTH / 6), i % 2 ? 3 : -3));

export const LONG_TEST: MapDefinition = {
  id: "long-test",
  name: "Long Test",
  blurb:
    "A procedural 15 km loop over hills for testing the long-map technology: tiled terrain, sectors and the radar.",
  difficulty: "medium",
  defaultLaps: 1,
  scale: "grand",
  halfWidth: HALF_WIDTH,
  controlPoints: loop.points,
  spawn: { distance: LONG_TEST_LENGTH - 5, lateral: 0 },
  dummies: [at(1500, 4), at(6000, -4), at(11000, 4)],
  pickups,
  itemRows,
  boostPads,
  repairKits,
  barriers: false,
  boundary: { distance: 45 },
  theme: PINEWOOD_RIDGE.theme,
  terrain: {
    size: 7200,
    resolution: 2,
    hillAmplitude: 18,
    hillWavelength: 260,
    flatMargin: 3,
    blendWidth: 26,
    baseHeight: 0,
    surface: "forest",
    tiles: { tileSize: 480, lods: [6, 12, 24] },
  },
  scenery: PINEWOOD_RIDGE.scenery,
};
