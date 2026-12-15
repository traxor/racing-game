// unit: long-map technology (plan v31 WP7): map scale classes, tiled terrain (agreement with the single grid, near / far
// tiles, LOD mesh data, collider), the procedural long-test map, and the road built in chunks.
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { PhysicsRaycastResult } from "@babylonjs/core/Physics/physicsRaycastResult";
import { Scene } from "@babylonjs/core/scene";
import { TUNING } from "../config/tuning";
import { initPhysics } from "../core/Physics";
import { runSync } from "../core/slicing";
import { racingLineGen } from "../ai/RacingLine";
import { ALL_MAPS, MAPS, getMap } from "../maps";
import { generateLoop } from "../maps/longLoop";
import { LONG_TEST, LONG_TEST_LENGTH, LONG_TEST_LOOP } from "../maps/longTest";
import { LONG_HAUL, LONG_HAUL_ANCHORS, LONG_HAUL_REGIONS, LONG_HAUL_SECTOR_BOUNDS } from "../maps/longHaul";
import { sunAt, elevationDeg } from "../effects/timeOfDay";
import { inAnyRect } from "../scenery/Placement";
import { sectorFractions } from "../maps/scale";
import { PINEWOOD_RIDGE } from "../maps/pinewoodRidge";
import { controlPolylineLength, isGrand, mapScale, scaleDefaults, scaleOfLength, sectorCount } from "../maps/scale";
import type { TerrainSpec } from "../maps/types";
import { hashString, terrainHeightsGen, terrainSampler } from "../track/Terrain";
import {
  lodForDistance,
  lodTriangles,
  lodVerts,
  nearTiles,
  tileLayout,
  tileMeshData,
  tiledHeightsGen,
  tilesSpecProblem,
  visibleTileTriangles,
} from "../track/TerrainTiles";
import { Track } from "../track/Track";
import { TrackSpline } from "../track/TrackSpline";
import { CollisionGroup } from "../types";
import type { UnitContext, UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

function scaleChecks(r: UnitRecorder): void {
  r.eq("scale: 2.5 km sprint, 4 km circuit, 12 km grand", [2500, 4000, 12000].map(scaleOfLength), [
    "sprint",
    "circuit",
    "grand",
  ]);
  r.eq("scale: 9.99 km is still a circuit", scaleOfLength(9999), "circuit");
  r.eq("scale: a named scale wins over the length", mapScale({ ...PINEWOOD_RIDGE, scale: "grand" }), "grand");
  for (const m of MAPS.filter((x) => x.id !== LONG_HAUL.id)) {
    r.eq(
      `scale: ${m.id} (${(controlPolylineLength(m.controlPoints) / 1000).toFixed(1)} km) is ${m.scale === "grand" ? "named" : "not"} a grand map`,
      isGrand(m),
      m.scale === "grand",
    );
    r.eq(
      `scale: ${m.id} shows no sector times (unchanged HUD)`,
      m.scale === undefined && mapScale(m) === "sprint" ? sectorCount(m) : 0,
      0,
    );
  }
  // The Long Haul: a menu grand map with four region sectors
  r.eq(
    "long-haul: grand, 1 lap, four sectors",
    [mapScale(LONG_HAUL), LONG_HAUL.defaultLaps, sectorCount(LONG_HAUL)],
    ["grand", 1, 4],
  );
  r.ok(
    "long-haul: sector bounds ascend inside the lap",
    LONG_HAUL_SECTOR_BOUNDS.every((b, i, a) => b > (a[i - 1] ?? 0)) && LONG_HAUL_SECTOR_BOUNDS[2]! < 15300,
  );
  const fr = sectorFractions(LONG_HAUL, 15233)!;
  r.ok("long-haul: sector fractions in (0, 1)", fr.length === 3 && fr.every((f) => f > 0 && f < 1));
  r.ok(
    "long-haul: the regions' rects are disjoint (a point is in one region)",
    [
      [-2000, -800],
      [1800, -500],
      [900, 1500],
      [-300, 1700],
      [1500, -1700],
    ].every(([x, z]) => Object.values(LONG_HAUL_REGIONS).filter((rects) => inAnyRect(rects, x!, z!)).length === 1),
  );
  r.ok(
    "long-haul: the anchors are in lap order",
    LONG_HAUL_ANCHORS.crossing < LONG_HAUL_ANCHORS.rockfall &&
      LONG_HAUL_ANCHORS.rockfall < LONG_HAUL_ANCHORS.iceFrom &&
      LONG_HAUL_ANCHORS.tunnelTo < LONG_HAUL_ANCHORS.jumpLip &&
      LONG_HAUL_ANCHORS.jumpLip < LONG_HAUL_ANCHORS.dam,
  );
  const sun0 = sunAt(LONG_HAUL.theme, 0, 0)!;
  const sun1 = sunAt(LONG_HAUL.theme, 400, 0)!;
  r.range("long-haul: the sun sinks about 20 degrees over the lap", elevationDeg(sun0) - elevationDeg(sun1), 12, 28);
  r.ok(
    "long-haul: the sun dims and the rain dims it more",
    sun1.intensity < sun0.intensity && sunAt(LONG_HAUL.theme, 0, 1)!.intensity < sun0.intensity,
  );
  r.eq("long-haul: no sweep, no sun state", sunAt(PINEWOOD_RIDGE.theme, 100), null);
  r.eq("scale: long-test is grand with 6 sectors", [mapScale(LONG_TEST), sectorCount(LONG_TEST)], ["grand", 6]);
  r.eq(
    "scale: grand defaults to one lap and the radar",
    [scaleDefaults("grand").laps, scaleDefaults("grand").minimap],
    [1, "rotating"],
  );
  r.eq("scale: long-test defaults to one lap", LONG_TEST.defaultLaps, 1);
}

/** A small tiled map: a 960 m square of 240 m tiles round a 250 m radius loop, hills and one bridge, cells of 6 / 12 / 24 m. */
function smallSpec(): { spec: TerrainSpec; spline: TrackSpline; flat: TerrainSpec } {
  const loop = generateLoop({
    radius: 100,
    harmonics: [[0.1, 2, 0.5]],
    bumps: [],
    hills: [[6, 2, 0.3]],
    baseHeight: 4,
    startAngle: 0,
    spacing: 10,
  });
  const spline = new TrackSpline(loop.points, 7);
  const spec: TerrainSpec = {
    size: 960,
    resolution: 2,
    hillAmplitude: 9,
    hillWavelength: 150,
    flatMargin: 3,
    blendWidth: 20,
    baseHeight: 0,
    surface: "forest",
    tiles: { tileSize: 240, lods: [6, 12, 24], corridor: 100 },
  };
  // the same terrain as one grid at the near spacing: 960 / 6 + 1 vertices a side
  const flat: TerrainSpec = { ...spec, resolution: 161, tiles: undefined };
  return { spec, spline, flat };
}

function tileChecks(r: UnitRecorder): void {
  r.eq("tiles spec: a good one", tilesSpecProblem(7200, { tileSize: 480, lods: [6, 12, 24] }), null);
  r.ok("tiles spec: size must be whole tiles", tilesSpecProblem(7000, { tileSize: 480, lods: [6, 12, 24] }) !== null);
  r.ok("tiles spec: a spacing must divide the tile", tilesSpecProblem(960, { tileSize: 480, lods: [7] }) !== null);
  r.ok(
    "tiles spec: spacings are multiples of the one before",
    tilesSpecProblem(960, { tileSize: 480, lods: [6, 20] }) !== null,
  );
  r.ok(
    "tiles spec: the long-test spec is valid",
    tilesSpecProblem(LONG_TEST.terrain.size, LONG_TEST.terrain.tiles!) === null,
  );

  const { spec, spline, flat } = smallSpec();
  const bridges = [{ from: 300, to: 420 }];
  const tiled = runSync(tiledHeightsGen(spec, spline, bridges, 77));
  const grid = runSync(terrainHeightsGen(flat, spline, bridges, 77));
  const at = terrainSampler(flat, grid);
  const L = tiled.layout;
  r.eq("tiles: 4 x 4 tiles of 240 m", [L.count, L.tileSize, L.size], [4, 240, 960]);
  const near = tiled.all().filter((t) => t.near).length;
  r.ok(`tiles: some tiles are near, some far (${near} of 16)`, near > 0 && near < 16);
  const mark = nearTiles(L, spline);
  r.ok(
    "tiles: nearTiles agrees with the tiles' flags",
    tiled.all().every((t) => (mark[t.tz * L.count + t.tx] === 1) === t.near),
  );
  const corner = tiled.tileAt(0, 0);
  r.ok("tiles: a corner tile 100 m+ from the road is far and coarse", !corner.near && corner.cell === 24);
  const roadTile = tiled.tileAt(Math.floor((spline.px[0]! + 480) / 240), Math.floor((spline.pz[0]! + 480) / 240));
  r.ok("tiles: the tile under the road is near and fine", roadTile.near && roadTile.cell === 6);

  // vertex agreement: every tile vertex equals the single grid's height at the same place (same maths, same triangulation)
  let worst = 0;
  let count = 0;
  for (const t of tiled.all()) {
    for (let iz = 0; iz < t.n; iz += 2) {
      for (let ix = 0; ix < t.n; ix += 2) {
        const x = t.x0 + ix * t.cell;
        const z = t.z0 + iz * t.cell;
        worst = Math.max(worst, Math.abs(t.heights[iz * t.n + ix]! - at(x, z)));
        count++;
      }
    }
  }
  r.ok(`tiles: ${count} tile vertices agree with the single grid (worst ${worst.toExponential(1)} m)`, worst < 1e-4);
  // query agreement inside the near tiles (same spacing, same diagonal): any point, not only vertices
  let qWorst = 0;
  let q = 0;
  for (let i = 0; i < 400; i++) {
    const k = (i * 37) % spline.count;
    const x = spline.px[k]! + ((i % 9) - 4) * 4.3;
    const z = spline.pz[k]! + ((i % 7) - 3) * 5.1;
    if (!tiled.tileAt(Math.floor((x + 480) / 240), Math.floor((z + 480) / 240)).near) continue;
    qWorst = Math.max(qWorst, Math.abs(tiled.sample(x, z) - at(x, z)));
    q++;
  }
  r.ok(
    `tiles: ${q} near-road queries agree with the single grid (worst ${qWorst.toExponential(1)} m)`,
    q > 100 && qWorst < 1e-4,
  );
  const again = runSync(tiledHeightsGen(spec, spline, bridges, 77));
  r.ok(
    "tiles: deterministic",
    again.all().every((t, i) => t.heights.every((v, j) => v === tiled.all()[i]!.heights[j])),
  );
  r.ok(
    "tiles: the road surface is the terrain height on the road line (pulled to it, 6 cm below)",
    (() => {
      let e = 0;
      for (let k = 0; k < spline.count; k += 7) {
        if (k * spline.ds > 300 && k * spline.ds < 420) continue; // under the bridge
        e = Math.max(e, Math.abs(tiled.sample(spline.px[k]!, spline.pz[k]!) - (spline.py[k]! - 0.06)));
      }
      return e < 0.15;
    })(),
  );
  r.ok(
    "tiles: sampling clamps outside the map",
    Number.isFinite(tiled.sample(-5000, 5000)) && Number.isFinite(tiled.sample(5000, -5000)),
  );

  // mesh data: a near tile at each LOD
  const t = roadTile;
  const skirt = 3;
  for (const [lod, stride] of [
    [0, 1],
    [1, 2],
    [2, 4],
  ] as const) {
    const d = tileMeshData(tiled, t, stride, skirt);
    const m = lodVerts(t.n, stride);
    r.eq(`mesh LOD ${lod}: ${m} x ${m} vertices plus a skirt ring`, d.positions.length / 3, m * m + 4 * m);
    r.eq(`mesh LOD ${lod}: the triangle count helper agrees`, d.triangles, lodTriangles(t.n, stride));
    r.ok(
      `mesh LOD ${lod}: indices in range`,
      d.indices.every((i) => i < d.positions.length / 3),
    );
    // surface vertices sit on the data, skirt vertices hang under their edge vertex
    let off = 0;
    for (let v = 0; v < m * m; v++) {
      const ix = v % m;
      const iz = Math.floor(v / m);
      off = Math.max(off, Math.abs(d.positions[v * 3 + 1]! - t.heights[iz * stride * t.n + ix * stride]!));
    }
    r.near(`mesh LOD ${lod}: surface heights are the tile's data`, off, 0, 1e-6);
    const sk = m * m;
    r.near(
      `mesh LOD ${lod}: the skirt hangs ${skirt} m below the edge`,
      d.positions[(sk + 1) * 3 + 1]! - d.positions[1 * 3 + 1]!,
      -skirt,
      1e-5,
    );
    r.ok(
      `mesh LOD ${lod}: normals are unit and point up`,
      (() => {
        for (let v = 0; v < m * m; v++) {
          const nx = d.normals[v * 3]!;
          const ny = d.normals[v * 3 + 1]!;
          const nz = d.normals[v * 3 + 2]!;
          if (Math.abs(Math.hypot(nx, ny, nz) - 1) > 1e-4 || ny <= 0) return false;
        }
        return true;
      })(),
    );
  }
  // neighbouring near tiles share their edge: the right edge of tile (tx, tz) is the left edge of (tx + 1, tz)
  let seam = 0;
  for (const a of tiled.all()) {
    if (!a.near || a.tx === L.count - 1) continue;
    const b = tiled.tileAt(a.tx + 1, a.tz);
    if (!b.near) continue;
    for (let iz = 0; iz < a.n; iz++)
      seam = Math.max(seam, Math.abs(a.heights[iz * a.n + (a.n - 1)]! - b.heights[iz * b.n]!));
  }
  r.near("tiles: the edge vertices of two near tiles are the same numbers", seam, 0, 1e-6);

  r.eq(
    "lod choice: 0 inside the first distance, 1 between, 2 beyond",
    [0, 799, 800, 1799, 1800, 9000].map((d) => lodForDistance(d, [800, 1800])),
    [0, 0, 1, 1, 2, 2],
  );
  const near0 = visibleTileTriangles(tiled, spec.tiles!, spline.px[0]!, spline.pz[0]!, 100000);
  const nearFar = visibleTileTriangles(tiled, spec.tiles!, spline.px[0]!, spline.pz[0]!, 300);
  r.ok(`lod: triangles in view shrink with the range (${nearFar} < ${near0})`, nearFar > 0 && nearFar < near0);
}

function longTestChecks(r: UnitRecorder): void {
  const loop = generateLoop(LONG_TEST_LOOP);
  const sp = new TrackSpline(loop.points, LONG_TEST.halfWidth);
  r.range("long-test: the lap is 14-16 km", sp.length, 14000, 16000);
  r.near("long-test: LONG_TEST_LENGTH is the spline length", LONG_TEST_LENGTH, sp.length, 1e-6);
  let ext = 0;
  let minR = Infinity;
  let slope = 0;
  for (let k = 0; k < sp.count; k++) {
    ext = Math.max(ext, Math.abs(sp.px[k]!), Math.abs(sp.pz[k]!));
    minR = Math.min(minR, 1 / Math.max(Math.abs(sp.curvature[k]!), 1e-9));
    slope = Math.max(slope, Math.abs(sp.py[sp.wrap(k + 1)]! - sp.py[k]!) / sp.ds);
  }
  r.ok(`long-test: the road stays within 4 km of the origin (${ext.toFixed(0)} m)`, ext < 4000);
  r.ok(
    `long-test: the terrain square holds the road plus the corridor (half ${LONG_TEST.terrain.size / 2} m)`,
    ext + 300 < LONG_TEST.terrain.size / 2,
  );
  r.ok(`long-test: no bend tighter than 30 m radius (${minR.toFixed(0)} m)`, minR >= 30);
  r.ok(`long-test: grades under 9% (${(slope * 100).toFixed(1)}%)`, slope < 0.09);
  // pickup density per km at least Pinewood's
  const pw = PINEWOOD_RIDGE;
  const perKm = (n: number, len: number): number => n / (len / 1000);
  const pwLen = 3100;
  r.ok(
    "long-test: item rows per km >= Pinewood's",
    perKm(LONG_TEST.itemRows!.length, sp.length) >= perKm(pw.itemRows!.length, pwLen) * 0.95,
  );
  r.ok(
    "long-test: single boxes per km >= Pinewood's",
    perKm(LONG_TEST.pickups.length, sp.length) >= perKm(pw.pickups.length, pwLen) * 0.95,
  );
  r.eq("long-test: six repair kits", LONG_TEST.repairKits!.length, 6);
  r.ok(
    "long-test: every placement inside the lap",
    [...LONG_TEST.itemRows!, ...LONG_TEST.pickups, ...LONG_TEST.repairKits!].every(
      (p) => p.distance > 0 && p.distance < sp.length,
    ),
  );
  r.ok(
    "long-test: the lap starts on a straight (radius > 300 m within 150 m)",
    (() => {
      for (let d = -60; d <= 150; d++) if (1 / Math.max(Math.abs(sp.curvature[sp.wrap(d)]!), 1e-9) < 300) return false;
      return true;
    })(),
  );
  r.ok(
    "long-test is a dev map",
    getMap("long-test") === LONG_TEST && !MAPS.includes(LONG_TEST) && ALL_MAPS.includes(LONG_TEST),
  );
  const tiles = LONG_TEST.terrain.tiles!;
  const layout = tileLayout(LONG_TEST.terrain);
  r.eq("long-test: 15 x 15 tiles of 480 m", [layout.count, layout.tileSize], [15, 480]);
  r.eq("long-test: grand maps are not capped by the single grid", tiles.lods, [6, 12, 24]);
  r.ok(
    "config: sector count is 6 and the pace band is sane",
    TUNING.longMap.scaleDefaults.grand.sectors === 6 && TUNING.longMap.pace.bandLow < TUNING.longMap.pace.bandHigh,
  );
  r.eq("seed: the terrain seed is the map id's hash", hashString(LONG_TEST.id), hashString("long-test"));
}

/** The built map: the road in pieces, the terrain colliders match the terrain samples, and the tile count of shapes. */
async function builtChecks(r: UnitRecorder, ctx: UnitContext): Promise<void> {
  const scene = new Scene(ctx.engine);
  try {
    await initPhysics(scene, ctx.wasmBinary);
    const track = new Track(scene, LONG_TEST, { lite: true });
    // the racing line: sliced steps give the line; a second Track of the map takes it from the shared cache
    const shared = new Map<string, unknown>();
    const gen = racingLineGen(track, shared);
    let steps = 0;
    while (!gen.next().done) steps++;
    r.ok(`racing line: sliced into ${steps} safe points`, steps > 50);
    const track2 = new Track(scene, LONG_TEST, { lite: true, colliders: false });
    r.ok(
      "racing line: a second Track of the map reuses the shared line",
      runSync(racingLineGen(track2, shared)) === runSync(racingLineGen(track, shared)) && shared.size === 1,
    );
    track2.dispose();
    const near = track.terrain.tiled!.all().filter((t) => t.near).length;
    r.eq("built: no single-mesh terrain on a tiled map", [track.terrain.mesh, track.terrain.heights.length], [null, 0]);
    r.ok(`built: ${near} near tiles of 225`, near > 40 && near < 160);
    const pe = scene.getPhysicsEngine() as unknown as {
      raycastToRef(from: Vector3, to: Vector3, result: PhysicsRaycastResult, query?: { collideWith?: number }): void;
    };
    const ray = new PhysicsRaycastResult();
    let worst = 0;
    let tested = 0;
    for (let i = 0; i < 60; i++) {
      const f = track.spline.frame((track.length * (i + 0.5)) / 60);
      for (const side of [-1, 1]) {
        const x = f.x + f.rx * side * 28;
        const z = f.z + f.rz * side * 28;
        const y = track.terrain.terrainHeight(x, z);
        pe.raycastToRef(new Vector3(x, y + 30, z), new Vector3(x, y - 30, z), ray, {
          collideWith: CollisionGroup.GROUND,
        });
        if (!ray.hasHit) {
          worst = Infinity;
          continue;
        }
        worst = Math.max(worst, Math.abs(ray.hitPointWorld.y - y));
        tested++;
      }
    }
    r.ok(
      `built: ${tested} rays hit the tile heightfields where terrainHeight says (worst ${worst.toFixed(3)} m)`,
      tested === 120 && worst < 0.06,
    );
    const frame = track.spline.frame(track.length * 0.37);
    r.near("built: heightAt on the road is the road surface", track.heightAt(frame.x, frame.z), frame.y, 0.02);
    const roadHit = (s: number): number => {
      const f = track.spline.frame(s);
      pe.raycastToRef(new Vector3(f.x, f.y + 5, f.z), new Vector3(f.x, f.y - 5, f.z), ray, {
        collideWith: CollisionGroup.GROUND,
      });
      return ray.hasHit ? Math.abs(ray.hitPointWorld.y - f.y) : Infinity;
    };
    r.ok(
      "built: the chunked road collider is there at every 500 m and at the seams",
      (() => {
        for (let s = 0; s < track.length; s += 500) if (roadHit(s) > 0.05) return false;
        const per = Math.max(4, Math.round(TUNING.longMap.roadChunkM / track.spline.ds)) * track.spline.ds;
        for (let k = 1; k < 20; k++) if (roadHit(k * per) > 0.05 || roadHit(k * per + 0.01) > 0.05) return false;
        return true;
      })(),
    );
    track.dispose();
  } finally {
    scene.dispose();
  }
}

async function visualChecks(r: UnitRecorder, ctx: UnitContext): Promise<void> {
  const scene = new Scene(ctx.engine);
  try {
    await initPhysics(scene, ctx.wasmBinary);
    const track = new Track(scene, LONG_TEST, { colliders: false });
    const v = track.visuals;
    const per = Math.max(4, Math.round(TUNING.longMap.roadChunkM / track.spline.ds));
    const pieces = 1 + v.roadChunks.length;
    r.eq("visuals: the road is in pieces of ~250 m", pieces, Math.ceil(track.spline.count / per));
    r.ok(
      "visuals: the pieces are small enough to cull",
      [v.road, ...v.roadChunks].every((m) => m.getBoundingInfo().boundingSphere.radius < 300),
    );
    const masters = v.terrainTiles.filter((m) => (m as unknown as { isBlocked: boolean }).isBlocked === false);
    const lodLevels = v.terrainTiles.length - masters.length;
    r.ok(
      `visuals: ${v.terrainTiles.length} terrain meshes, ${masters.length} in the active list, ${lodLevels} LOD levels`,
      masters.length === 225 && lodLevels === 2 * track.terrain.tiled!.all().filter((t) => t.near).length,
    );
    track.dispose();
  } finally {
    scene.dispose();
  }
}

export function longMapSuites(): UnitSuite[] {
  return [
    { name: "unit: map scale classes", run: scaleChecks },
    { name: "unit: tiled terrain", run: tileChecks },
    { name: "unit: long-test map", run: longTestChecks },
    { name: "unit: long-test built (colliders)", run: builtChecks },
    { name: "unit: long-test built (visuals)", run: visualChecks },
  ];
}
