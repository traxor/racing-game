// unit: map data checks (docs/PLAN-v3-maps.md): road DSL width sections, item row expansion, and that every map's
// placements (grid, boxes, pads, dummies, ramps) lie on the road with room to spare; jump ramps (WP3): flight maths,
// air box speed bands per class, landing zones clear and straight, ramp tops in heightAt and the colliders.
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { PhysicsRaycastResult } from "@babylonjs/core/Physics/physicsRaycastResult";
import { Scene } from "@babylonjs/core/scene";
import { TUNING } from "../config/tuning";
import { initPhysics } from "../core/Physics";
import { resolveDebugMode } from "../app/debugMode";
import { FEATURE_PREVIEW, featureVisible } from "../app/featurePreview";
import { ALL_MAPS, ARENA_MAPS, DEFAULT_MAP_ID, DEV_MAPS, MAPS, ROAD_SPECS, isDevMap, menuMaps } from "../maps";
import { buildRoad, halfWidthAt, roadLength, WIDTH_TAPER, widthProblems } from "../maps/roadDsl";
import type { RoadSpec } from "../maps/roadDsl";
import type { MapDefinition, RampSpec } from "../maps/types";
import { CollisionGroup } from "../types";
import {
  FORK_CLEAR_M,
  gateCrossing,
  generateCheckpoints,
  openSkyGates,
  rampFlightZones,
  shiftOutOfZones,
} from "../track/Checkpoints";
import { allPickupPlacements, expandItemRows } from "../track/placements";
import {
  airBoxPlacement,
  airBoxSpeedBand,
  airTriggerHalf,
  boxCentreLift,
  inGapAlong,
  inRampGap,
  carCentreHeight,
  carRestHeight,
  landingZone,
  RAMP_FAST_FACTOR,
  rampAngle,
  rampExtent,
  rampFlight,
  rampFrameOf,
  rampGap,
  rampLocalToWorld,
  rampProfile,
  rampTopHeight,
} from "../track/rampFlight";
import { Track } from "../track/Track";
import { placementHeight } from "../track/roadLevel";
import { waterDepthAt } from "../vehicle/Car";
import { CAR_CLASSES, resolveCarSpec } from "../vehicle/CarClass";
import { restHeightOf } from "../vehicle/restPose";
import { findTaperMarks, packTaperMarks } from "../track/taperMarks";
import { TrackSpline } from "../track/TrackSpline";
import type { UnitContext, UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

/** A 400 m x 200 m rounded rectangle (closes exactly). */
const LOOP: RoadSpec = {
  segments: [{ straight: 300 }, { turn: 180, radius: 50 }, { straight: 300 }, { turn: 180, radius: 50 }],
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

  r.eq(
    "no widths: control points carry no halfWidth (old maps unchanged)",
    buildRoad(LOOP).some((p) => p.halfWidth !== undefined),
    false,
  );
  const spec: RoadSpec = { ...LOOP, halfWidth: base, widths: [{ from: 50, to: 150, ramp: 24, halfWidth: 4 }] };
  r.eq("valid spec has no problems", widthProblems(spec), []);
  const pts = buildRoad(spec);
  r.ok(
    "every control point has a halfWidth",
    pts.every((p) => p.halfWidth !== undefined),
  );
  r.ok(
    "the narrow section reaches 4 m",
    pts.some((p) => p.halfWidth === 4),
  );
  r.ok(
    "a point sits at the taper midpoint (38 m: 5.5 m)",
    pts.some((p) => p.halfWidth === 5.5),
  );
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
  r.throws(
    "widths without a default half-width throw",
    () => buildRoad({ ...LOOP, widths: [{ from: 50, to: 150, ramp: 20, halfWidth: 9 }] }),
    "halfWidth",
  );
  r.ok("taper rule constant is 1:6", WIDTH_TAPER === 6);
}

function itemRows(r: UnitRecorder): void {
  const row = expandItemRows([{ distance: 100, count: 3 }], 3.2);
  r.eq(
    "3 boxes, centred, left to right",
    row.map((p) => p.lateral),
    [-3.2, 0, 3.2],
  );
  r.eq(
    "all at the row distance",
    row.map((p) => p.distance),
    [100, 100, 100],
  );
  r.eq(
    "even count with spacing and lateral",
    expandItemRows([{ distance: 5, count: 2, spacing: 4, lateral: 1 }], 3.2).map((p) => p.lateral),
    [-1, 3],
  );
  const all = allPickupPlacements({ pickups: [{ distance: 1, lateral: 0 }], itemRows: [{ distance: 9, count: 2 }] }, 3);
  r.eq(
    "singles first, then rows",
    all.map((p) => p.distance),
    [1, 9, 9],
  );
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
  const curved = new TrackSpline(
    buildRoad({ ...LOOP, halfWidth: 7, widths: [{ from: 340, to: 400, ramp: 18, halfWidth: 4 }] }),
    7,
  );
  const c = findTaperMarks(curved);
  r.ok(
    "curved taper: |curvature| ~ 1/50",
    c.length === 2 && c.every((m) => Math.abs(Math.abs(m.curvature) - 0.02) < 0.004),
  );
  r.eq(
    "packed: 12 floats per mark, zero padded",
    Array.from(packTaperMarks(marks).slice(12, 16)).map((v) => Math.round(v * 100)),
    [
      Math.round(marks[1]!.x * 100),
      Math.round(marks[1]!.z * 100),
      Math.round(marks[1]!.tx * 100),
      Math.round(marks[1]!.tz * 100),
    ],
  );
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
    if (spec.widths?.length && map)
      r.eq(`${id}: spec default half-width = map halfWidth`, spec.halfWidth, map.halfWidth);
  }
}

