// Dev map `jump-test` (docs/PLAN-v31-maps.md WP2 + WP6, debug mode only): a long stadium oval with one mandatory jump over a
// chasm on the right straight, one jet blast across the road and one steam vent on the back straight. Flat ground, the test
// oval's dressing. Used by the `jump:` / `forces:` sim scenarios and the netsim `jumpNet`.
import { TUNING } from "../config/tuning";
import { TEST_OVAL } from "./testOval";
import type { ControlPoint, MapDefinition } from "./types";

/** Stadium: two straights of S metres joined by half circles of radius R (the test oval's shape, longer). */
const S = 760;
const R = 90;
const HALF = S / 2;
const LENGTH = 2 * S + 2 * Math.PI * R;
/** Arc length from the bottom of the right straight to the start line: the lap starts 40 m up the right straight. */
const U0 = 40;
const CONTROL_SPACING = 5;

/** Centreline point at arc length u from the bottom of the right straight (x = +R). */
function stadiumPoint(u: number): { x: number; z: number } {
  u = ((u % LENGTH) + LENGTH) % LENGTH;
  const semi = Math.PI * R;
  if (u < S) return { x: R, z: -HALF + u };
  u -= S;
  if (u < semi) {
    const th = Math.PI / 2 - u / R;
    return { x: R * Math.sin(th), z: HALF + R * Math.cos(th) };
  }
  u -= semi;
  if (u < S) return { x: -R, z: HALF - u };
  u -= S;
  const th = -Math.PI / 2 - u / R;
  return { x: R * Math.sin(th), z: -HALF + R * Math.cos(th) };
}

const controlPoints: ControlPoint[] = [];
const count = Math.round(LENGTH / CONTROL_SPACING);
for (let i = 0; i < count; i++) {
  const { x, z } = stadiumPoint(U0 + (i * LENGTH) / count);
  controlPoints.push({ x, y: 0, z });
}

/** Lap distance of the point `u` metres up the right straight / back straight. */
const right = (u: number): number => u - U0;
const back = (u: number): number => S + Math.PI * R + u - U0;

export const JUMP_LIP = right(480);
export const JUMP_GAP = 26;

export const JUMP_TEST: MapDefinition = {
  ...TEST_OVAL,
  id: "jump-test",
  name: "Jump Test",
  blurb:
    "A long stadium oval with a chasm to jump, a jet blast and a steam vent. Used for testing the v31 world features.",
  defaultLaps: 3,
  controlPoints,
  spawn: { distance: LENGTH - 5, lateral: 0 },
  dummies: [],
  pickups: [{ distance: back(560), lateral: 0 }],
  boostPads: [],
  repairKits: [],
  // a full-width kicker 10 m long, 1.6 m high: the road has no deck for JUMP_GAP metres past its lip
  ramps: [
    { distance: JUMP_LIP, lateral: 0, width: 2 * TUNING.track.halfWidth - 2, length: 10, height: 1.6, kind: "kicker" },
  ],
  jumps: [{ id: "chasm", kicker: 0, gap: JUMP_GAP }],
  forceZones: [
    // a jet blast across the road (to the right), on and off every 8 s
    {
      id: "jet",
      distance: back(300),
      lateral: 0,
      y: 1.2,
      shape: "box",
      size: [9, 11, 3],
      direction: [0, 1, 0],
      strength: 6000,
      duty: { period: 8, offset: 2, onFraction: 0.5, gust: false },
      look: "jet",
    },
    // a steam vent straight up
    {
      id: "vent",
      distance: back(480),
      lateral: 2,
      y: 3,
      shape: "box",
      size: [3.5, 3.5, 3.5],
      direction: [0, 0, 1],
      strength: 10000,
      duty: { period: 6, offset: 0, onFraction: 0.4 },
      look: "steam",
    },
  ],
  terrain: { ...TEST_OVAL.terrain, size: 1200, resolution: 401, flatMargin: 2, blendWidth: 6, paved: undefined },
  boundary: { distance: 70 },
};
