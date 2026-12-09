// Engine probe for the Stockholm map pieces (land polygons, footprints, landmarks, fillet route) on a scratch map built from
// src/maps/stockholmData.ts (not registered in the maps index). Prints build times and counts.
//   node scripts/probes/../run-ts.mjs scripts/probes/stockholmEngine.ts [radius=14]
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { initPhysics } from "../../src/core/Physics";
import { runSync } from "../../src/core/slicing";
import { CITY_TEST } from "../../src/maps/cityTest";
import { arcToLap, buildRoad, filletPolyline, nearestArc, roadLength, roadPoseAt } from "../../src/maps/roadDsl";
import type { RoadSpec } from "../../src/maps/roadDsl";
import { STOCKHOLM_FOOTPRINT_STYLES, STOCKHOLM_FOOTPRINTS, STOCKHOLM_LAND, STOCKHOLM_LANDMARKS, STOCKHOLM_ROUTE } from "../../src/maps/stockholmData";
import type { CityFootprint, MapDefinition } from "../../src/maps/types";
import { buildCityLayout } from "../../src/track/City";
import { hashString, pointInPolygon, terrainHeightsGen } from "../../src/track/Terrain";
import { Track } from "../../src/track/Track";
import { TrackSpline } from "../../src/track/TrackSpline";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }) {
  const radius = Number(args[0] ?? 14);
  const t = (label: string, t0: number): void => console.log(`${label}: ${(performance.now() - t0).toFixed(0)} ms`);
  const fil = filletPolyline(STOCKHOLM_ROUTE.map((p) => [p[0], p[1]] as [number, number]), radius);
  console.log(`route: ${STOCKHOLM_ROUTE.length} points, length ${roadLength(fil.segments).toFixed(0)} m, ${fil.warnings.length} warnings`);
  for (const w of fil.warnings.slice(0, 8)) console.log("  ", w);
  console.log(`closure ${Math.hypot(fil.closure.dx, fil.closure.dz).toExponential(2)} m, ${fil.closure.dh.toExponential(2)} rad`);
  const spec: RoadSpec = { x: fil.x, z: fil.z, heading: fil.heading, segments: fil.segments };
  const L = roadLength(spec.segments);
  // start line near Munkbron; bridges where the road leaves the land polygons
  const startS = nearestArc(spec, 118.8, -173.8);
  spec.startAt = startS;
  spec.elevation = [[0, 1.2], [L / 2, 1.2]];
  const polys = STOCKHOLM_LAND.map((l) => l.ring);
  const water: boolean[] = [];
  for (let s = 0; s < L; s += 2) {
    const p = roadPoseAt(spec, s);
    water.push(!polys.some((r) => pointInPolygon(r, p.x, p.z)));
  }
  const bridges: { from: number; to: number }[] = [];
  for (let i = 0; i < water.length; ) {
    if (!water[i]) {
      i++;
      continue;
    }
    let j = i;
    while (j + 1 < water.length && water[j + 1]) j++;
    bridges.push({ from: arcToLap(spec, i * 2 - 20), to: arcToLap(spec, j * 2 + 20) });
    i = j + 1;
  }
  console.log(`road samples over water: ${water.filter(Boolean).length * 2} m in ${bridges.length} stretches`, bridges.map((b) => `${b.from.toFixed(0)}..${b.to.toFixed(0)}`).join(" "));

  const footprints: CityFootprint[] = [];
  for (let i = 0; i + 6 < STOCKHOLM_FOOTPRINTS.length; i += 7) {
    const f = STOCKHOLM_FOOTPRINTS;
    footprints.push({ x: f[i]!, z: f[i + 1]!, halfWidth: f[i + 2]!, halfDepth: f[i + 3]!, heading: f[i + 4]!, height: f[i + 5]!, style: STOCKHOLM_FOOTPRINT_STYLES[f[i + 6]!]! });
  }
  const map: MapDefinition = {
    ...CITY_TEST,
    id: "stockholm-probe",
    halfWidth: 7,
    controlPoints: buildRoad(spec),
    spawn: { distance: L - 5, lateral: 0 },
    dummies: [],
    pickups: [],
    itemRows: [],
    boostPads: [],
    repairKits: [],
    ramps: undefined,
    bridges,
    boundary: { distance: 6 },
    city: {
      grid: { originX: 0, originZ: 0, angle: 0, cell: 120 },
      sidewalk: 3,
      districts: [],
      open: [],
      reach: 160,
      streetStubs: false,
      footprints,
      landmarks: STOCKHOLM_LANDMARKS.map((l) => ({ ...l, heightScale: 0.75 })),
    },
    terrain: {
      size: 1056,
      resolution: 529,
      hillAmplitude: 0,
      hillWavelength: 100,
      flatMargin: 1.5,
      blendWidth: 4,
      baseHeight: 1.2,
      waterLevel: 0,
      land: { polygons: polys, bedDepth: 6 },
      surface: "city",
    },
  };
  let t0 = performance.now();
  const spline = new TrackSpline(map.controlPoints, map.halfWidth);
  const heights = runSync(terrainHeightsGen(map.terrain, spline, bridges, hashString(map.id)));
  t("terrain heights (529x529, land mask)", t0);
  const wet = heights.reduce((n, h) => n + (h < 0 ? 1 : 0), 0);
  console.log(`  wet vertices ${((100 * wet) / heights.length).toFixed(1)} %`);

  const scene = new Scene(new NullEngine());
  await initPhysics(scene, wasmBinary);
  t0 = performance.now();
  const track = new Track(scene, map, { lite: true });
  t("Track (lite, incl. terrain + boundary + city layout)", t0);
  const city = track.city!;
  t0 = performance.now();
  const again = buildCityLayout(map, {
    distanceToRoad: (x, z) => track.distanceToRoad(x, z),
    groundHeight: (x, z) => track.terrain.terrainHeight(x, z),
    boundary: track.boundary,
    boundaryDistance: map.boundary.distance,
    size: map.terrain.size,
    length: track.length,
    frameAt: (d) => {
      const f = track.spline.frame(d);
      return { x: f.x, y: f.y, z: f.z, heading: f.heading, halfWidth: f.hw };
    },
  });
  t("city layout alone", t0);
  console.log(`footprints: ${JSON.stringify(again.footprintStats)}`);
  console.log(`buildings ${again.buildings.length}, blockades ${again.blockades.length}, streets ${again.streets.length}, props ${again.props.length}, landmark boxes ${again.landmarkBoxes.length}`);
  console.log(`obstacles ${track.obstacles.length} (cached layout ${city.buildings.length} buildings)`);
  const kinds: Record<string, number> = {};
  for (const p of again.props) kinds[p.kind] = (kinds[p.kind] ?? 0) + 1;
  console.log("props", JSON.stringify(kinds));
  let inWater = 0;
  for (const b of again.buildings) if (track.terrain.terrainHeight(b.x, b.z) < 0) inWater++;
  console.log(`buildings with the centre in water: ${inWater}`);
  // is the road itself on land / bridge?
  let roadWet = 0;
  let roadWetNoBridge = 0;
  for (let d = 0; d < track.length; d += 2) {
    const f = track.spline.frame(d);
    if (track.terrain.terrainHeight(f.x, f.z) < 0) {
      roadWet++;
      if (!bridges.some((b) => (b.from <= b.to ? d >= b.from && d <= b.to : d >= b.from || d <= b.to))) roadWetNoBridge++;
    }
  }
  console.log(`road frames with water terrain under them: ${roadWet}, outside a bridge range: ${roadWetNoBridge}`);
}
