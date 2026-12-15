// Unit suites for Iron Gorge (docs/PLAN-v31-maps.md section 11): the fairness guard (no two lethal hazards within 300 m along the
// route), read from the map data, plus the timetable and the rail line. Pure: the map data only.
import { getMap } from "../maps";
import { IRON_GORGE_ROAD_SPEC, RAIL_LINE, RAIL_LINE_2 } from "../maps/ironGorge";
import { roadLength } from "../maps/roadDsl";
import type { MapDefinition } from "../maps/types";
import { TUNING } from "../config/tuning";
import { Soup, addBeam, addBox, buildSetPieceSoups } from "../scenery/setPieceGeometry";
import { setPieceExclusion, setPieceObstacles } from "../track/setPieces";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

/** The two lethal hazards of a lap are at least this far apart along the route (m, between their extents). */
export const MIN_HAZARD_GAP_M = 300;
/** Half the stretch of road a level crossing occupies, metres (its zone: the road's half width plus the pad). */
const CROSSING_HALF_M = 15;

export interface HazardSpan {
  id: string;
  from: number;
  to: number;
}

/** Every lethal hazard of a map as a span of lap distance: level crossings (one per distance, whatever the trains using it),
 *  lethal crane slots, rockfall zones, and the fall zone of a mandatory jump. */
export function lethalHazards(map: MapDefinition): HazardSpan[] {
  const out: HazardSpan[] = [];
  const seen = new Set<number>();
  for (const e of map.events ?? []) {
    if (!e.lethal) continue;
    for (const c of e.crossings) {
      const key = Math.round(c);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ id: `${e.id}@${key}`, from: c - CROSSING_HALF_M, to: c + CROSSING_HALF_M });
    }
  }
  for (const z of map.rockfall ?? []) out.push({ id: z.id, from: z.road.from, to: z.road.to });
  for (const j of map.jumps ?? []) {
    if (j.conditional) continue;
    const k = map.ramps?.[j.kicker];
    if (k) out.push({ id: `jump ${j.id}`, from: k.distance, to: k.distance + j.gap });
  }
  return out;
}

/** The smallest gap (m) between two hazard spans along a closed lap of `length` metres, and which pair it is. */
export function tightestGap(spans: readonly HazardSpan[], length: number): { gap: number; a: string; b: string } {
  let best = { gap: Infinity, a: "", b: "" };
  for (let i = 0; i < spans.length; i++) {
    for (let j = i + 1; j < spans.length; j++) {
      const A = spans[i]!;
      const B = spans[j]!;
      // gap from the end of one to the start of the other, both ways round the lap
      const ab = (((B.from - A.to) % length) + length) % length;
      const ba = (((A.from - B.to) % length) + length) % length;
      const gap = Math.min(ab, ba);
      if (gap < best.gap) best = { gap, a: A.id, b: B.id };
    }
  }
  return best;
}

function fairness(r: UnitRecorder): void {
  const map = getMap("iron-gorge")!;
  const length = roadLength(IRON_GORGE_ROAD_SPEC.segments);
  const spans = lethalHazards(map);
  r.ok(
    "iron-gorge: has level crossings, rockfall zones and a mandatory jump",
    spans.length >= 6,
    String(spans.length),
    ">= 6",
  );
  const t = tightestGap(spans, length);
  r.ok(
    `iron-gorge: no two lethal hazards within ${MIN_HAZARD_GAP_M} m (tightest ${t.a} / ${t.b})`,
    t.gap >= MIN_HAZARD_GAP_M,
    t.gap.toFixed(0),
    `>= ${MIN_HAZARD_GAP_M}`,
  );
  // the checker itself: two hazards 200 m apart are refused, 400 m apart pass
  const near = tightestGap(
    [
      { id: "a", from: 100, to: 120 },
      { id: "b", from: 320, to: 340 },
    ],
    1000,
  );
  r.ok("fairness checker: a 200 m gap is found", Math.abs(near.gap - 200) < 1e-6, near.gap.toFixed(1), "200");
  const wrap = tightestGap(
    [
      { id: "a", from: 10, to: 30 },
      { id: "b", from: 960, to: 980 },
    ],
    1000,
  );
  r.ok("fairness checker: the gap wraps round the lap", Math.abs(wrap.gap - 30) < 1e-6, wrap.gap.toFixed(1), "30");
}

