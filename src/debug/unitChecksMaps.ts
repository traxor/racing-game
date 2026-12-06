// unit: map data checks (docs/PLAN-v3-maps.md): road DSL width sections, item row expansion, and that every map's
// placements (grid, boxes, pads, dummies, ramps) lie on the road with room to spare.
import { TUNING } from "../config/tuning";
import { ALL_MAPS, ROAD_SPECS } from "../maps";
import { buildRoad, halfWidthAt, roadLength, WIDTH_TAPER, widthProblems } from "../maps/roadDsl";
import type { RoadSpec } from "../maps/roadDsl";
import type { MapDefinition } from "../maps/types";
import { allPickupPlacements, expandItemRows } from "../track/placements";
import { findTaperMarks, packTaperMarks } from "../track/taperMarks";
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

function taperMarks(r: UnitRecorder): void {
  // straight 300 along +z from the origin: narrow 4 on 50..150 (taper 26..50 and 150..174), widen 7.5 on 230..280 (3 m)
  const spec: RoadSpec = {
    ...LOOP,
    halfWidth: 7,
    widths: [
      { from: 50, to: 150, ramp: 24, halfWidth: 4 },
      { from: 230, to: 280, ramp: 6, halfWidth: 7.5 },
    ],
  };
  const sp = new TrackSpline(buildRoad(spec), 7);
  const marks = findTaperMarks(sp);
  r.eq("two marks (the 1 m widening is below the 2 m threshold)", marks.length, 2);
  const [a, b] = [...marks].sort((p, q) => p.z - q.z);
  if (!a || !b) return;
  r.near("into the narrow section: narrow end at its start (z 50)", a.z, 50, 1.5);
  r.near("  tangent points back to the wide end (-z)", a.tz, -1, 0.01);
  r.near("  length = ramp", a.length, 24, 1.5);
  r.near("  narrow half-width", a.hwNarrow, 4, 0.05);
  r.near("  wide half-width", a.hwWide, 7, 0.05);
  r.near("  straight: no curvature", a.curvature, 0, 1e-3);
  r.near("out of it: narrow end at its end (z 150), tangent +z", b.z + b.tz * 1000, 150 + 1000, 1.5);
  // on the 50 m radius turn: a taper around the arc gets the arc's curvature
  const curved = new TrackSpline(buildRoad({ ...LOOP, halfWidth: 7, widths: [{ from: 340, to: 400, ramp: 18, halfWidth: 4 }] }), 7);
  const c = findTaperMarks(curved);
  r.ok("curved taper: |curvature| ~ 1/50", c.length === 2 && c.every((m) => Math.abs(Math.abs(m.curvature) - 0.02) < 0.004));
  r.eq("packed: 12 floats per mark, zero padded", Array.from(packTaperMarks(marks).slice(12, 16)).map((v) => Math.round(v * 100)), [
    Math.round(marks[1]!.x * 100),
    Math.round(marks[1]!.z * 100),
    Math.round(marks[1]!.tx * 100),
    Math.round(marks[1]!.tz * 100),
  ]);
  r.eq("no widths: no marks", findTaperMarks(new TrackSpline(buildRoad(LOOP), 7)).length, 0);
}

/** Every map built with the DSL: width tapers within WIDTH_TAPER, no overlapping sections, and the spec's default
 *  half-width is the map's. */
function mapRoadWidths(r: UnitRecorder): void {
  r.ok("road DSL specs are registered", Object.keys(ROAD_SPECS).length > 0);
  for (const [id, spec] of Object.entries(ROAD_SPECS)) {
    const map = ALL_MAPS.find((m) => m.id === id);
    r.ok(`${id}: registered spec belongs to a map`, map !== undefined);
    r.eq(`${id}: no width problems`, widthProblems(spec), []);
    if (spec.widths?.length && map) r.eq(`${id}: spec default half-width = map halfWidth`, spec.halfWidth, map.halfWidth);
  }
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
    { name: "unit: taper marks", run: taperMarks },
    { name: "unit: map road widths", run: mapRoadWidths },
    { name: "unit: item rows", run: itemRows },
    { name: "unit: map placements on the road", run: (r) => ALL_MAPS.forEach((m) => placementsOnRoad(r, m)) },
  ];
}
