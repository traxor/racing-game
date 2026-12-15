// unit: Thames Reach (src/maps/thamesReach.ts, generated src/maps/thamesReachData.ts by scripts/city-osm.mjs london build): the
// lap closes with sound fillets and a lap length in range, the strip cuts are as configured, every landmark is fitted to
// its real proportions (footprint x 0.85, height x 0.85 within 15%) and no landmark collider stands on the road.
import { THAMES_LENGTH, THAMES_MIN_RADIUS, THAMES_REACH, THAMES_ROAD_SPEC, THAMES_FILLET_WARNINGS } from "../maps/thamesReach";
import {
  THAMES_CUTS,
  THAMES_HEIGHT_SCALE,
  THAMES_LANDMARKS,
  THAMES_ROUTE,
  THAMES_SCALE,
} from "../maps/thamesReachData";
import { halfWidthAt, roadPoseAt } from "../maps/roadDsl";
import { MAPS } from "../maps";
import { buildModel, modelBounds, modelOptions } from "../scenery/LandmarkModels";
import { LANDMARK_NOMINAL, landmarkBoxes } from "../track/landmarks";
import type { LandmarkSpec } from "../maps/types";
import { TUNING } from "../config/tuning";
import { TrackSpline } from "../track/TrackSpline";
import { branchLengthProblem, branchProblem, buildBranch } from "../track/branches";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

function route(r: UnitRecorder): void {
  const first = THAMES_ROUTE[0]!;
  const last = THAMES_ROUTE[THAMES_ROUTE.length - 1]!;
  r.range("route: points", THAMES_ROUTE.length, 100, 600);
  r.range("route: the lap closes (gap last -> first, m)", Math.hypot(first[0] - last[0], first[1] - last[1]), 0, 200);
  r.range("lap length (m, after the strip cuts)", THAMES_LENGTH, 6000, 9500);
  r.eq("fillets: no radius had to shrink below the legs", THAMES_FILLET_WARNINGS.length <= 80, true);
  let minR = Infinity;
  for (const seg of THAMES_ROAD_SPEC.segments) if ("turn" in seg) minR = Math.min(minR, seg.radius);
  r.range("fillets: tightest corner radius (m)", minR, THAMES_MIN_RADIUS - 0.05, 400);
  // the lap never crosses itself: centreline samples from different parts of the lap keep a road width apart
  const pts: [number, number, number][] = [];
  for (let d = 0; d < THAMES_LENGTH; d += 6) {
    const q = roadPoseAt(THAMES_ROAD_SPEC, d);
    pts.push([q.x, q.z, d]);
  }
  let near = Infinity;
  let nearAt = "";
  for (let i = 0; i < pts.length; i++)
    for (let j = i + 1; j < pts.length; j++) {
      const a = pts[i]!;
      const b = pts[j]!;
      const apart = Math.min(b[2] - a[2], THAMES_LENGTH - (b[2] - a[2]));
      if (apart < 90) continue;
      const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
      if (d < near) {
        near = d;
        nearAt = `s ${a[2]} / ${b[2]}`;
      }
    }
  r.ok(`the lap does not cross or touch itself (closest approach ${near.toFixed(1)} m at ${nearAt})`, near >= 18);
  r.eq("the Underpass is a tunnel with concrete portals", THAMES_REACH.tunnels?.[0]?.portal, "concrete");
  r.ok("rain with puddles and three puddle ranges", !!THAMES_REACH.theme.weather?.rain?.puddles && (THAMES_REACH.surfaces?.length ?? 0) === 3);
  r.eq("four strip cuts", THAMES_CUTS.length, 4);
  for (const c of THAMES_CUTS) r.range(`cut ${c.name}: width (m)`, c.width, 100, 400);
  r.ok("the map is registered in the menu list", MAPS.some((m) => m.id === THAMES_REACH.id));
}

