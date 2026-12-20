// Dev map `arena-test` (debug only, docs/PLAN-v40-battle-arena.md WP1): the flat oval with an arena spec. The paved infield
// (x -50..50, z -140..140, inside the oval's inner road edge) is the arena floor, four solid boxes stand on it, the oval road
// is the ring round it. No laps, no gates: the sim scenarios `arena:` run the rules here. No dummies, one repair kit.
import { TEST_OVAL } from "./testOval";
import type { ArenaSpec, MapDefinition, SetPieceSpec } from "./types";

const H = Math.PI / 2;
/** 12 spawns round the infield facing the middle (heading: sin = x, cos = z, so heading = atan2(-x, -z) points at the centre). */
const SPAWNS: ArenaSpec["spawns"] = Array.from({ length: 12 }, (_, i) => {
  const a = (i / 12) * Math.PI * 2;
  const x = Math.round(Math.sin(a) * 40);
  const z = Math.round(Math.cos(a) * 110);
  return { x, z, heading: Math.atan2(-x, -z) };
});

const BOXES: SetPieceSpec[] = [
  { kind: "box", x: -20, z: -30, w: 8, h: 2.4, d: 8, mat: "steel", solid: true },
  { kind: "box", x: 20, z: 30, w: 8, h: 2.4, d: 8, mat: "steel", solid: true },
  { kind: "box", x: 20, z: -30, w: 10, h: 2, d: 4, heading: H / 2, mat: "rust", solid: true },
  { kind: "box", x: -20, z: 30, w: 10, h: 2, d: 4, heading: -H / 2, mat: "rust", solid: true },
];

export const ARENA_TEST_SPEC: ArenaSpec = {
  spawns: SPAWNS,
  bounds: { minX: -52, maxX: 52, minZ: -150, maxZ: 150 },
  defaultLives: 3,
  defaultDurationS: 180,
  noZone: true, // a 104 x 300 strip: the rules checks (the cap, idle cars) run without the zone
};

export const ARENA_TEST: MapDefinition = {
  ...TEST_OVAL,
  id: "arena-test",
  name: "Arena Test",
  blurb: "Dev map: the test oval's infield as a battle arena (no laps, no gates).",
  arena: ARENA_TEST_SPEC,
  dummies: [],
  pickups: [{ distance: 40, lateral: 0 }],
  boostPads: [],
  ramps: [],
  repairKits: [{ distance: 100, lateral: 4 }],
  setPieces: BOXES,
};
