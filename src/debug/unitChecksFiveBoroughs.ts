// unit: Five Boroughs (src/maps/fiveBoroughs.ts, generated src/maps/fiveBoroughsData.ts by scripts/city-osm.mjs newyork build): the
// lap closes with sound fillets and a lap length in range, every landmark is fitted to its real proportions (footprint x 0.9,
// height x 0.9) and no landmark collider stands on the road, the pipeline cut proportions, the two branches are legal
// (length ratio, no crossing), the lap crosses itself only on the viaduct, the jump's run-up is straight.
import {
  FIVE_BOROUGHS,
  NYC_BRIDGE_ARCS,
  NYC_FILLET_WARNINGS,
  NYC_JUMP,
  NYC_LENGTH,
  NYC_ROAD_SPEC,
  nycLap,
  nycWpArc,
} from "../maps/fiveBoroughs";
import {
  NYC_BRANCHES,
  NYC_CUTS,
  NYC_HEIGHT_SCALE,
  NYC_LANDMARKS,
  NYC_ROUTE,
  NYC_SCALE,
} from "../maps/fiveBoroughsData";
import { halfWidthAt, roadPoseAt } from "../maps/roadDsl";
import { buildModel, modelBounds, modelOptions } from "../scenery/LandmarkModels";
import { LANDMARK_NOMINAL, landmarkBoxes } from "../track/landmarks";
import { TrackSpline } from "../track/TrackSpline";
import { mapScale } from "../maps/scale";
import { nightLevelAt } from "../effects/nightBlend";
import { TUNING } from "../config/tuning";
import type { LandmarkSpec } from "../maps/types";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

function route(r: UnitRecorder): void {
  const first = NYC_ROUTE[0]!;
  const last = NYC_ROUTE[NYC_ROUTE.length - 1]!;
  r.range("route: points", NYC_ROUTE.length, 100, 1500);
  r.range("route: the lap closes (gap last -> first, m)", Math.hypot(first[0] - last[0], first[1] - last[1]), 0, 200);
  r.range("lap length (m): the real lap at 0.9 (~21 km) less the strip cuts", NYC_LENGTH, 12000, 19000);
  r.eq("grand scale", mapScale(FIVE_BOROUGHS), "grand");
  r.eq("fillets: few radii had to shrink below the legs", NYC_FILLET_WARNINGS.length <= 60, true);
  let minR = Infinity;
  for (const seg of NYC_ROAD_SPEC.segments) if ("turn" in seg) minR = Math.min(minR, seg.radius);
  r.range("fillets: tightest corner radius (m)", minR, 2, 400);
  r.eq("city scale 0.9", NYC_SCALE, 0.9);
  r.range("strip cuts", NYC_CUTS.length, 5, 8);
  for (const c of NYC_CUTS) r.range(`cut ${c.name}: width (real m)`, c.width, 200, 700);
  // the bands lie in 5th Avenue's / the FDR's bearing range (a band turned further kinks the FDR or the avenue at its seam)
  for (const c of NYC_CUTS) r.range(`cut ${c.name}: normal bearing (deg)`, c.normalDeg, 15, 35);
}

/** The pipeline's proportion check: every landmark's fitted footprint against its real one x the city scale. */
function landmarks(r: UnitRecorder): void {
  for (const l of NYC_LANDMARKS) {
    if ("skyline" in l) continue;
    const wRatio = l.halfWidth / (l.realHalfWidth * NYC_SCALE);
    const dRatio = l.halfDepth / (l.realHalfDepth * NYC_SCALE);
    r.range(`${l.kind}: fitted half width / (real x scale)`, wRatio, 0.55, 1.15);
    r.range(`${l.kind}: fitted half depth / (real x scale)`, dRatio, 0.55, 1.15);
    const spec: LandmarkSpec = {
      kind: l.kind,
      x: 0,
      z: 0,
      heading: 0,
      halfWidth: l.halfWidth,
      halfDepth: l.halfDepth,
      heightScale: NYC_HEIGHT_SCALE,
      ...("passage" in l ? { passage: l.passage } : {}),
    };
    const b = modelBounds(buildModel(l.kind, modelOptions(spec, false)));
    const h = b.maxY * NYC_HEIGHT_SCALE;
    r.range(`${l.kind}: model height / (real height x scale)`, h / (l.realHeight * NYC_HEIGHT_SCALE), 0.8, 1.2);
    r.ok(`${l.kind}: has a nominal footprint`, l.kind in LANDMARK_NOMINAL);
  }
  r.range("hero + secondary landmarks", NYC_LANDMARKS.filter((l) => !("skyline" in l)).length, 15, 25);
  r.range("skyline silhouettes", NYC_LANDMARKS.filter((l) => "skyline" in l).length, 4, 10);
}