/** Every placement must keep this much road outside it (a box or a pad half-width, a car half-width). */
const EDGE_ROOM = 1;

/** A place that lies in one of the map's open areas (BoundarySpec.areas: the tutorial playground), EDGE_ROOM inside it. */
function inOpenArea(map: MapDefinition, sp: TrackSpline, distance: number, lateral: number): boolean {
  const areas = map.boundary.areas;
  if (!areas) return false;
  const f = sp.frame(distance);
  const x = f.x + Math.cos(f.heading) * lateral;
  const z = f.z - Math.sin(f.heading) * lateral;
  return areas.some(
    (a) => x >= a.minX + EDGE_ROOM && x <= a.maxX - EDGE_ROOM && z >= a.minZ + EDGE_ROOM && z <= a.maxZ - EDGE_ROOM,
  );
}

function placementsOnRoad(r: UnitRecorder, map: MapDefinition): void {
  const sp = new TrackSpline(map.controlPoints, map.halfWidth);
  const check = (what: string, distance: number, lateral: number): void => {
    const hw = sp.frame(distance).hw;
    if (inOpenArea(map, sp, distance, lateral)) {
      r.ok(`${map.id}: ${what} at ${distance.toFixed(0)} m, lateral ${lateral.toFixed(1)} in an open area`, true);
      return;
    }
    r.ok(
      `${map.id}: ${what} at ${distance.toFixed(0)} m, lateral ${lateral.toFixed(1)} inside ${hw.toFixed(1)} - ${EDGE_ROOM}`,
      Math.abs(lateral) <= hw - EDGE_ROOM + 1e-6,
    );
  };
  const g = TUNING.race.grid;
  for (let row = 0; row < 4; row++) {
    for (const side of [-1, 1]) {
      const d = map.spawn.distance - row * g.rowSpacing - (side > 0 ? g.stagger : 0);
      check(`grid row ${row}`, d, map.spawn.lateral + side * g.lateralOffset);
    }
  }
  allPickupPlacements(map, TUNING.pickup.rowSpacing, gradeAt(sp)).forEach((p, i) =>
    check(`box ${i}`, p.distance, p.lateral),
  );
  map.boostPads.forEach((p, i) => check(`boost pad ${i}`, p.distance, p.lateral));
  map.dummies.forEach((p, i) => check(`dummy ${i}`, p.distance, p.lateral));
  // a ramp keeps EDGE_ROOM of road outside both side edges over its whole length; air boxes are in the boxes above
  (map.ramps ?? []).forEach((p, i) => {
    const [a0, a1] = rampExtent(p);
    for (const a of [a0, (a0 + a1) / 2, 0, a1]) {
      check(`ramp ${i} left edge`, p.distance + a, p.lateral - p.width / 2);
      check(`ramp ${i} right edge`, p.distance + a, p.lateral + p.width / 2);
    }
  });
  for (const range of Array.isArray(map.barriers) ? map.barriers : []) {
    r.ok(
      `${map.id}: barrier range ${range.from}..${range.to} within the lap`,
      range.from >= 0 && range.to <= sp.length && range.from <= range.to,
    );
  }
}

/** Weapons v7 repair kits: placed by hand, sparse and off every other pickup. */
const KIT_MIN_GAP_M = 300;
const KIT_MIN_BOX_M = 25;
const KIT_MIN_PAD_M = 20;

function repairKitSpacing(r: UnitRecorder, map: MapDefinition): void {
  if (map.arena) return; // lap spacing: an arena's kits are spaced in metres by `unit: scrapyard`
  const kits = map.repairKits ?? [];
  const sp = new TrackSpline(map.controlPoints, map.halfWidth);
  const L = sp.length;
  const boxes = allPickupPlacements(map, TUNING.pickup.rowSpacing, gradeAt(sp));
  const air = (map.ramps ?? []).filter((x) => x.airBox).length;
  const ground = boxes.slice(0, boxes.length - air); // air boxes hang over ramps: the flight zone check covers them
  const wrapGap = (a: number, b: number): number => {
    const d = Math.abs(a - b) % L;
    return Math.min(d, L - d);
  };
  const zones = rampFlightZones(sp, map.ramps ?? []);
  kits.forEach((k, i) => {
    const tag = `${map.id} kit ${i} at ${k.distance.toFixed(0)} m`;
    const hw = sp.frame(k.distance).hw;
    r.ok(
      `${tag}: inside the road with room (|${k.lateral}| <= ${hw.toFixed(1)} - ${EDGE_ROOM})`,
      Math.abs(k.lateral) <= hw - EDGE_ROOM + 1e-6 || inOpenArea(map, sp, k.distance, k.lateral),
    );
    for (let j = i + 1; j < kits.length; j++) {
      const g = wrapGap(k.distance, kits[j]!.distance);
      r.ok(
        `${tag}: >= ${KIT_MIN_GAP_M} m of track to kit ${j}`,
        g >= KIT_MIN_GAP_M,
        `${g.toFixed(0)} m`,
        `>= ${KIT_MIN_GAP_M}`,
      );
    }
    // distance in metres: along the road, and across it (a box on the other side of the road is not "at" the kit)
    let nearest = Infinity;
    for (const b of ground)
      nearest = Math.min(nearest, Math.hypot(wrapGap(k.distance, b.distance), k.lateral - b.lateral));
    r.ok(
      `${tag}: >= ${KIT_MIN_BOX_M} m from every item box`,
      nearest >= KIT_MIN_BOX_M,
      `${nearest.toFixed(1)} m`,
      `>= ${KIT_MIN_BOX_M}`,
    );
    let padNear = Infinity;
    for (const p of map.boostPads) padNear = Math.min(padNear, wrapGap(k.distance, p.distance));
    r.ok(
      `${tag}: >= ${KIT_MIN_PAD_M} m from every boost pad`,
      padNear >= KIT_MIN_PAD_M,
      `${padNear.toFixed(1)} m`,
      `>= ${KIT_MIN_PAD_M}`,
    );
    const inZone = zones.some(([from, to]) => inRange(k.distance, from, to, L));
    r.ok(`${tag}: outside every ramp flight zone`, !inZone);
  });
}

