// unit: Stockholm engine pieces (docs: the Stockholm map plan): the road fillet helper, the coastline land mask in the
// terrain heights, and the explicit building footprints / landmark boxes of the city layout. Pure: no Havok.
import { buildRoad, filletPolyline, nearestArc, roadLength, roadPoseAt } from "../maps/roadDsl";
import type { RoadSpec } from "../maps/roadDsl";
import type { LandmarkSpec, MapDefinition, TerrainSpec } from "../maps/types";
import { runSync } from "../core/slicing";
import { buildCityLayout, boxGap, orientedBoxDistance } from "../track/City";
import type { CityQueries } from "../track/City";
import { landmarkBoxes } from "../track/landmarks";
import { landMaskGen, terrainHeightsGen, terrainSampler } from "../track/Terrain";
import { TrackSpline } from "../track/TrackSpline";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const PI = Math.PI;

function filletChecks(r: UnitRecorder): void {
  // a 100 m square driven clockwise from the south-west corner (heading 0 = +Z, turning right)
  const sq: [number, number][] = [
    [0, 0],
    [0, 100],
    [100, 100],
    [100, 0],
  ];
  const f = filletPolyline(sq, 10);
  const spec: RoadSpec = { x: f.x, z: f.z, heading: f.heading, segments: f.segments };
  r.eq("fillet square: origin is the midpoint of leg 0, heading 0", [f.x, f.z, f.heading], [0, 50, 0]);
  r.eq("fillet square: no warnings", f.warnings, []);
  r.near(
    "fillet square: length = perimeter - 4 x (2 r - pi r / 2)",
    roadLength(f.segments),
    400 - 4 * (20 - (PI / 2) * 10),
    1e-9,
  );
  r.ok(
    "fillet square: closes (< 1 cm, < 1e-6 rad)",
    Math.hypot(f.closure.dx, f.closure.dz) < 0.01 && Math.abs(f.closure.dh) < 1e-6,
  );
  r.eq(
    "fillet square: four arcs of 90 degrees, radius 10, turning right",
    f.segments.filter((s) => "turn" in s).map((s) => ("turn" in s ? [s.turn, s.radius] : [])),
    [
      [90, 10],
      [90, 10],
      [90, 10],
      [90, 10],
    ],
  );
  const left = filletPolyline(
    [
      [0, 0],
      [100, 0],
      [100, 100],
      [0, 100],
    ],
    [10, 10, 10, 10],
  );
  r.ok(
    "fillet counter-clockwise square: arcs turn left",
    left.segments.every((s) => !("turn" in s) || s.turn < 0),
  );

  // radii that do not fit are shrunk with a warning (20 m square, radius 15: the leg 0 halves are 10 m)
  const tight = filletPolyline(
    [
      [0, 0],
      [0, 20],
      [20, 20],
      [20, 0],
    ],
    15,
  );
  r.ok("fillet too large: warns", tight.warnings.length > 0);
  r.ok(
    "fillet too large: radii shrunk to fit",
    tight.radii.every((x) => x <= 10 + 1e-9),
  );
  r.ok(
    "fillet too large: still closes",
    Math.hypot(tight.closure.dx, tight.closure.dz) < 0.01 && Math.abs(tight.closure.dh) < 1e-6,
  );
  // a 100 x 30 rectangle with radius 20: the 30 m legs carry two tangents of 20 m, so both shrink to 15
  const rect = filletPolyline(
    [
      [0, 0],
      [0, 100],
      [30, 100],
      [30, 0],
    ],
    20,
  );
  r.ok(
    "fillet rectangle: the short legs shrink their corners in proportion",
    rect.warnings.length > 0 && rect.radii.every((x) => Math.abs(x - 15) < 1e-9),
  );
  r.ok(
    "fillet rectangle: closes",
    Math.hypot(rect.closure.dx, rect.closure.dz) < 0.01 && Math.abs(rect.closure.dh) < 1e-6,
  );

  // a collinear point becomes straight (no arc there)
  const col = filletPolyline(
    [
      [0, 0],
      [0, 50],
      [0, 100],
      [100, 100],
      [100, 0],
    ],
    10,
  );
  r.eq(
    "fillet collinear point: four arcs only, radius 0 at the straight point",
    [col.segments.filter((s) => "turn" in s).length, col.radii[1]],
    [4, 0],
  );

  // a different radius per corner, an irregular closed shape
  const irr = filletPolyline(
    [
      [0, 0],
      [10, 200],
      [150, 260],
      [260, 120],
      [200, -40],
    ],
    [30, 50, 80, 40, 60],
  );
  r.ok(
    "fillet irregular polygon: closes",
    Math.hypot(irr.closure.dx, irr.closure.dz) < 0.01 && Math.abs(irr.closure.dh) < 1e-6,
  );
  r.eq("fillet irregular polygon: no warnings", irr.warnings, []);
  // buildRoad takes the result as a RoadSpec
  r.ok(
    "fillet: buildRoad samples it",
    buildRoad({ x: irr.x, z: irr.z, heading: irr.heading, segments: irr.segments }).length > 20,
  );

  // nearestArc: round trip along the path, offset 0.5 m to the side (the path point is the nearest one)
  let worst = 0;
  const L = roadLength(spec.segments);
  for (let k = 1; k < 200; k++) {
    const s = (L * k) / 200;
    const p = roadPoseAt(spec, s);
    const q = { x: p.x + Math.cos(p.heading) * 0.5, z: p.z - Math.sin(p.heading) * 0.5 };
    worst = Math.max(worst, Math.abs(nearestArc(spec, q.x, q.z) - s));
  }
  r.ok(`nearestArc: round trip within 1 mm (worst ${worst.toExponential(1)})`, worst < 1e-3);
  // the middle of the first corner's arc, 2 m outside it: corner arc starts at s = 40
  const mid = 40 + (PI / 4) * 10;
  r.near(
    "nearestArc: a point outside a bend",
    nearestArc(spec, 10 - 12 * Math.cos(PI / 4), 90 + 12 * Math.sin(PI / 4)),
    mid,
    1e-6,
  );
  r.near("nearestArc: a point beside a straight", nearestArc(spec, 3, 70), 20, 1e-9);
  const irrSpec: RoadSpec = { x: irr.x, z: irr.z, heading: irr.heading, segments: irr.segments };
  const ip = roadPoseAt(irrSpec, 333.3);
  r.near("nearestArc: irregular path round trip", nearestArc(irrSpec, ip.x, ip.z), 333.3, 1e-3);
}

