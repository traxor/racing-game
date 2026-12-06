// unit: map data checks (docs/PLAN-v3-maps.md): road DSL width sections, item row expansion, and that every map's
// placements (grid, boxes, pads, dummies, ramps) lie on the road with room to spare.
import { TUNING } from "../config/tuning";
import { ALL_MAPS } from "../maps";
import { buildRoad, halfWidthAt, roadLength, WIDTH_TAPER, widthProblems } from "../maps/roadDsl";
import type { RoadSpec } from "../maps/roadDsl";
import type { MapDefinition } from "../maps/types";
import { allPickupPlacements, expandItemRows } from "../track/placements";
import { TrackSpline } from "../track/TrackSpline";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

/** A 400 m x 200 m rounded rectangle (closes exactly). */
const LOOP: RoadSpec = {
  segments: [
    { straight: 300 },
    { turn: 180, radius: 50 },
    { straight: 300 },
    { turn: 180, radius: 50 },
  ],
};

function roadDslWidths(r: UnitRecorder): void {
  const base = 7;
  const sec = { from: 100, to: 200, ramp: 18, halfWidth: 10 };
  r.near("before the taper: default", halfWidthAt(base, [sec], 50), base);
  r.near("inside the section: its width", halfWidthAt(base, [sec], 150), 10);
  r.near("mid taper: halfway", halfWidthAt(base, [sec], 91), 8.5);
  r.near("after the taper out: default", halfWidthAt(base, [sec], 230), base);
  // a section straddling the DSL origin (periodic) tapers across it
  const L = 1000;
  const wrap = { from: 980, to: 1020, ramp: 12, halfWidth: 5 };
  r.near("periodic: s = 5 is inside a section 980..1020 of a 1000 m loop", halfWidthAt(base, [wrap], 5, L), 5);
  r.near("periodic: s = 960 is before it", halfWidthAt(base, [wrap], 960, L), base);

  r.eq("no widths: control points carry no halfWidth (old maps unchanged)", buildRoad(LOOP).some((p) => p.halfWidth !== undefined), false);
  const spec: RoadSpec = { ...LOOP, halfWidth: base, widths: [{ from: 50, to: 150, ramp: 24, halfWidth: 4 }] };
  r.eq("valid spec has no problems", widthProblems(spec), []);
  const pts = buildRoad(spec);
  r.ok("every control point has a halfWidth", pts.every((p) => p.halfWidth !== undefined));
  r.ok("the narrow section reaches 4 m", pts.some((p) => p.halfWidth === 4));
  r.ok("a point sits at the taper midpoint (38 m: 5.5 m)", pts.some((p) => p.halfWidth === 5.5));
  // the spline reproduces the section: frames inside it are 4 m, frames far away 7 m
  const sp = new TrackSpline(pts, base);
  r.near("spline: inside the section", sp.frame(100).hw, 4, 0.02);
  r.near("spline: far from it", sp.frame(roadLength(LOOP.segments) / 2 + 100).hw, base, 0.02);

  r.eq(
    "steep taper is reported",
    widthProblems({ ...LOOP, halfWidth: base, widths: [{ from: 50, to: 150, ramp: 5, halfWidth: 4 }] }).length,
    1,
  );
  r.eq(
    "overlapping sections are reported",
    widthProblems({
      ...LOOP,
      halfWidth: base,
      widths: [
        { from: 50, to: 150, ramp: 20, halfWidth: 9 },
        { from: 180, to: 250, ramp: 20, halfWidth: 9 },
      ],
    }).length,
    1,
  );
  r.throws("widths without a default half-width throw", () => buildRoad({ ...LOOP, widths: [{ from: 50, to: 150, ramp: 20, halfWidth: 9 }] }), "halfWidth");
  r.ok("taper rule constant is 1:6", WIDTH_TAPER === 6);
}

function itemRows(r: UnitRecorder): void {
  const row = expandItemRows([{ distance: 100, count: 3 }], 3.2);
  r.eq("3 boxes, centred, left to right", row.map((p) => p.lateral), [-3.2, 0, 3.2]);
  r.eq("all at the row distance", row.map((p) => p.distance), [100, 100, 100]);
  r.eq(
    "even count with spacing and lateral",
    expandItemRows([{ distance: 5, count: 2, spacing: 4, lateral: 1 }], 3.2).map((p) => p.lateral),
    [-1, 3],
  );
  const all = allPickupPlacements({ pickups: [{ distance: 1, lateral: 0 }], itemRows: [{ distance: 9, count: 2 }] }, 3);
  r.eq("singles first, then rows", all.map((p) => p.distance), [1, 9, 9]);
  r.eq("no rows: just the singles", allPickupPlacements({ pickups: [{ distance: 1, lateral: 2 }] }, 3).length, 1);
}

/** Every placement must keep this much road outside it (a box or a pad half-width, a car half-width). */
const EDGE_ROOM = 1;

function placementsOnRoad(r: UnitRecorder, map: MapDefinition): void {
  const sp = new TrackSpline(map.controlPoints, map.halfWidth);
  const check = (what: string, distance: number, lateral: number): void => {
    const hw = sp.frame(distance).hw;
    r.ok(`${map.id}: ${what} at ${distance.toFixed(0)} m, lateral ${lateral.toFixed(1)} inside ${hw.toFixed(1)} - ${EDGE_ROOM}`, Math.abs(lateral) <= hw - EDGE_ROOM + 1e-6);
  };
  const g = TUNING.race.grid;
  for (let row = 0; row < 4; row++) {
    for (const side of [-1, 1]) {
      const d = map.spawn.distance - row * g.rowSpacing - (side > 0 ? g.stagger : 0);
      check(`grid row ${row}`, d, map.spawn.lateral + side * g.lateralOffset);
    }
  }
  allPickupPlacements(map, TUNING.pickup.rowSpacing).forEach((p, i) => check(`box ${i}`, p.distance, p.lateral));
  map.boostPads.forEach((p, i) => check(`boost pad ${i}`, p.distance, p.lateral));
  map.dummies.forEach((p, i) => check(`dummy ${i}`, p.distance, p.lateral));
  (map.ramps ?? []).forEach((p, i) => {
    check(`ramp ${i} left edge`, p.distance, p.lateral - p.width / 2 - EDGE_ROOM);
    check(`ramp ${i} right edge`, p.distance, p.lateral + p.width / 2 + EDGE_ROOM);
  });
  for (const range of Array.isArray(map.barriers) ? map.barriers : []) {
    r.ok(`${map.id}: barrier range ${range.from}..${range.to} within the lap`, range.from >= 0 && range.to <= sp.length && range.from <= range.to);
  }
}

export function mapSuites(): UnitSuite[] {
  return [
    { name: "unit: road DSL widths", run: roadDslWidths },
    { name: "unit: item rows", run: itemRows },
    { name: "unit: map placements on the road", run: (r) => ALL_MAPS.forEach((m) => placementsOnRoad(r, m)) },
  ];
}