// ------------------------------------------------------------------ jump ramps (WP3)

const DEG = Math.PI / 180;
const kmh = (v: number): string => (v * 3.6).toFixed(0);

/** The road's downhill grade at arc distance d (as Track passes it to the air box placement). */
const gradeAt =
  (sp: TrackSpline) =>
  (d: number): number => {
    const f = sp.frame(d);
    return -f.ty / Math.max(1e-6, Math.hypot(f.tx, f.tz));
  };

function rampMaths(r: UnitRecorder): void {
  const g = 14;
  const v = 30;
  const th = 10 * DEG;
  const f = rampFlight(v, th, { g });
  r.near("apex time = v sin / g", f.apexTime, (v * Math.sin(th)) / g, 1e-9);
  r.near("apex distance = v^2 sin 2th / 2g", f.apexDistance, (v * v * Math.sin(2 * th)) / (2 * g), 1e-9);
  r.near("apex rise = (v sin)^2 / 2g", f.apexRise, (v * Math.sin(th)) ** 2 / (2 * g), 1e-9);
  r.near("landing on the lip plane = v^2 sin 2th / g", f.landingDistance, (v * v * Math.sin(2 * th)) / g, 1e-9);
  r.near("symmetric parabola: landing = 2 x apex", f.landingDistance, 2 * f.apexDistance, 1e-9);
  const drop = rampFlight(v, th, { g, drop: 1.2 });
  const vx = v * Math.cos(th);
  const vy = v * Math.sin(th);
  r.near(
    "landing with a drop: closed form",
    drop.landingDistance,
    (vx * (vy + Math.sqrt(vy * vy + 2 * g * 1.2))) / g,
    1e-9,
  );
  const down = rampFlight(v, th, { g, drop: 1.2, downGrade: 0.05 });
  const up = rampFlight(v, th, { g, drop: 1.2, downGrade: -0.05 });
  r.ok(
    "downhill lands further than flat",
    down.landingDistance > drop.landingDistance,
    down.landingDistance.toFixed(2),
    `> ${drop.landingDistance.toFixed(2)}`,
  );
  r.ok(
    "uphill lands shorter than flat",
    up.landingDistance < drop.landingDistance,
    up.landingDistance.toFixed(2),
    `< ${drop.landingDistance.toFixed(2)}`,
  );
  r.ok("downhill: lower, earlier apex", down.apexRise < drop.apexRise && down.apexDistance < drop.apexDistance);
  r.near("ramp angle = atan(height / length)", rampAngle({ height: 1, length: 6 }), Math.atan(1 / 6), 1e-12);

  const kicker: RampSpec = { distance: 100, lateral: 0, width: 4, length: 6, height: 1, kind: "kicker" };
  const table: RampSpec = { distance: 100, lateral: 0, width: 4, length: 6, height: 1, kind: "table", top: 8 };
  r.eq("kicker extent", rampExtent(kicker), [-6, 0]);
  r.eq("table extent", rampExtent(table), [-6, 14]);
  r.near("kicker top at the lip = height", rampProfile(kicker, 0)!, 1, 1e-12);
  r.ok("kicker front edge just under the road", rampProfile(kicker, -6)! < 0 && rampProfile(kicker, -6)! > -0.05);
  r.ok("nothing past the kicker lip", rampProfile(kicker, 0.01) === null && rampProfile(kicker, -6.01) === null);
  r.near("table flat top", rampProfile(table, 4)!, 1, 1e-12);
  r.ok("table down slope", rampProfile(table, 11)! < 1 && rampProfile(table, 11)! > 0);
  const kz = landingZone(kicker);
  const kf = landingZone(kicker, TUNING.ramps.designSpeed * RAMP_FAST_FACTOR);
  r.ok(
    "landing zone starts at the lip and grows with speed",
    kz[0] === 100 && kf[1] > kz[1] && kz[1] > 110,
    `${kz.join("..")} / ${kf.join("..")}`,
  );
  r.ok("table zone covers its down slope and the margin", landingZone(table)[1] >= 100 + 14 + 5);

  // a flat frame heading +z at the origin: rampTopHeight = profile, null off the footprint
  const fr = rampFrameOf(kicker, { x: 0, y: 2, z: 0, tx: 0, ty: 0, tz: 1, rx: 1, ry: 0, rz: 0, ux: 0, uy: 1, uz: 0 });
  r.near("top height mid-ramp (flat frame)", rampTopHeight(fr, 1, -3)!, 2 + rampProfile(kicker, -3)!, 1e-9);
  r.ok("off the side: null", rampTopHeight(fr, 2.1, -3) === null);
  r.ok("past the lip: null", rampTopHeight(fr, 0, 0.1) === null);
  // tilted (5% downhill) frame: the analytic top matches the local-to-world point
  const n = Math.hypot(1, 0.05);
  const tilt = rampFrameOf(kicker, {
    x: 10,
    y: 0,
    z: 5,
    tx: 0,
    ty: -0.05 / n,
    tz: 1 / n,
    rx: 1,
    ry: 0,
    rz: 0,
    ux: 0,
    uy: 1 / n,
    uz: 0.05 / n,
  });
  const w = rampLocalToWorld(tilt, -2.5, 0.7, rampProfile(kicker, -2.5)!);
  r.near("top height on a tilted frame", rampTopHeight(tilt, w[0], w[2])!, w[1], 1e-6);
  r.ok("frame grade: 5% downhill", Math.abs(tilt.downGrade - 0.05) < 1e-9);

  // gates out of flight zones
  r.eq("gate inside a zone moves past its end", shiftOutOfZones(170, [[140, 190]], 1000), 193);
  r.eq("gate near the run-up moves before it", shiftOutOfZones(145, [[140, 190]], 1000), 137);
  r.eq("gate outside stays", shiftOutOfZones(300, [[140, 190]], 1000), 300);
  r.eq("zone across the start line wraps", shiftOutOfZones(5, [[980, 1030]], 1000), 33);

  for (const id of CAR_CLASSES) {
    const spec = resolveCarSpec(id);
    r.near(`${id}: carRestHeight = restHeightOf`, carRestHeight(spec), restHeightOf(spec), 1e-9);
  }
  const box = airBoxPlacement({ ...kicker, airBox: true });
  r.ok(
    "air box past the lip, raised",
    box.distance > 100 && box.height >= TUNING.ramps.airBoxMinHeight,
    `${box.distance.toFixed(1)} m, h ${box.height.toFixed(2)}`,
  );
}