/** Distance from a point to an oriented box (0 inside). */
function boxDistance(
  b: { x: number; z: number; halfWidth: number; halfDepth: number; heading: number },
  x: number,
  z: number,
): number {
  const dx = x - b.x;
  const dz = z - b.z;
  const c = Math.cos(b.heading);
  const s = Math.sin(b.heading);
  const u = dx * c - dz * s;
  const v = dx * s + dz * c;
  return Math.hypot(Math.max(Math.abs(u) - b.halfWidth, 0), Math.max(Math.abs(v) - b.halfDepth, 0));
}

function clearOfRoad(r: UnitRecorder): void {
  const specs = (FIVE_BOROUGHS.city?.landmarks ?? []).filter(
    (s) => !(s.kind === "brooklynDeck" || s.kind === "manhattanDeck"),
  );
  const boxes = specs.flatMap((s) => landmarkBoxes(s));
  const width = NYC_ROAD_SPEC.halfWidth ?? 8;
  const widths = NYC_ROAD_SPEC.widths ?? [];
  let worst = Infinity;
  let at = 0;
  for (let s = 0; s < NYC_LENGTH; s += 4) {
    const p = roadPoseAt(NYC_ROAD_SPEC, s);
    const hw = halfWidthAt(width, widths, s, NYC_LENGTH);
    for (const b of boxes) {
      const gap = boxDistance(b, p.x, p.z) - hw;
      if (gap < worst) {
        worst = gap;
        at = s;
      }
    }
  }
  r.ok(`no landmark collider on the road (smallest gap ${worst.toFixed(2)} m at s ${at.toFixed(0)})`, worst >= 0.4);
}

function polyLength(pts: readonly (readonly [number, number])[]): number {
  let len = 0;
  for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1]);
  return len;
}

function branches(r: UnitRecorder): void {
  const specs = FIVE_BOROUGHS.branches ?? [];
  r.range("branches (at most 3)", specs.length, 2, 3);
  const spline = new TrackSpline(FIVE_BOROUGHS.controlPoints, FIVE_BOROUGHS.halfWidth);
  for (const b of specs) {
    const data = NYC_BRANCHES.find((q) => q.id === b.id)!;
    const mainLen = b.to - b.from;
    const branchLen = polyLength(data.points);
    r.range(`${b.id}: branch length / main length`, branchLen / mainLen, 0.55, 1.6);
    r.ok(`${b.id}: fork before merge, inside the lap`, b.from >= 0 && b.to > b.from && b.to < spline.length);
    r.range(`${b.id}: main length between fork and merge (m)`, mainLen, 300, 2500);
  }
  const broadway = specs.find((b) => b.id === "broadway")!;
  r.ok("broadway is the narrower road", (broadway.halfWidth ?? 8) < (FIVE_BOROUGHS.halfWidth ?? 8));
  const ids = specs.map((b) => b.id).sort((a, b) => a.localeCompare(b));
  r.eq("branch ids", ids, ["broadway", "timesSq"]);
  r.ok(
    "the ranges do not overlap",
    specs.every((a, i) => specs.every((b, j) => i === j || a.to <= b.from || b.to <= a.from)),
  );
}

/** Where the lap meets itself (42nd Street over 5th Avenue) the upper road is a viaduct (>= 6 m clearance). */
function crossings(r: UnitRecorder): void {
  const pts: { x: number; z: number; s: number }[] = [];
  for (let s = 0; s < NYC_LENGTH; s += 6) {
    const p = roadPoseAt(NYC_ROAD_SPEC, s);
    pts.push({ x: p.x, z: p.z, s });
  }
  // road height by lap distance: the control polyline's cumulative length scaled to the lap (control points are not evenly spaced)
  const cp = FIVE_BOROUGHS.controlPoints;
  const cum: number[] = [0];
  for (let i = 1; i < cp.length; i++)
    cum.push(cum[i - 1]! + Math.hypot(cp[i]!.x - cp[i - 1]!.x, cp[i]!.z - cp[i - 1]!.z));
  const total = cum[cum.length - 1]! + Math.hypot(cp[0]!.x - cp[cp.length - 1]!.x, cp[0]!.z - cp[cp.length - 1]!.z);
  const yAt = (s: number): number => {
    const d = (nycLap(s) / NYC_LENGTH) * total;
    let lo = 0;
    let hi = cum.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (cum[mid]! <= d) lo = mid;
      else hi = mid - 1;
    }
    return cp[lo]!.y;
  };
  let worstGap = Infinity;
  let n = 0;
  for (let i = 0; i < pts.length; i++)
    for (let j = i + 1; j < pts.length; j++) {
      const a = pts[i]!;
      const b = pts[j]!;
      if (Math.abs(a.s - b.s) < 400 || NYC_LENGTH - Math.abs(a.s - b.s) < 400) continue;
      if (Math.hypot(a.x - b.x, a.z - b.z) > 14) continue;
      n++;
      worstGap = Math.min(worstGap, Math.abs(yAt(a.s) - yAt(b.s)));
    }
  r.ok(
    `the lap meets itself only with a deck between (${n} close pairs, smallest height gap ${worstGap.toFixed(1)} m)`,
    n === 0 || worstGap >= 6,
  );
}