function timetable(r: UnitRecorder): void {
  const map = getMap("iron-gorge")!;
  const trains = (map.events ?? []).filter((e) => e.kind === "train");
  r.ok("iron-gorge: a freight and a passenger train", trains.length === 2, String(trains.length), "2");
  const path = (pts: readonly [number, number][]): number => {
    let l = 0;
    for (let i = 1; i < pts.length; i++) l += Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1]);
    return l;
  };
  const W = TUNING.world;
  for (const e of trains) {
    if (e.kind !== "train") continue;
    const len = path(e.id.startsWith("freight") ? RAIL_LINE : RAIL_LINE_2);
    const speed = e.speedMs ?? W.train.speedMs;
    const wagons = e.consist?.wagons ?? W.train.wagons;
    const locos = e.consist?.locomotives ?? W.train.locomotives;
    const wagonLen = e.consist?.style === "passenger" ? W.train.coachLengthM : W.train.freightLengthM;
    const trainLen = locos * W.train.locoLengthM + wagons * wagonLen + (locos + wagons) * W.train.couplerGapM;
    const dur = (len + trainLen) / speed;
    const need = dur + e.warnS + W.clearS + 2 * e.schedule.jitterS;
    r.ok(
      `${e.id}: its period (${e.schedule.periodS} s) exceeds one cycle plus warning and jitter`,
      e.schedule.periodS > need,
      need.toFixed(1),
      `< ${e.schedule.periodS}`,
    );
    r.ok(
      `${e.id}: runs the same crossings as the other train`,
      e.crossings.length === 3,
      String(e.crossings.length),
      "3",
    );
  }
  const fr = trains.find((e) => e.id.startsWith("freight"));
  const pa = trains.find((e) => e.id.startsWith("passenger"));
  if (fr?.kind === "train" && pa?.kind === "train")
    r.ok(
      "the freight is slower than the passenger train",
      (fr.speedMs ?? 0) < (pa.speedMs ?? 0),
      `${fr.speedMs} / ${pa.speedMs}`,
      "freight < passenger",
    );
}

function rails(r: UnitRecorder): void {
  const map = getMap("iron-gorge")!;
  const cp = map.controlPoints;
  // the rail line stays clear of the road except at its three crossings
  // (a run of consecutive rail points within 12 m of a road centre point is one touch; a hidden fourth crossing killed a bot)
  for (const [name, line] of [
    ["rail 1", RAIL_LINE],
    ["rail 2", RAIL_LINE_2],
  ] as const) {
    let touches = 0;
    let inside = false;
    for (const [x, z] of line) {
      let d = Infinity;
      for (const c of cp) d = Math.min(d, Math.hypot(c.x - x, c.z - z));
      const t = d < 12;
      if (t && !inside) touches++;
      inside = t;
    }
    const crossings = new Set((map.events ?? []).flatMap((e) => e.crossings.map((c) => Math.round(c)))).size;
    r.ok(
      `${name}: touches the road only at its ${crossings} level crossings`,
      touches === crossings,
      String(touches),
      String(crossings),
    );
  }
}

function setPieceChecks(r: UnitRecorder): void {
  const box = new Soup();
  addBox(box, 10, 2, -5, 4, 3, 6, 0.7);
  r.eq("set piece box: 12 triangles", box.triangles, 12);
  // every face normal points away from the box centre
  let outward = true;
  for (let i = 0; i < box.positions.length; i += 3) {
    const d =
      (box.positions[i]! - 10) * box.normals[i]! +
      (box.positions[i + 1]! - 3.5) * box.normals[i + 1]! +
      (box.positions[i + 2]! + 5) * box.normals[i + 2]!;
    if (!(d > 0)) outward = false;
  }
  r.ok("set piece box: normals point outward", outward);
  const beam = new Soup();
  addBeam(beam, [0, 0, 0], [0, 8, 0], 0.6);
  r.ok("set piece beam: has geometry", beam.triangles >= 8, String(beam.triangles), ">= 8");
  const soups = buildSetPieceSoups(
    [
      {
        kind: "strip",
        line: [
          [0, 0],
          [30, 0],
        ],
        width: 4,
        mat: "gravel",
      },
      { kind: "cylinder", x: 5, z: 5, r: 2, h: 3, mat: "wood" },
    ],
    () => 0,
  );
  r.ok("set pieces merge per look", soups.size === 2, String(soups.size), "2");
  const obs = setPieceObstacles(
    [
      { kind: "box", x: 0, z: 0, w: 4, h: 3, d: 6, mat: "wood", solid: true },
      { kind: "box", x: 9, z: 9, w: 4, h: 3, d: 6, mat: "wood" },
      { kind: "cylinder", x: 2, z: 2, r: 1, h: 4, mat: "steel", solid: true },
    ],
    () => 7,
  );
  r.eq(
    "set piece obstacles: only the solid pieces",
    obs.map((o) => o.kind),
    ["building", "rock"],
  );
  r.eq("set piece obstacles stand on the ground", obs[0]!.y, 7);
  const excl = setPieceExclusion({
    setPieces: [],
    sceneryClear: [
      {
        line: [
          [0, 0],
          [50, 0],
        ],
        halfWidth: 6,
      },
    ],
  })!;
  r.ok("scenery exclusion: inside a corridor", excl(25, 4));
  r.ok("scenery exclusion: outside a corridor", !excl(25, 9));
  const map = getMap("iron-gorge")!;
  r.ok("iron-gorge: has set pieces", (map.setPieces?.length ?? 0) > 50, String(map.setPieces?.length ?? 0), "> 50");
}

export function ironGorgeSuites(): UnitSuite[] {
  return [
    { name: "unit: set pieces (geometry, colliders, scenery exclusion)", run: setPieceChecks },
    { name: "unit: iron-gorge fairness (300 m between lethal hazards)", run: fairness },
    { name: "unit: iron-gorge timetable (trains, periods)", run: timetable },
    { name: "unit: iron-gorge rail line", run: rails },
  ];
}
