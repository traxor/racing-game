// The flat test oval (the vertical-slice track) as map data. Dimensions come from TUNING so the
// headless scenarios and the map stay in step; placements match TUNING.layout / TUNING.dummies.
import { TUNING } from "../config/tuning";
import type { ControlPoint, MapDefinition, TrackPlacement } from "./types";

const T = TUNING.track;
const R = T.turnRadius;
const HALF = T.straightLength / 2;
const S = T.straightLength;
const LENGTH = 2 * S + 2 * Math.PI * R;
/** Arc length from the bottom of the right straight to the start line (waypoint 0, 5 m past the spawn). */
const U0 = T.spawnZ + 5 + HALF;
const CONTROL_SPACING = 5;

/** Centreline point at arc length u from the bottom of the right straight (x = +R). */
function ovalPoint(u: number): { x: number; z: number } {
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
  const { x, z } = ovalPoint(U0 + (i * LENGTH) / count);
  controlPoints.push({ x, y: 0, z });
}

/** Lap distance (from the start line) of a point on the right straight at world z. */
const rightStraight = (z: number): number => z - (T.spawnZ + 5);
/** Same for the back straight (x = -R, driving toward -Z). */
const backStraight = (z: number): number => S + Math.PI * R + (HALF - z) - (T.spawnZ + 5 + HALF);

const off = TUNING.dummies.lateralOffset;

export const TEST_OVAL: MapDefinition = {
  id: "test-oval",
  name: "Test Oval",
  blurb: "A flat stadium oval: two long straights and two wide turns. Used for testing and tuning.",
  difficulty: "easy",
  defaultLaps: 3,
  halfWidth: T.halfWidth,
  controlPoints,
  // The spawn is 5 m behind the start line.
  spawn: { distance: LENGTH - 5, lateral: 0 },
  // Lateral + = right of the driving direction, which is the outside of the oval on both straights.
  dummies: [
    ...TUNING.dummies.mainStraightZ.map((z): TrackPlacement => ({ distance: rightStraight(z), lateral: off })),
    ...TUNING.dummies.backStraightZ.map((z): TrackPlacement => ({ distance: backStraight(z), lateral: off })),
  ],
  pickups: [{ distance: rightStraight(TUNING.layout.pickupZ), lateral: 0 }],
  boostPads: [{ distance: backStraight(TUNING.layout.boostPadZ), lateral: 0 }],
  barriers: false,
  boundary: { distance: 60 },
  theme: {
    sunDirection: [-0.55, -0.4, -0.73],
    sunColor: [1.0, 0.8, 0.58],
    sunIntensity: 2.0,
    skyZenith: [0.38, 0.56, 0.82],
    skyHorizon: [0.66, 0.78, 0.92],
    haze: [0.93, 0.8, 0.68],
    fogDensity: 0.0013,
    fillIntensity: 0.55,
    envFile: "/assets/env/kloofendal_48d_partly_cloudy_puresky_2k.hdr",
  },
  terrain: {
    size: T.groundSize,
    resolution: 2,
    hillAmplitude: 0,
    hillWavelength: 100,
    flatMargin: 0,
    blendWidth: 1,
    baseHeight: -0.06, // flat ground just below the road surface
    // asphalt skid pad over the infield (the handling scenarios run there); the outside stays grass
    paved: [{ minX: -52, maxX: 52, minZ: -210, maxZ: 100 }],
    surface: "grassland",
  },
  scenery: [],
};