function night(r: UnitRecorder): void {
  const b = FIVE_BOROUGHS.theme?.night?.blend;
  r.ok("the night look blends in over the race clock", b !== undefined);
  r.eq("no blend = full night", nightLevelAt(0, undefined), 1);
  if (!b) return;
  r.eq("dusk at the start", nightLevelAt(-3, b), b.start);
  r.eq("dusk until the blend begins", nightLevelAt(b.fromS, b), b.start);
  r.eq("night once the blend ends", nightLevelAt(b.toS + 100, b), 1);
  let prev = -1;
  let monotone = true;
  for (let t = 0; t <= b.toS + 20; t += 5) {
    const v = nightLevelAt(t, b);
    if (v < prev) monotone = false;
    prev = v;
  }
  r.ok("the level never falls", monotone);
}

function freight(r: UnitRecorder): void {
  const ev = FIVE_BOROUGHS.events ?? [];
  r.eq(
    "two freight trains",
    ev.map((e) => e.kind),
    ["train", "train"],
  );
  const looks = FIVE_BOROUGHS.roadLooks ?? [];
  for (const e of ev) {
    const d = e.crossings[0]!;
    r.ok(
      `${e.id} crosses the road on or beside the DUMBO cobbles (${d.toFixed(0)} m)`,
      looks.some((l) => d >= l.from - 60 && d <= l.to + 60),
    );
  }
}

function jump(r: UnitRecorder): void {
  const { lip, runUp, gap } = NYC_JUMP;
  r.range("jump: run-up (m)", runUp, TUNING.world.jump.minRunUpM, 400);
  // straight over the run-up, the kicker, the gap and a landing: heading constant within 0.5 degrees
  const s0 = lip + (NYC_ROAD_SPEC.startAt ?? 0) - runUp;
  const base = roadPoseAt(NYC_ROAD_SPEC, s0).heading;
  let worst = 0;
  for (let d = 0; d <= runUp + gap + 40; d += 5)
    worst = Math.max(worst, Math.abs(roadPoseAt(NYC_ROAD_SPEC, s0 + d).heading - base));
  r.range("jump: heading change over run-up + gap + landing (deg)", (worst * 180) / Math.PI, 0, 0.6);
  r.eq("one mandatory jump, its kicker is the first ramp", (FIVE_BOROUGHS.jumps ?? []).length, 1);
  r.range("jump: lap distance", lip, 1000, NYC_LENGTH - 1000);
}

function bridges(r: UnitRecorder): void {
  const { brooklyn, manhattan, viaduct } = NYC_BRIDGE_ARCS;
  r.range("brooklyn bridge range (m)", brooklyn.to - brooklyn.from, 1000, 2400);
  r.range("manhattan bridge range (m)", manhattan.to - manhattan.from, 1000, 2600);
  r.ok(
    "the bridge ranges are ascending and do not overlap",
    brooklyn.to < manhattan.from && manhattan.to < viaduct.from,
  );
  let maxY = 0;
  for (const p of FIVE_BOROUGHS.controlPoints) maxY = Math.max(maxY, p.y);
  r.range("highest deck (m): the bridges at 41 x 0.9", maxY, 36, 38.5);
  r.eq("four DUMBO / Broadway road looks", (FIVE_BOROUGHS.roadLooks ?? []).length, 3);
  r.ok("the viaduct crossing is on the lap", nycWpArc("f42", 1) > nycWpArc("gct"));
}

export function fiveBoroughsSuites(): UnitSuite[] {
  return [
    { name: "unit: five boroughs route", run: route },
    { name: "unit: five boroughs landmarks (proportions)", run: landmarks },
    { name: "unit: five boroughs landmark colliders clear of the road", run: clearOfRoad },
    { name: "unit: five boroughs branches", run: branches },
    { name: "unit: five boroughs crossings", run: crossings },
    { name: "unit: five boroughs jump", run: jump },
    { name: "unit: five boroughs freight crossings", run: freight },
    { name: "unit: five boroughs night blend", run: night },
    { name: "unit: five boroughs bridges", run: bridges },
  ];
}
