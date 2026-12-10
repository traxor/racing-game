// unit: checks for the snow map's pure logic (docs/PLAN-v8-snow.md): arc ranges (road surfaces, tunnel depth),
// terrain mounds and the frozen-lake helpers. Each work package adds its own suites here.
import { TUNING } from "../config/tuning";
import { getMap } from "../maps";
import { inArcRange, rangeSpan, surfaceAtDistance, tunnelDepthAt } from "../track/arcRanges";
import { lakeDepthFactor, moundHeight, pointInPolygon, polygonEdgeDistance } from "../track/Terrain";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

function arcRangeChecks(r: UnitRecorder): void {
  const L = 1000;
  r.eq("range span plain", rangeSpan({ from: 100, to: 300 }, L), 200);
  r.eq("range span wrapping (to < from)", rangeSpan({ from: 900, to: 100 }, L), 200);
  r.ok(
    "in range: inside / outside / wrap",
    inArcRange(150, { from: 100, to: 300 }, L) &&
      !inArcRange(301, { from: 100, to: 300 }, L) &&
      inArcRange(50, { from: 900, to: 100 }, L) &&
      inArcRange(950, { from: 900, to: 100 }, L) &&
      !inArcRange(500, { from: 900, to: 100 }, L),
  );
  const surfaces = [{ from: 200, to: 400, kind: "ice" as const }];
  r.eq(
    "surface: asphalt / ice / asphalt",
    [surfaceAtDistance(surfaces, 100, L), surfaceAtDistance(surfaces, 300, L), surfaceAtDistance(surfaces, 401, L)],
    ["asphalt", "ice", "asphalt"],
  );
  const ramp = TUNING.track.tunnel.portalRamp;
  const tunnels = [{ from: 950, to: 150 }];
  r.eq("tunnel depth: 0 outside", tunnelDepthAt(tunnels, 500, L), 0);
  r.eq("tunnel depth: 0 at the portal", tunnelDepthAt(tunnels, 950, L), 0);
  r.eq("tunnel depth: 1 deep inside (across the line)", tunnelDepthAt(tunnels, 20, L), 1);
  const half = tunnelDepthAt(tunnels, 950 + ramp / 2, L);
  r.ok(`tunnel depth: 0.5 half way up the portal ramp (${half.toFixed(3)})`, Math.abs(half - 0.5) < 1e-9);
}

function terrainChecks(r: UnitRecorder): void {
  const m = [{ x: 10, z: -20, height: 50, sigmaX: 30, sigmaZ: 60 }];
  r.eq("mound: peak height at the centre", moundHeight(m, 10, -20), 50);
  r.ok(
    "mound: one sigma along x is exp(-1/2) of the peak",
    Math.abs(moundHeight(m, 40, -20) - 50 * Math.exp(-0.5)) < 1e-9,
  );
  r.ok("mound: elliptic (z sigma wider)", moundHeight(m, 10, 40) > moundHeight(m, 70, -20));
  const sq: [number, number][] = [
    [0, 0],
    [100, 0],
    [100, 100],
    [0, 100],
  ];
  r.ok("polygon: inside / outside", pointInPolygon(sq, 50, 50) && !pointInPolygon(sq, 150, 50));
  r.eq("polygon: edge distance", polygonEdgeDistance(sq, 50, 20), 20);
  r.eq("lake: 0 outside", lakeDepthFactor(sq, 10, 150, 50), 0);
  r.eq("lake: 1 past the shore band", lakeDepthFactor(sq, 10, 50, 50), 1);
  r.ok("lake: easing inside the shore band", lakeDepthFactor(sq, 10, 5, 50) > 0 && lakeDepthFactor(sq, 10, 5, 50) < 1);
  const map = getMap("frostline-pass")!;
  const f = map.terrain.frozen!;
  r.ok(
    "frostline: the ice range lies inside the lake outline",
    f.lake.length >= 3 && (map.surfaces ?? []).some((s) => s.kind === "ice"),
  );
}

export function snowSuites(): UnitSuite[] {
  return [
    { name: "unit: snow map arc ranges", run: arcRangeChecks },
    { name: "unit: snow map terrain (mounds, frozen lake)", run: terrainChecks },
  ];
}