/** A square island [-100, 100] in a 400 m terrain with a road round it, water outside. */
function islandSpec(): { spec: TerrainSpec; spline: TrackSpline } {
  const f = filletPolyline(
    [
      [-60, -60],
      [-60, 60],
      [60, 60],
      [60, -60],
    ],
    20,
  );
  const spline = new TrackSpline(buildRoad({ x: f.x, z: f.z, heading: f.heading, segments: f.segments }), 6);
  const spec: TerrainSpec = {
    size: 400,
    resolution: 201,
    hillAmplitude: 0,
    hillWavelength: 100,
    flatMargin: 2,
    blendWidth: 4,
    baseHeight: 1.5,
    waterLevel: 0,
    land: {
      polygons: [
        [
          [-100, -100],
          [-100, 100],
          [100, 100],
          [100, -100],
        ],
      ],
      bedDepth: 6,
    },
    surface: "city",
  };
  return { spec, spline };
}

function landChecks(r: UnitRecorder): void {
  const { spec, spline } = islandSpec();
  const heights = runSync(terrainHeightsGen(spec, spline, [], 123));
  const at = terrainSampler(spec, heights);
  r.near("land: the island centre is land at baseHeight", at(0, 0), 1.5, 1e-4);
  r.near("land: the far corner is water at waterLevel - bedDepth", at(-190, -190), -6, 1e-4);
  r.near("land: just inside the edge (3 m) is land", at(97, 0), 1.5, 1e-4);
  r.near("land: just outside the edge (3 m) is the bed", at(103, 0), -6, 1e-4);
  // the transition is confined to +-2 m of the polygon edge (+-1 m smoothstep, plus one 2 m cell of sampling)
  const N = 201;
  const half = 200;
  const cell = 2;
  let outside = 0;
  let inTransition = 0;
  for (let ix = 0; ix < N; ix++) {
    const x = -half + ix * cell;
    const h = heights[100 * N + ix]!; // the row z = 0
    if (h > -6 + 1e-4 && h < 1.5 - 1e-4) {
      inTransition++;
      if (Math.abs(x) > 80 && Math.abs(Math.abs(x) - 100) > 2) outside++; // (the road pulls the ground near |x| = 60)
    }
  }
  r.eq("land: off the road, only vertices within 2 m of an edge are between bed and land", outside, 0);
  r.ok(`land: the quay edge is a transition (${inTransition} vertices on the row)`, inTransition >= 2);
  const again = runSync(terrainHeightsGen(spec, spline, [], 123));
  r.ok(
    "land: the heights are deterministic",
    again.length === heights.length && again.every((v, i) => v === heights[i]),
  );
  // the mask alone: two overlapping polygons are a union (no dip where one edge lies inside the other)
  const mask = runSync(
    landMaskGen(
      [
        [
          [-50, -50],
          [-50, 50],
          [50, 50],
          [50, -50],
        ],
        [
          [0, -50],
          [0, 50],
          [100, 50],
          [100, -50],
        ],
      ],
      101,
      100,
      2,
    ),
  );
  const m = (x: number, z: number): number => mask[Math.round((z + 100) / 2) * 101 + Math.round((x + 100) / 2)]!;
  r.eq(
    "land mask: union of overlapping polygons keeps the overlap solid",
    [m(0, 0), m(20, 0), m(-20, 0), m(75, 0), m(-75, 0)],
    [1, 1, 1, 1, 0],
  );
  // a polygon with a concave notch and a hole-like water bay
  const bay = runSync(
    landMaskGen(
      [
        [
          [-80, -80],
          [-80, 80],
          [80, 80],
          [80, 20],
          [0, 20],
          [0, -20],
          [80, -20],
          [80, -80],
        ],
      ],
      101,
      100,
      2,
    ),
  );
  const b = (x: number, z: number): number => bay[Math.round((z + 100) / 2) * 101 + Math.round((x + 100) / 2)]!;
  r.eq(
    "land mask: a concave bay is water, the land around it is land",
    [b(40, 0), b(40, 50), b(40, -50), b(-40, 0)],
    [0, 1, 1, 1],
  );
}

