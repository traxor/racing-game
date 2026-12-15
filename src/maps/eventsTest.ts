// Dev map `events-test` (v31, debug mode only): the flat test oval plus one of each world hazard so the scheduled events and the
// rockfall can be driven, screenshotted and tested on their own: a freight train over the right straight (level crossing), an
// aircraft taxiing across the back straight, a rockfall zone under a cliff mound beside the right straight, and a crane that moves
// one container between the two lanes of the right straight's far end.
import { TUNING } from "../config/tuning";
import { TEST_OVAL } from "./testOval";
import type { ControlPoint, MapDefinition } from "./types";

// A long stadium (the jump-test shape: two 760 m straights joined by half circles of radius 90) so the bascule bridge has the 200 m
// run-up its mandatory jump needs; the lap starts 40 m up the right straight and the old crossings keep their lap distances.
const S = 760;
const R = 90;
const HALF = S / 2;
const LENGTH = 2 * S + 2 * Math.PI * R;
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

/** Lap distance of the point `d` metres past the start line on the right straight, and its world z. */
const right = (d: number): number => d;
const rightZ = (d: number): number => -HALF + U0 + d;
/** Lap distance of the point at world z on the back straight (x = -R, driving toward -Z). */
const back = (z: number): number => S - U0 + Math.PI * R + (HALF - z);

/** The bascule: a kicker lip at 520 m (a 200 m straight run-up before it) and 26 m of road that is only the leaves. */
export const BASCULE_LIP = right(520);
export const BASCULE_GAP = 26;

export const EVENTS_TEST: MapDefinition = {
  ...TEST_OVAL,
  id: "events-test",
  name: "Events Test",
  blurb: "Dev map: a long oval with a train crossing, an aircraft taxiway, a rockfall cliff, a crane and a bascule bridge.",
  defaultLaps: 3,
  controlPoints,
  spawn: { distance: LENGTH - 5, lateral: 0 },
  dummies: [],
  pickups: [],
  boostPads: [],
  repairKits: [],
  // the kicker before the bascule's span (a mandatory jump while the leaves are not up)
  ramps: [{ distance: BASCULE_LIP, lateral: 0, width: 2 * TUNING.track.halfWidth - 2, length: 10, height: 1.6, kind: "kicker" }],
  jumps: [{ id: "bascule-jump", kicker: 0, gap: BASCULE_GAP, conditional: true }],
  terrain: {
    ...TEST_OVAL.terrain,
    size: 1200,
    resolution: 401,
    flatMargin: 2,
    blendWidth: 6,
    paved: undefined,
    mounds: [{ x: R + 38, z: rightZ(75), height: 14, sigmaX: 14, sigmaZ: 22 }],
  },
  boundary: { distance: 70 },
  // the road is closed (a barrier across the whole width, 60 m before the kicker) while the bascule's leaves are raised all the way:
  // the world event fires / releases the phase's event trigger every tick from its pure state (WorldHazards.onBasculeUp)
  phases: [
    {
      id: "bridge-closed",
      trigger: { kind: "event", id: "bascule-up" },
      changes: [
        { kind: "closeLane", from: BASCULE_LIP - 60, to: BASCULE_LIP - 54, lateralFrom: -TUNING.track.halfWidth, lateralTo: TUNING.track.halfWidth, prop: "barrier" },
      ],
    },
  ],
  events: [
    {
      id: "train-1",
      kind: "train",
      path: [
        { x: R + 160, z: rightZ(155) },
        { x: R - 160, z: rightZ(155) },
      ],
      schedule: { periodS: 30, offsetS: 8, jitterS: 1.5 },
      warnS: 6,
      lethal: true,
      crossings: [right(155)],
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
        { distance: right(230), lateral: -3 },
        { distance: right(230), lateral: 3 },
      ],
      schedule: { periodS: 20, offsetS: 6, jitterS: 1 },
      warnS: 3,
      lethal: true,
      crossings: [right(230)],
    },
    {
      id: "bascule-1",
      kind: "bascule",
      // the span is the road gap past the kicker's lip; each leaf is 12 m, so 2 m stay open when the leaves are down
      arc: { from: BASCULE_LIP, to: BASCULE_LIP + BASCULE_GAP },
      leafM: 12,
      opens: "alternate",
      jump: "bascule-jump",
      closeEvent: "bascule-up",
      schedule: { periodS: 40, offsetS: 10, jitterS: 2 },
      warnS: 4,
      lethal: false,
      crossings: [BASCULE_LIP + BASCULE_GAP / 2],
    },
  ],
  rockfall: [
    {
      id: "rocks-1",
      cliff: [
        { x: R + 24, z: rightZ(57), y: 9 },
        { x: R + 24, z: rightZ(93), y: 9 },
      ],
      road: { from: right(59), to: right(91) },
      schedule: { periodS: 40, offsetS: 12, jitterS: 3 },
      triggerByBlast: true,
    },
  ],
};
