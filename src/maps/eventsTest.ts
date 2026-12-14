// Dev map `events-test` (v31, debug mode only): the flat test oval plus one of each world hazard so the scheduled events and the
// rockfall can be driven, screenshotted and tested on their own: a freight train over the right straight (level crossing), an
// aircraft taxiing across the back straight, a rockfall zone under a cliff mound beside the right straight, and a crane that moves
// one container between the two lanes of the right straight's far end.
import { TUNING } from "../config/tuning";
import { TEST_OVAL } from "./testOval";
import type { MapDefinition } from "./types";

const T = TUNING.track;
const R = T.turnRadius;
const HALF = T.straightLength / 2;
const S = T.straightLength;
/** Lap distance of a point on the right straight at world z / on the back straight (see testOval.ts). */
const right = (z: number): number => z - (T.spawnZ + 5);
const back = (z: number): number => S + Math.PI * R + (HALF - z) - (T.spawnZ + 5 + HALF);

export const EVENTS_TEST: MapDefinition = {
  ...TEST_OVAL,
  id: "events-test",
  name: "Events Test",
  blurb: "Dev map: the test oval with a train crossing, an aircraft taxiway, a rockfall cliff and a crane.",
  // the oval's test kicker would sit on the aircraft's crossing: this map has none
  ramps: [],
  terrain: {
    ...TEST_OVAL.terrain,
    mounds: [{ x: R + 38, z: -60, height: 14, sigmaX: 14, sigmaZ: 22 }],
  },
  events: [
    {
      id: "train-1",
      kind: "train",
      path: [
        { x: R + 160, z: 20 },
        { x: R - 160, z: 20 },
      ],
      schedule: { periodS: 30, offsetS: 8, jitterS: 1.5 },
      warnS: 6,
      lethal: true,
      crossings: [right(20)],
    },
    {
      id: "aircraft-1",
      kind: "aircraft",
      mode: "taxi",
      path: [
        { x: -R - 150, z: -20 },
        { x: -R + 110, z: -20 },
      ],
      schedule: { periodS: 45, offsetS: 14, jitterS: 2 },
      warnS: 6,
      lethal: true,
      crossings: [back(-20)],
    },
    {
      id: "crane-1",
      kind: "crane",
      slots: [
        { distance: right(95), lateral: -3 },
        { distance: right(95), lateral: 3 },
      ],
      schedule: { periodS: 20, offsetS: 6, jitterS: 1 },
      warnS: 3,
      lethal: true,
      crossings: [right(95)],
    },
  ],
  rockfall: [
    {
      id: "rocks-1",
      cliff: [
        { x: R + 24, z: -78, y: 9 },
        { x: R + 24, z: -42, y: 9 },
      ],
      road: { from: right(-76), to: right(-44) },
      schedule: { periodS: 40, offsetS: 12, jitterS: 3 },
      triggerByBlast: true,
    },
  ],
};