const queriesFor = (waterLevel: number, wetZ: number): CityQueries => ({
  distanceToRoad: (x) => Math.abs(x) - 5, // a road along the z axis, half-width 5
  groundHeight: (_x, z) => (z > wetZ ? waterLevel - 5 : 0),
  boundary: [],
  boundaryDistance: 5,
  size: 600,
  length: 400,
  frameAt: (d) => ({ x: 0, y: 0, z: -200 + d, heading: 0, halfWidth: 5 }),
});

function footprintChecks(r: UnitRecorder): void {
  const landmark: LandmarkSpec = {
    kind: "slottet",
    x: -60,
    z: 100,
    heading: 0,
    halfWidth: 15,
    halfDepth: 15,
    heightScale: 1,
  };
  const fp = (x: number, z: number, hw: number, hd: number, heading = 0, height = 20) => ({
    x,
    z,
    halfWidth: hw,
    halfDepth: hd,
    heading,
    height,
    style: "oldtown" as const,
  });
  const map = {
    id: "fp-test",
    bridges: [],
    terrain: { size: 600, resolution: 301, waterLevel: 0, hillAmplitude: 0, channels: [] },
    city: {
      grid: { originX: 0, originZ: 0, angle: 0, cell: 120 },
      sidewalk: 4,
      districts: [],
      open: [{ rect: [100, -20, 140, 20] as [number, number, number, number], kind: "plaza" as const }],
      reach: 100,
      streetStubs: false,
      landmarks: [landmark],
      footprints: [
        fp(40, 0, 10, 10), // 0: clear of the road
        fp(12, 50, 10, 10), // 1: across the sidewalk line: its road face is pulled back
        fp(60, -60, 1.5, 6), // 2: too small (3 m wide)
        fp(-40, -100, 12, 12, 0.6), // 3: a big rotated house ...
        fp(-42, -98, 6, 6, 0.1), // 4: ... and a smaller one inside it (dropped, the larger stays)
        fp(40, 240, 10, 10), // 5: in the water (ground below the water level)
        fp(-60, 105, 6, 6), // 6: on the landmark
        fp(300, 0, 10, 10), // 7: beyond reach
        fp(120, 0, 8, 8), // 8: on the plaza
        fp(0, -150, 8, 8), // 9: on the road
        fp(40, 40, 10, 10, PI / 4), // 10: rotated 45 degrees, clear
      ],
    },
  } as unknown as MapDefinition;
  const q = queriesFor(0, 200);
  const t0 = performance.now();
  const layout = buildCityLayout(map, q);
  void t0;
  const kept = layout.buildings;
  r.eq(
    "footprints: kept 0, 1 (trimmed), 3, 10",
    kept.map((b) => Math.round(b.x)),
    [40, 16, -40, 40],
  );
  const b1 = kept[1]!;
  r.ok(
    `footprints: the pulled-back face keeps the sidewalk (nearest face ${(b1.x - b1.halfWidth - 5).toFixed(2)} m from the road edge)`,
    b1.x - b1.halfWidth - 5 >= 4 - 1e-6 && b1.halfWidth >= 4 && b1.halfWidth < 10,
  );
  r.ok(
    "footprints: style, height and heading are kept",
    kept[0]!.style === "oldtown" && kept[0]!.height === 20 && Math.abs(kept[2]!.heading - 0.6) < 1e-9,
  );
  r.ok("footprints: seeds are distinct", new Set(kept.map((b) => b.seed)).size === kept.length);
  r.eq("footprints: stats count the drops", [layout.footprintStats?.total, layout.footprintStats?.kept], [11, 4]);
  let minRoad = Infinity;
  for (const b of kept) {
    const c = Math.cos(b.heading);
    const s = Math.sin(b.heading);
    for (const [a, l] of [
      [1, 1],
      [1, -1],
      [-1, -1],
      [-1, 1],
    ] as const)
      minRoad = Math.min(minRoad, Math.abs(b.x + a * b.halfWidth * c + l * b.halfDepth * s) - 5);
  }
  r.ok(`footprints: no kept corner closer than the sidewalk to the road (${minRoad.toFixed(2)})`, minRoad >= 4 - 1e-6);
  let overlap = 0;
  for (let i = 0; i < kept.length; i++)
    for (let j = i + 1; j < kept.length; j++) if (boxGap(kept[i]!, kept[j]!) < -0.5) overlap++;
  r.eq("footprints: none overlaps another", overlap, 0);
  r.ok(
    "footprints: none touches the landmark box",
    kept.every((b) => layout.landmarkBoxes.every((lb) => boxGap(b, lb) > 0.5)),
  );
  // landmarks: boxes with ground height, copies of the specs
  r.eq("landmarks: layout.landmarks copies the spec", layout.landmarks, [landmark]);
  r.eq(
    "landmarks: layout.landmarkBoxes holds every landmarkBoxes(spec) box with a ground height",
    layout.landmarkBoxes.map((b) => [b.x, b.z, b.height, b.y]),
    landmarkBoxes(landmark).map((b) => [b.x, b.z, b.height, 0]),
  );
  // no districts: no grid buildings, and the stubs are off (no stubs, no traffic lights)
  r.eq(
    "footprints: with no districts and streetStubs false, no stubs or traffic lights",
    [layout.streets.length, layout.props.filter((p) => p.kind === "trafficLight").length],
    [0, 0],
  );
  r.ok(
    "footprints: street furniture keeps clear of the buildings",
    layout.props.every((p) =>
      kept.every((b) => orientedBoxDistance(p.x, p.z, b.x, b.z, b.halfWidth, b.halfDepth, b.heading) >= 1),
    ),
  );
  // determinism
  const again = buildCityLayout(map, q);
  r.eq("footprints: the layout is deterministic", again.buildings, layout.buildings);
}

export function landSuites(): UnitSuite[] {
  return [
    { name: "unit: road fillet helper and nearestArc", run: filletChecks },
    { name: "unit: coastline land mask in the terrain", run: landChecks },
    { name: "unit: explicit footprints and landmark boxes", run: footprintChecks },
  ];
}