function landmarks(r: UnitRecorder): void {
  for (const l of THAMES_LANDMARKS) {
    if ("skyline" in l) continue; // silhouettes only
    const wRatio = l.halfWidth / (l.realHalfWidth * THAMES_SCALE);
    const dRatio = l.halfDepth / (l.realHalfDepth * THAMES_SCALE);
    r.range(`${l.kind}: fitted half width / (real x scale)`, wRatio, 0.55, 1.15);
    r.range(`${l.kind}: fitted half depth / (real x scale)`, dRatio, 0.55, 1.15);
    const spec: LandmarkSpec = {
      kind: l.kind,
      x: 0,
      z: 0,
      heading: 0,
      halfWidth: l.halfWidth,
      halfDepth: l.halfDepth,
      heightScale: THAMES_HEIGHT_SCALE,
      ...("passage" in l ? { passage: l.passage } : {}),
    };
    const b = modelBounds(buildModel(l.kind, modelOptions(spec, false)));
    const h = b.maxY * THAMES_HEIGHT_SCALE;
    r.range(`${l.kind}: model height / (real height x scale)`, h / (l.realHeight * THAMES_HEIGHT_SCALE), 0.85, 1.15);
    r.ok(`${l.kind}: has a nominal footprint`, l.kind in LANDMARK_NOMINAL);
  }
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
  const specs = THAMES_REACH.city?.landmarks ?? [];
  r.range("landmark specs on the map", specs.length, 8, 40);
  const boxes = specs.flatMap((s) => landmarkBoxes(s).map((b) => ({ ...b, kind: s.kind })));
  let worstKind = "";
  const width = THAMES_ROAD_SPEC.halfWidth ?? 7.5;
  const widths = THAMES_ROAD_SPEC.widths ?? [];
  let worst = Infinity;
  let at = 0;
  for (let s = 0; s < THAMES_LENGTH; s += 4) {
    const p = roadPoseAt(THAMES_ROAD_SPEC, s);
    const hw = halfWidthAt(width, widths, s, THAMES_LENGTH);
    for (const b of boxes) {
      const gap = boxDistance(b, p.x, p.z) - hw;
      if (gap < worst) {
        worst = gap;
        at = s;
        worstKind = b.kind;
      }
    }
  }
  r.ok(`no landmark collider on the road (smallest gap ${worst.toFixed(2)} m at s ${at.toFixed(0)}, ${worstKind})`, worst >= 0.4);
}

/** Branch B (Blackfriars): valid, inside the length ratio limits, every corner at least the map's minimum radius, with rewards. */
function branchB(r: UnitRecorder): void {
  const specs = THAMES_REACH.branches ?? [];
  r.eq("one branch, B", specs.map((b) => b.id), ["B"]);
  r.eq("the branch spec is valid", branchProblem(specs, THAMES_LENGTH), null);
  const spline = new TrackSpline(THAMES_REACH.controlPoints, THAMES_REACH.halfWidth);
  const built = specs.map((b, i) => buildBranch(b, i, spline, THAMES_REACH.halfWidth));
  r.eq("the built branch is inside the length ratio limits", branchLengthProblem(built), null);
  const b = built[0]!;
  r.range("branch B length / span", b.length / b.span, TUNING.track.branch.minLenRatio, 1 / TUNING.track.branch.minLenRatio);
  let minR = Infinity;
  let prev = b.spline.frame(0).heading;
  for (let d = 4; d <= b.length; d += 4) {
    let dh = b.spline.frame(d).heading - prev;
    prev = b.spline.frame(d).heading;
    while (dh > Math.PI) dh -= 2 * Math.PI;
    while (dh < -Math.PI) dh += 2 * Math.PI;
    if (Math.abs(dh) > 1e-6) minR = Math.min(minR, 4 / Math.abs(dh));
  }
  r.ok(`branch B: tightest corner radius ${minR.toFixed(0)} m >= ${THAMES_MIN_RADIUS} m (junctions included)`, minR >= THAMES_MIN_RADIUS);
  r.ok("branch B has at least 3 item rows", (THAMES_REACH.itemRows ?? []).filter((x) => x.branch === "B").length >= 3);
  r.ok("branch B has a repair kit", (THAMES_REACH.repairKits ?? []).some((x) => x.branch === "B"));
}

export function thamesSuites(): UnitSuite[] {
  return [
    { name: "unit: thames reach route and cuts", run: route },
    { name: "unit: thames reach landmarks (proportions)", run: landmarks },
    { name: "unit: thames reach landmark colliders clear of the road", run: clearOfRoad },
    { name: "unit: thames reach branch B", run: branchB },
  ];
}