/** Every class's take-off speed band through each air box (as Track places it) contains the design speed +-8%. */
function airBoxBands(r: UnitRecorder): void {
  const V = TUNING.ramps.designSpeed;
  const ref: RampSpec = { distance: 100, lateral: 0, width: 4.5, length: 7, height: 1.2, kind: "kicker", airBox: true };
  const cases: { name: string; spec: RampSpec; sp: TrackSpline | null }[] = [
    { name: "reference kicker (flat)", spec: ref, sp: null },
  ];
  for (const map of ALL_MAPS) {
    const sp = new TrackSpline(map.controlPoints, map.halfWidth);
    (map.ramps ?? []).forEach((spec, i) => {
      if (spec.airBox) cases.push({ name: `${map.id} ramp ${i}`, spec, sp });
    });
  }
  for (const c of cases) {
    const grade = c.sp ? gradeAt(c.sp)(c.spec.distance) : 0;
    const box = airBoxPlacement(c.spec, { downGrade: grade });
    // the box centre above the lip's road point, from the real road heights where there is one
    const rise = c.sp ? c.sp.frame(box.distance).y - c.sp.frame(c.spec.distance).y : 0;
    const centre = rise + box.height + boxCentreLift();
    for (const id of CAR_CLASSES) {
      const spec = resolveCarSpec(id);
      const band = airBoxSpeedBand(
        c.spec,
        { distance: box.distance - c.spec.distance, centreHeight: centre },
        airTriggerHalf(),
        { centreHeight: carCentreHeight(spec), halfHeight: spec.height / 2, halfLength: spec.length / 2 },
        { downGrade: grade },
      );
      const ok = band !== null && band[0] <= V * 0.92 && band[1] >= V * 1.08;
      r.ok(
        `${c.name}, ${id}: take-off band through the air box contains ${kmh(V)} km/h +-8%`,
        ok,
        band ? `${kmh(band[0])}..${kmh(band[1])} km/h` : "misses",
        `<= ${kmh(V * 0.92)} .. >= ${kmh(V * 1.08)}`,
      );
    }
  }
}

/** Lap-wrapped: does arc distance d lie in [from, to] (not wrapped)? */
const inRange = (d: number, from: number, to: number, L: number): boolean => (((d - from) % L) + L) % L <= to - from;

/** The gate height window: a car thrown over an open-sky gate still passes it; under another road level it does not. */
function gateHeights(r: UnitRecorder): void {
  const W = TUNING.race.checkpoints.heightWindow;
  const gate = { index: 1, distance: 0, x: 0, y: 10, z: 0, heading: 0, halfSpan: 15 };
  const cross = (y: number, above?: number): number =>
    gateCrossing({ x: 0, y, z: -1 }, { x: 0, y, z: 1 }, above === undefined ? gate : { ...gate, above });
  r.eq("plain gate: a car on the road passes", cross(10.5), 1);
  r.eq("plain gate: 1 m past the window above: missed (another deck)", cross(10 + W + 1), 0);
  r.eq("open-sky gate: a car blown 6 m up still passes", cross(16, TUNING.race.checkpoints.openSkyAbove), 1);
  r.eq("open-sky gate: below the window is still missed", cross(10 - W - 1, TUNING.race.checkpoints.openSkyAbove), 0);
  // Skyline Loop: the feeder street runs under its own expressway; a gate there stays plain, most others are open sky
  const map = ALL_MAPS.find((m) => m.id === "skyline-loop")!;
  const sp = new TrackSpline(map.controlPoints, map.halfWidth);
  const gates = generateCheckpoints(sp, map);
  openSkyGates(gates, [sp]);
  const open = gates.filter((g) => g.above !== undefined).length;
  r.ok("skyline-loop: most gates are open sky", open >= gates.length / 2, `${open} of ${gates.length}`, ">= half");
  const flat = ALL_MAPS.find((m) => m.id === "test-oval")!;
  const sp2 = new TrackSpline(flat.controlPoints, flat.halfWidth);
  const g2 = generateCheckpoints(sp2, flat);
  openSkyGates(g2, [sp2]);
  r.ok(
    "test-oval: every gate but the line is open sky",
    g2.every((g) => g.index === 0 || g.above !== undefined),
  );
  r.ok("test-oval: the line stays plain", g2[0]!.above === undefined);
}

/** Per map with route branches and generated gates: no gate within FORK_CLEAR_M of a fork or a merge (the roads part there). */
function gatesOffForks(r: UnitRecorder, map: MapDefinition): void {
  if (!map.branches?.length || map.checkpoints?.length) return;
  const sp = new TrackSpline(map.controlPoints, map.halfWidth);
  const near: string[] = [];
  for (const g of generateCheckpoints(sp, map))
    for (const b of map.branches)
      for (const d of [b.from, b.to])
        if (g.index > 0 && Math.abs(g.distance - d) < FORK_CLEAR_M)
          near.push(`gate ${g.index} at ${g.distance.toFixed(0)}`);
  r.eq(`${map.id}: gates at least ${FORK_CLEAR_M} m from a fork / merge`, near, []);
}

/** Per map with ramps: flight zones clear (gates, pads, boxes, other ramps), straight, flat or downhill. */
function rampZones(r: UnitRecorder, map: MapDefinition): void {
  const ramps = map.ramps ?? [];
  if (ramps.length === 0 || map.arena) return; // an arena's ramps stand on an open floor, not a lap: `unit: scrapyard` clears their flight zones
  const sp = new TrackSpline(map.controlPoints, map.halfWidth);
  const L = sp.length;
  const gates = generateCheckpoints(sp, map);
  const boxes = allPickupPlacements(map, TUNING.pickup.rowSpacing, gradeAt(sp));
  // air boxes come last, one per ramp with airBox, in ramp order: box index -> its ramp
  const airOf = new Map<number, number>();
  let next = boxes.length - ramps.filter((x) => x.airBox).length;
  ramps.forEach((x, i) => {
    if (x.airBox) airOf.set(next++, i);
  });
  const zones = rampFlightZones(sp, ramps);
  ramps.forEach((spec, i) => {
    const tag = `${map.id} ramp ${i} (${spec.kind} at ${spec.distance.toFixed(0)} m)`;
    const [from, to] = zones[i]!;
    const hits: string[] = [];
    gates.forEach((g) => {
      if (inRange(g.distance, from, to, L)) hits.push(`gate ${g.index} at ${g.distance.toFixed(0)}`);
    });
    map.boostPads.forEach((p, k) => {
      if (inRange(p.distance, from, to, L)) hits.push(`pad ${k}`);
    });
    boxes.forEach((p, k) => {
      if (airOf.get(k) === i) return;
      if (inRange(p.distance, from, to, L)) hits.push(`box ${k} at ${p.distance.toFixed(0)}`);
    });
    ramps.forEach((o, k) => {
      if (k === i) return;
      const [e0, e1] = rampExtent(o);
      if (inRange(o.distance + e0, from, to, L) || inRange(from, o.distance + e0, o.distance + e1, L))
        hits.push(`ramp ${k}`);
    });
    r.eq(`${tag}: flight zone ${from.toFixed(0)}..${to.toFixed(0)} m clear of gates, pads, boxes, ramps`, hits, []);
    // straight: radius > 400 m over the whole zone
    let maxK = 0;
    for (let d = from; d <= to; d += sp.ds)
      maxK = Math.max(maxK, Math.abs(sp.curvature[sp.wrap(Math.round(d / sp.ds))]!));
    r.ok(
      `${tag}: flight zone straight (radius > 400 m)`,
      maxK < 1 / 400,
      maxK > 0 ? `radius ${(1 / maxK).toFixed(0)} m` : "straight",
      "> 400 m",
    );
    // flat or downhill: kicker: the road never rises over 0.3 m above the lip's road height over the landing zone;
    // table (a hop on any straight): never 0.3 m above the line through the lip at the lip's grade
    const lip = sp.frame(spec.distance);
    const grade = gradeAt(sp)(spec.distance);
    let rise = -Infinity;
    for (let d = spec.distance; d <= to; d += sp.ds) {
      const y = sp.frame(d).y;
      const ref = spec.kind === "table" ? lip.y - grade * (d - spec.distance) : lip.y;
      rise = Math.max(rise, y - ref);
    }
    r.ok(
      `${tag}: landing zone flat or downhill (${spec.kind === "table" ? "vs the lip grade" : "vs the lip height"})`,
      rise <= 0.3,
      `${rise.toFixed(2)} m`,
      "<= 0.3 m",
    );
    if (spec.kind === "kicker") {
      // the low-curvature stretch around the zone is at least 120 m
      const low = (d: number): boolean => Math.abs(sp.curvature[sp.wrap(Math.round(d / sp.ds))]!) < 1 / 400;
      let a = from;
      while (a - from > -L && low(a - sp.ds)) a -= sp.ds;
      let b = to;
      while (b - to < L && low(b + sp.ds)) b += sp.ds;
      r.ok(`${tag}: kicker straight >= 120 m`, b - a >= 120, `${(b - a).toFixed(0)} m`, ">= 120 m");
    }
  });
}

/** Track.heightAt over each ramp equals the analytic top (and the road just off it), and a Havok ray down onto the
 *  ramp collider hits the same height. */
async function rampHeights(r: UnitRecorder, ctx: UnitContext): Promise<void> {
  for (const map of ALL_MAPS) {
    if (!map.ramps?.length) continue;
    const scene = new Scene(ctx.engine);
    try {
      await initPhysics(scene, ctx.wasmBinary);
      const track = new Track(scene, map, { lite: true });
      const pe = scene.getPhysicsEngine() as unknown as {
        raycastToRef(from: Vector3, to: Vector3, result: PhysicsRaycastResult, query?: { collideWith?: number }): void;
      };
      const ray = new PhysicsRaycastResult();
      const rayY = (x: number, y: number, z: number): number => {
        pe.raycastToRef(new Vector3(x, y + 6, z), new Vector3(x, y - 6, z), ray, {
          collideWith: CollisionGroup.GROUND,
        });
        return ray.hasHit ? ray.hitPointWorld.y : NaN;
      };
      r.eq(`${map.id}: one frame per ramp`, track.rampFrames.length, map.ramps.length);
      track.rampFrames.forEach((fr, i) => {
        const spec = fr.spec;
        track.setRampActive(i, true); // a `whileJump` kicker is checked as it stands while its jump is on
        const [a0, a1] = rampExtent(spec);
        let topErr = 0;
        let rayErr = 0;
        let offErr = 0;
        for (let k = 1; k < 12; k++) {
          const a = a0 + ((a1 - a0) * k) / 12;
          for (const l of [-spec.width / 2 + 0.15, 0, spec.width / 2 - 0.15]) {
            const p = rampLocalToWorld(fr, a, l, rampProfile(spec, a)!);
            if (p[1] < track.heightAt(p[0], p[2]) - 0.05) continue; // front edge under the road
            topErr = Math.max(topErr, Math.abs(track.heightAt(p[0], p[2]) - p[1]));
            rayErr = Math.max(rayErr, Math.abs(rayY(p[0], p[1], p[2]) - p[1]));
          }
          for (const side of [-1, 1]) {
            const q = rampLocalToWorld(fr, a, side * (spec.width / 2 + 0.6), 0);
            offErr = Math.max(offErr, Math.abs(track.heightAt(q[0], q[2]) - q[1]));
          }
        }
        const tag = `${map.id} ramp ${i}`;
        r.ok(`${tag}: heightAt on the top = analytic top`, topErr < 0.01, `${(topErr * 100).toFixed(2)} cm`, "< 1 cm");
        r.ok(
          `${tag}: ray onto the collider = analytic top`,
          rayErr < 0.02,
          Number.isNaN(rayErr) ? "no hit" : `${(rayErr * 100).toFixed(2)} cm`,
          "< 2 cm",
        );
        // an arena's floor lies 6 cm under the road frame the ramps are placed in (as the terrain does under a road): a 7 cm limit there
        const offMax = map.arena ? 0.07 : 0.03;
        r.ok(
          `${tag}: heightAt just off the side = road`,
          offErr < offMax,
          `${(offErr * 100).toFixed(2)} cm`,
          `< ${offMax * 100} cm`,
        );
        const lipTop = rampLocalToWorld(fr, -0.05, 0, rampProfile(spec, -0.05)!);
        r.near(`${tag}: rampTopHeight at the lip`, rampTopHeight(fr, lipTop[0], lipTop[2])!, lipTop[1], 1e-6);
        const gap = rampGap(spec);
        if (gap) {
          // drawbridge: no deck (heightAt, road collider) beyond the inner edge over the gap; the deck half is road
          let gapTop = -Infinity;
          let gapRay = -Infinity;
          let deckErr = 0;
          for (let a = 0.5; a < gap.to - gap.from - 0.5; a += 1) {
            for (const off of [0.6, 2, 4, 7]) {
              const q = rampLocalToWorld(fr, a, gap.inner + gap.side * off - spec.lateral, 0);
              gapTop = Math.max(gapTop, track.heightAt(q[0], q[2]) - q[1]);
              const y = rayY(q[0], q[1], q[2]);
              if (!Number.isNaN(y)) gapTop = Math.max(gapTop, y - q[1]);
              gapRay = Math.max(gapRay, Number.isNaN(y) ? -Infinity : y - q[1]);
            }
            const p = rampLocalToWorld(fr, a, gap.inner - gap.side * 1.5 - spec.lateral, 0);
            deckErr = Math.max(
              deckErr,
              Math.abs(track.heightAt(p[0], p[2]) - p[1]),
              Math.abs(rayY(p[0], p[1], p[2]) - p[1]),
            );
          }
          r.ok(
            `${tag}: gap: heightAt and the ground ray are >= 1 m under the road`,
            gapTop < -1,
            `${gapTop.toFixed(2)} m (ray ${gapRay.toFixed(2)})`,
            "< -1 m",
          );
          r.ok(
            `${tag}: gap: the deck half is road (heightAt, ray)`,
            deckErr < 0.03,
            `${(deckErr * 100).toFixed(2)} cm`,
            "< 3 cm",
          );
          r.ok(
            `${tag}: gap: track.inGap agrees`,
            track.inGap(gap.from + 5, gap.inner + gap.side) && !track.inGap(gap.from + 5, gap.inner - gap.side),
          );
        }
      });
      track.dispose();
    } finally {
      scene.dispose();
    }
  }
}

/** Drawbridge deck gaps (RampSpec.gap): the pure helpers, including the lap wrap. */
function rampGaps(r: UnitRecorder): void {
  const leaf: RampSpec = { distance: 100, lateral: -5, width: 8, length: 8, height: 1.4, kind: "kicker", gap: 18 };
  r.eq("no gap: null", rampGap({ ...leaf, gap: undefined }), null);
  r.eq("gap 0: null", rampGap({ ...leaf, gap: 0 }), null);
  r.eq("a table never has a gap", rampGap({ ...leaf, kind: "table" }), null);
  const g = rampGap(leaf)!;
  r.eq("left leaf: side, inner edge, lip .. lip + gap", [g.side, g.inner, g.from, g.to], [-1, -1, 100, 118]);
  const gr = rampGap({ ...leaf, lateral: 4, width: 6 })!;
  r.eq("right leaf: side +1, inner edge = lateral - width / 2", [gr.side, gr.inner], [1, 1]);
  const L = 1000;
  r.ok("on the leaf's line just past the lip: in the gap", inRampGap(g, 100.01, -5, L));
  r.ok("at the lip itself: in the gap", inRampGap(g, 100, -5, L));
  r.ok("before the lip (on the ramp): not in the gap", !inRampGap(g, 99.9, -5, L));
  r.ok("past the far end: not in the gap", !inRampGap(g, 118, -5, L) && inRampGap(g, 117.9, -5, L));
  r.ok("deck side of the inner edge: not in the gap", !inRampGap(g, 110, -0.99, L) && !inRampGap(g, 110, 3, L));
  r.ok("just beyond the inner edge: in the gap", inRampGap(g, 110, -1.01, L));
  r.ok("right leaf: the left half is deck", !inRampGap(gr, 110, -3, L) && inRampGap(gr, 110, 3, L));
  // a gap across the start line: lip at 990, 18 m gap -> 990 .. 1008 = 990 .. 1000 and 0 .. 8
  const w = rampGap({ ...leaf, distance: 990 })!;
  r.ok("wrapped gap: before the line", inGapAlong(w, 995, L) && inRampGap(w, 999.9, -5, L));
  r.ok("wrapped gap: after the line", inGapAlong(w, 0, L) && inGapAlong(w, 7.9, L) && inRampGap(w, 3, -5, L));
  r.ok("wrapped gap: outside", !inGapAlong(w, 8, L) && !inGapAlong(w, 989.9, L) && !inGapAlong(w, 500, L));
  r.ok("unwrapped distances work too", inGapAlong(w, 1003, L) && inGapAlong(w, -5, L) && !inGapAlong(w, -11, L));
  // water depth under a car (vehicle/Car.ts waterDepthAt): water -1.5, canal bed -3.5, full-droop reach 0.8
  r.near("on the bed: water over the ground (as before)", waterDepthAt(-1.5, -3.5, -2.9, true, 0.8), 2, 1e-12);
  r.near(
    "on the bed, suspension extended: still the plain depth",
    waterDepthAt(-1.5, -3.5, -2.75, true, 0.8),
    2,
    1e-12,
  );
  r.near("on dry ground: 0", waterDepthAt(-1.5, 0, 0.6, true, 0.8), 0, 1e-12);
  r.near("airborne high over the canal: 0", waterDepthAt(-1.5, -3.5, 2.5, false, 0.8), 0, 1e-12);
  r.near(
    "grounded on a ramp lip 2 m up, canal under the centre: 0",
    waterDepthAt(-1.5, -3.5, 2.0, true, 0.8),
    0,
    1e-12,
  );
  r.near("airborne, wheels 0.5 m under the surface: 0.5", waterDepthAt(-1.5, -3.5, -1.2, false, 0.8), 0.5, 1e-12);
  r.near("airborne just over the bed: the bed counts", waterDepthAt(-1.5, -3.5, -3.0, false, 0.8), 2, 1e-12);
}

/** placementHeight (debug teleport) at every self-crossing: facing along the lower road gives the lower road, facing
 *  along the deck gives the deck (heightAt alone always gives the deck). */
async function crossoverPlacement(r: UnitRecorder, ctx: UnitContext): Promise<void> {
  for (const map of ALL_MAPS) {
    const scene = new Scene(ctx.engine);
    try {
      await initPhysics(scene, ctx.wasmBinary);
      const track = new Track(scene, map, { lite: true });
      const wp = track.waypoints;
      const n = wp.length;
      const head = (i: number): number => {
        const q = wp[(i + 1) % n]!;
        return Math.atan2(q.x - wp[i]!.x, q.z - wp[i]!.z);
      };
      // one pair per crossing: the lower waypoint closest (2D) under a deck at least 4 m above it
      let pair: [number, number] | null = null;
      let pairD = 3;
      for (let i = 0; i < n; i++)
        for (let j = 0; j < n; j++) {
          if (wp[j]!.y - wp[i]!.y < 4) continue;
          const d = Math.hypot(wp[j]!.x - wp[i]!.x, wp[j]!.z - wp[i]!.z);
          if (d < pairD) {
            pairD = d;
            pair = [i, j];
          }
        }
      if (!pair) continue;
      const [lo, hi] = pair;
      const p = wp[lo]!;
      r.near(
        `${map.id}: teleport along the lower road lands on it`,
        placementHeight(track, p.x, p.z, head(lo)),
        p.y,
        0.3,
      );
      r.near(
        `${map.id}: teleport along the deck lands on the deck`,
        placementHeight(track, p.x, p.z, head(hi)),
        track.heightAt(p.x, p.z),
        0.01,
      );
      r.ok(
        `${map.id}: heightAt there is the deck`,
        track.heightAt(p.x, p.z) - p.y > 3,
        (track.heightAt(p.x, p.z) - p.y).toFixed(2),
        "> 3",
      );
    } finally {
      scene.dispose();
    }
  }
}

function debugModeChecks(r: UnitRecorder): void {
  const d = (devBuild: boolean, urlFlag: string | null, stored: string | null) =>
    resolveDebugMode({ devBuild, urlFlag, stored });
  r.eq("debug: production default off", d(false, null, null), { debug: false, store: null });
  r.eq("debug: dev build default on", d(true, null, null), { debug: true, store: null });
  r.eq("debug: bare ?debug is on and remembered", d(false, "", null), { debug: true, store: "set" });
  r.eq("debug: ?debug=1 is on and remembered", d(false, "1", null), { debug: true, store: "set" });
  r.eq("debug: ?debug=0 is off and clears", d(false, "0", "1"), { debug: false, store: "clear" });
  r.eq("debug: ?debug=0 in a dev build previews the player view", d(true, "0", null), { debug: false, store: "clear" });
  r.eq("debug: stored value turns it on", d(false, null, "1"), { debug: true, store: null });
  r.eq("debug: unknown stored value is ignored", d(false, null, "x"), { debug: false, store: null });
  r.eq("debug: flag beats stored", d(false, "0", "1").debug, false);
}

function menuMapChecks(r: UnitRecorder): void {
  // the arena maps join the real maps for players once the arena is released (FEATURE_PREVIEW.arena false)
  r.eq(
    "menuMaps: players get the real maps",
    menuMaps(false).map((m) => m.id),
    [...MAPS, ...(FEATURE_PREVIEW.arena ? [] : ARENA_MAPS)].map((m) => m.id),
  );
  r.eq("menuMaps: twelve real maps", MAPS.length, 12);
  r.eq(
    "menuMaps: debug adds the dev maps after them",
    menuMaps(true).map((m) => m.id),
    [...MAPS, ...ARENA_MAPS, ...DEV_MAPS].map((m) => m.id),
  );
  r.ok(
    "menuMaps: no arena map for players while the arena preview is on",
    !FEATURE_PREVIEW.arena || ARENA_MAPS.every((a) => !menuMaps(false).some((m) => m.id === a.id)),
  );
  r.ok(
    "featureVisible: a preview feature shows only in debug",
    featureVisible("arena", true) &&
      featureVisible("upgrades", true) &&
      (!FEATURE_PREVIEW.arena || !featureVisible("arena", false)),
  );
  r.eq("menuMaps: the test oval is the first dev map", DEV_MAPS[0]?.id, "test-oval");
  r.ok("isDevMap: oval and city maps", isDevMap("test-oval") && isDevMap("city-test") && isDevMap("city-test-night"));
  r.ok("isDevMap: real maps and unknown ids are not", !MAPS.some((m) => isDevMap(m.id)) && !isDevMap("nope"));
  r.eq(
    "default map is Pinewood Ridge, a menu map",
    [DEFAULT_MAP_ID, MAPS.some((m) => m.id === DEFAULT_MAP_ID)],
    ["pinewood-ridge", true],
  );
}

export function mapSuites(): UnitSuite[] {
  return [
    { name: "unit: debug mode resolver", run: debugModeChecks },
    { name: "unit: menu maps and dev maps", run: menuMapChecks },
    { name: "unit: road DSL widths", run: roadDslWidths },
    { name: "unit: taper marks", run: taperMarks },
    { name: "unit: map road widths", run: mapRoadWidths },
    { name: "unit: item rows", run: itemRows },
    { name: "unit: map placements on the road", run: (r) => ALL_MAPS.forEach((m) => placementsOnRoad(r, m)) },
    {
      name: "unit: repair kit placement",
      run: (r) => {
        const counts: Record<string, number> = {
          "test-oval": 1,
          "pinewood-ridge": 2,
          "sunset-canyon": 2,
          "canal-quarter": 2,
          "skyline-loop": 2,
          "frostline-pass": 2,
          stockholm: 2,
          "iron-gorge": 2,
        };
        for (const [id, n] of Object.entries(counts))
          r.eq(`${id}: ${n} repair kit(s)`, ALL_MAPS.find((m) => m.id === id)?.repairKits?.length ?? 0, n);
        ALL_MAPS.forEach((m) => repairKitSpacing(r, m));
      },
    },
    { name: "unit: ramp flight maths", run: rampMaths },
    { name: "unit: ramp deck gaps", run: rampGaps },
    { name: "unit: ramp air box speed bands", run: airBoxBands },
    { name: "unit: ramp landing zones", run: (r) => ALL_MAPS.forEach((m) => rampZones(r, m)) },
    {
      name: "unit: generated gates keep clear of branch forks",
      run: (r) => ALL_MAPS.forEach((m) => gatesOffForks(r, m)),
    },
    { name: "unit: gate height window (open sky above, crossovers kept apart)", run: gateHeights },
    { name: "unit: ramp heights and colliders", run: rampHeights },
    { name: "unit: teleport height at road crossovers", run: crossoverPlacement },
  ];
}
