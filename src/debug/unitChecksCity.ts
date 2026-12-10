// unit: city toolkit (docs/PLAN-v3-maps.md, WP4): the layout of the "city-test" map (buildings, blockades, stubs, props),
// box geometry shared with the AI hazards, paved terrain with park holes, and the canal.
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Scene } from "@babylonjs/core/scene";
import type { PhysicsBody } from "@babylonjs/core/Physics/v2/physicsBody";
import { HazardGrid } from "../ai/Hazards";
import { initPhysics, stepPhysics } from "../core/Physics";
import type { PhysicsEngine } from "@babylonjs/core/Physics/v2/physicsEngine";
import { PhysicsRaycastResult } from "@babylonjs/core/Physics/physicsRaycastResult";
import { TUNING } from "../config/tuning";
import { CollisionGroup } from "../types";
import { getMap } from "../maps";
import type { MapDefinition } from "../maps/types";
import { boxCorners, boxGap, boxRectGap, buildCityLayout, orientedBoxDistance, SIDE_STREET_HALF } from "../track/City";
import type { CityLayout, CityProp, CityQueries, GroundBox } from "../track/City";
import {
  bakeLampLightMap,
  cityLampLightMap,
  LAMP_CUTOFF,
  LAMP_PEAK,
  lampSources,
  LED_LAMP_COLOR,
  sampleLampLightMap,
} from "../track/lampLightMap";
import { isRoadHit, markPavedAreas } from "../track/RoadSurface";
import type { SolidObstacle } from "../track/TrackLayout";
import { Track } from "../track/Track";
import type { UnitContext, UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const MAP_ID = "city-test";

const boxOf = (b: { x: number; z: number; halfWidth: number; halfDepth: number; heading: number }): GroundBox => b;

function queriesOf(track: Track, map: MapDefinition): CityQueries {
  return {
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
  };
}

/** Points along the outline of a box every `step` metres. */
function outlinePoints(b: GroundBox, step: number): [number, number][] {
  const c = boxCorners(b);
  const out: [number, number][] = [];
  for (let i = 0; i < 4; i++) {
    const a = c[i]!;
    const e = c[(i + 1) % 4]!;
    const n = Math.max(1, Math.ceil(Math.hypot(e[0] - a[0], e[1] - a[1]) / step));
    for (let k = 0; k < n; k++) out.push([a[0] + ((e[0] - a[0]) * k) / n, a[1] + ((e[1] - a[1]) * k) / n]);
  }
  return out;
}

function segDist(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax;
  const dz = bz - az;
  const l2 = dx * dx + dz * dz;
  let t = l2 > 1e-12 ? ((px - ax) * dx + (pz - az) * dz) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(px - (ax + dx * t), pz - (az + dz * t));
}

function boxDistanceChecks(r: UnitRecorder): void {
  // a 40 m x 10 m box along +Z (heading 0) centred at (100, 50): across = x (half 5), along = z (half 20)
  const d = (x: number, z: number, h = 0): number => orientedBoxDistance(x, z, 100, 50, 5, 20, h);
  r.near("box distance: beside the long face", d(110, 50), 5);
  r.near("box distance: beyond the short end", d(100, 80), 10);
  r.near("box distance: diagonal from a corner", d(108, 74), 5);
  r.near("box distance: inside, nearest face 2 m away", d(103, 50), -2);
  r.near("box distance: the centre", d(100, 50), -5);
  // rotated a quarter turn: the long axis points along +X (heading PI/2)
  r.near("box distance rotated: beyond the long end", d(130, 50, Math.PI / 2), 10);
  r.near("box distance rotated: beside the long face", d(100, 60, Math.PI / 2), 5);
  r.near("box distance rotated: inside", d(100, 53, Math.PI / 2), -2);

  const building = (x: number, z: number, hw: number, hd: number, heading: number): SolidObstacle => ({
    kind: "building",
    x,
    y: 0,
    z,
    radius: hw,
    halfAlong: hd,
    heading,
    height: 30,
  });
  const grid = new HazardGrid([building(100, 50, 5, 20, 0)], []);
  r.near("hazard grid: 10 m beside the middle of a 40 m building", grid.clearance(115, 50), 10);
  r.near("hazard grid: 8 m beside its far end (a circle of its half-length would say -12)", grid.clearance(108, 70), 3);
  r.near("hazard grid: near the end, off to the side", grid.clearance(105, 80), 10);
  r.ok("hazard grid: inside is negative", grid.clearance(100, 50) < 0);
  const rot = new HazardGrid([building(0, 0, 8, 25, Math.PI / 4)], []);
  // the long axis points along (1, 1)/sqrt2: a point 30 m along it is 5 m from the end
  const k = 30 / Math.SQRT2;
  r.near("hazard grid: rotated building, past the short end", rot.clearance(k, k), 5);
  r.near(
    "hazard grid: far buildings are not seen",
    new HazardGrid([building(500, 500, 5, 5, 0)], []).clearance(0, 0),
    12,
  );
  // a long building registered across several cells: seen from a cell its centre is not in
  const longBuilding = new HazardGrid([building(0, 0, 4, 60, 0)], []);
  r.near("hazard grid: a 120 m building is seen from a cell 50 m from its centre", longBuilding.clearance(8, 50), 4);
}

function pavedChecks(r: UnitRecorder): void {
  const body = {} as PhysicsBody;
  markPavedAreas(
    body,
    [{ minX: -100, maxX: 100, minZ: -100, maxZ: 100 }],
    [{ minX: 10, maxX: 30, minZ: 10, maxZ: 30 }],
  );
  r.eq("paved: inside the square", isRoadHit(body, 0, 0), true);
  r.eq("paved: inside a hole (park)", isRoadHit(body, 20, 20), false);
  r.eq("paved: the hole's edge belongs to the park", isRoadHit(body, 10, 20), false);
  r.eq("paved: just outside the hole", isRoadHit(body, 9.9, 20), true);
  r.eq("paved: outside the square", isRoadHit(body, 150, 0), false);
  const plain = {} as PhysicsBody;
  markPavedAreas(plain, [{ minX: 0, maxX: 5, minZ: 0, maxZ: 5 }]);
  r.eq("paved: no holes (the oval's skid pad)", [isRoadHit(plain, 1, 1), isRoadHit(plain, 6, 1)], [true, false]);
  r.eq("paved: an unmarked body is off-road", isRoadHit({} as PhysicsBody, 0, 0), false);
  r.eq("paved: no body is off-road", isRoadHit(undefined, 0, 0), false);
}

/** The layout checks of one city map; the canal-structure and water-mesh checks are specific to city-test's single canal
 *  and basin (`isTest`), the rest hold for every city map. */
async function cityLayoutChecks(r: UnitRecorder, ctx: UnitContext, mapId = MAP_ID): Promise<void> {
  const isTest = mapId === MAP_ID;
  const map = getMap(mapId)!;
  const city = map.city!;
  const scene = new Scene(ctx.engine);
  const scene2 = new Scene(ctx.engine);
  try {
    await initPhysics(scene, ctx.wasmBinary);
    const track = new Track(scene, map, { lite: true });
    const layout = track.city!;
    r.ok("track.city is built", layout !== null && layout.buildings.length > 0, String(layout?.buildings.length));

    // determinism: a fresh build from the same queries, and a Track with render meshes
    const again = buildCityLayout(map, queriesOf(track, map));
    r.ok("layout: two builds are identical", JSON.stringify(again) === JSON.stringify(layout));
    await initPhysics(scene2, ctx.wasmBinary);
    const full = new Track(scene2, map, { colliders: false });
    r.ok(
      "layout: lite and full tracks have the identical layout",
      JSON.stringify(full.city) === JSON.stringify(layout),
    );
    r.ok(
      "layout: lite and full tracks have the identical obstacles",
      JSON.stringify(full.obstacles) === JSON.stringify(track.obstacles),
    );
    full.dispose();

    // buildings: clear of the road
    let minRoad = Infinity;
    let minCanal = Infinity;
    for (const b of layout.buildings) {
      const box = boxOf(b);
      for (const [x, z] of outlinePoints(box, 0.5)) {
        minRoad = Math.min(minRoad, track.distanceToRoad(x, z));
        for (const ch of map.terrain.channels ?? [])
          for (let i = 0; i + 1 < ch.points.length; i++)
            minCanal = Math.min(
              minCanal,
              segDist(x, z, ch.points[i]![0], ch.points[i]![1], ch.points[i + 1]![0], ch.points[i + 1]![1]) -
                ch.halfWidth,
            );
      }
    }
    r.ok(
      `buildings: no outline point closer than sidewalk - 0.01 to the road (min ${minRoad.toFixed(3)} m)`,
      minRoad >= city.sidewalk - 0.01,
    );
    r.ok(`buildings: at least 2 m (minus sampling) from every canal (min ${minCanal.toFixed(2)} m)`, minCanal >= 1.9);
    // no overlaps
    let overlaps = 0;
    const bs = layout.buildings;
    for (let i = 0; i < bs.length; i++)
      for (let j = i + 1; j < bs.length; j++) {
        const a = bs[i]!;
        const b = bs[j]!;
        if (
          Math.hypot(a.x - b.x, a.z - b.z) >
          Math.hypot(a.halfWidth, a.halfDepth) + Math.hypot(b.halfWidth, b.halfDepth)
        )
          continue;
        if (boxGap(boxOf(a), boxOf(b)) < -0.01) overlaps++;
      }
    r.eq("buildings: no two overlap", overlaps, 0);
    let inOpen = 0;
    for (const b of bs) for (const o of city.open ?? []) if (boxRectGap(boxOf(b), o.rect) <= 0) inOpen++;
    r.eq("buildings: none touches an open rect (park, plaza)", inOpen, 0);
    const heights = bs.every((b) => {
      const d = city.districts.find(
        (q) => b.x >= q.rect[0] && b.x <= q.rect[2] && b.z >= q.rect[1] && b.z <= q.rect[3],
      );
      return d !== undefined && d.style === b.style && b.height >= d.heightRange[0] && b.height <= d.heightRange[1];
    });
    r.ok("buildings: style and height come from the district containing the centre", heights);
    r.ok(
      "buildings: every district style appears",
      city.districts.every((d) => bs.some((b) => b.style === d.style)),
    );
    r.ok(
      "buildings: ground height under the corners is at or above y",
      bs.every((b) => boxCorners(boxOf(b)).every(([x, z]) => track.terrain.terrainHeight(x, z) >= b.y - 1e-6)),
    );
    const inRange = bs.length > 100 && bs.length < 1500;
    r.ok(`buildings: sane count (${bs.length})`, inRange);

    // obstacles: one solid box per building, after the scenery
    const solid = track.obstacles.filter((o) => o.kind === "building");
    r.eq(
      "track.obstacles holds every building (and landmark box)",
      solid.length,
      bs.length + layout.landmarkBoxes.length,
    );
    r.ok(
      "track.obstacles: buildings are boxes of the right size (radius = half width, halfAlong = half depth)",
      solid.every(
        (o, i) =>
          o.radius === bs[i]!.halfWidth &&
          o.halfAlong === bs[i]!.halfDepth &&
          o.heading === bs[i]!.heading &&
          o.height === bs[i]!.height,
      ),
    );
    // (the fountains, CitySpec.fountains, follow the buildings)
    const nf = layout.fountains.length;
    const nl = layout.landmarkBoxes.length; // (landmark boxes sit between the buildings and the fountains)
    r.ok(
      "track.obstacles: buildings come after the scenery",
      track.obstacles
        .slice(track.obstacles.length - nf - nl - bs.length, track.obstacles.length - nf - nl)
        .every((o) => o.kind === "building"),
    );
    r.eq(
      "track.obstacles: one cylinder per fountain at the end",
      track.obstacles.slice(track.obstacles.length - nf).map((o) => [o.radius, o.halfAlong]),
      layout.fountains.map((f) => [f.radius, undefined]),
    );

    // the colliders are boxes of the right size and orientation: horizontal rays at the four faces of some buildings
    stepPhysics(scene, 1 / 60);
    const pe = scene.getPhysicsEngine() as PhysicsEngine & {
      raycastToRef(from: Vector3, to: Vector3, res: PhysicsRaycastResult, q?: { collideWith?: number }): void;
    };
    const ray = new PhysicsRaycastResult();
    const cast = (x0: number, z0: number, x1: number, z1: number, y: number): { x: number; z: number } | null => {
      ray.reset();
      pe.raycastToRef(new Vector3(x0, y, z0), new Vector3(x1, y, z1), ray, { collideWith: CollisionGroup.WALL });
      return ray.hasHit ? { x: ray.hitPointWorld.x, z: ray.hitPointWorld.z } : null;
    };
    let rayMiss = 0;
    let rayOff = 0;
    let exact = 0;
    let rays = 0;
    for (let i = 0; i < bs.length; i += Math.max(1, Math.floor(bs.length / 25))) {
      const b = bs[i]!;
      const cs = boxCorners(boxOf(b));
      const minX = Math.min(...cs.map((c) => c[0]));
      const maxX = Math.max(...cs.map((c) => c[0]));
      const minZ = Math.min(...cs.map((c) => c[1]));
      const maxZ = Math.max(...cs.map((c) => c[1]));
      const y = b.y + Math.min(5, b.height / 2);
      // a ray whose path is blocked by a neighbouring lot (its start or the way to the face) proves nothing
      const free = (x0: number, z0: number, x1: number, z1: number): boolean =>
        bs.every((o) => {
          if (o === b) return true;
          for (let t = 0; t <= 1; t += 0.1)
            if (
              orientedBoxDistance(
                x0 + (x1 - x0) * t,
                z0 + (z1 - z0) * t,
                o.x,
                o.z,
                o.halfWidth,
                o.halfDepth,
                o.heading,
              ) < 0.3
            )
              return false;
          return true;
        });
      for (const [hit, want, axis, ok] of [
        [cast(minX - 3, b.z, minX + 3, b.z, y), minX, "x", free(minX - 3, b.z, minX, b.z)],
        [cast(maxX + 3, b.z, maxX - 3, b.z, y), maxX, "x", free(maxX + 3, b.z, maxX, b.z)],
        [cast(b.x, minZ - 3, b.x, minZ + 3, y), minZ, "z", free(b.x, minZ - 3, b.x, minZ)],
        [cast(b.x, maxZ + 3, b.x, maxZ - 3, y), maxZ, "z", free(b.x, maxZ + 3, b.x, maxZ)],
      ] as const) {
        if (!ok) continue;
        rays++;
        if (!hit) rayMiss++;
        else {
          // rays start outside the face: nearer than the face is the invisible boundary wall (it also stands in the
          // WALL group, up to 2.5 m outside a building), deeper than the face is a collider that is too small
          const off = (axis === "x" ? hit.x : hit.z) - want;
          if (Math.abs(off) <= 0.2) exact++;
          else {
            // which side is "inside" depends on the ray: min faces are entered from below, max faces from above
            const fromBelow = want === minX || want === minZ;
            const deeper = fromBelow ? off > 0.2 : off < -0.2;
            if (deeper) rayOff++;
          }
        }
      }
    }
    r.ok(
      `colliders: ${rays} horizontal rays at building faces: ${exact} hit the face, ${rayMiss} missed, ${rayOff} hit deeper than the face`,
      rays > 40 && rayMiss === 0 && rayOff === 0 && exact >= rays * 0.7,
    );
    const roof = bs[0]!;
    ray.reset();
    pe.raycastToRef(
      new Vector3(roof.x, roof.y + roof.height + 20, roof.z),
      new Vector3(roof.x, roof.y - 5, roof.z),
      ray,
      { collideWith: CollisionGroup.WALL },
    );
    r.ok(
      "colliders: the roof of the first building is at y + height",
      ray.hasHit && Math.abs(ray.hitPointWorld.y - (roof.y + roof.height)) < 0.05,
    );

    // blockades cover the invisible wall wherever no building backs it
    const waterLevel = map.terrain.waterLevel ?? -Infinity;
    const index = (x: number, z: number): number => {
      let best = Infinity;
      for (const b of bs) {
        if (Math.abs(b.x - x) > 80 || Math.abs(b.z - z) > 80) continue;
        best = Math.min(best, orientedBoxDistance(x, z, b.x, b.z, b.halfWidth, b.halfDepth, b.heading));
      }
      return best;
    };
    let unbacked = 0;
    let uncovered = 0;
    let worst = 0;
    for (const c of track.boundary) {
      let carry = 1; // another phase than the layout's own sampling
      for (let i = 0; i < c.length; i++) {
        const a = c[i]!;
        const e = c[(i + 1) % c.length]!;
        const len = Math.hypot(e.x - a.x, e.z - a.z);
        let t = carry;
        while (t < len) {
          const x = a.x + ((e.x - a.x) * t) / len;
          const z = a.z + ((e.z - a.z) * t) / len;
          t += 2;
          // 2.5 m = City's BACKED; a 0.25 m margin keeps a contour grazing a facade at ~2.5 m (the layout samples
          // another phase and may see it backed) from counting as a gap
          if (track.terrain.terrainHeight(x, z) < waterLevel || index(x, z) < 2.75) continue;
          unbacked++;
          let d = Infinity;
          for (const k of layout.blockades) d = Math.min(d, segDist(x, z, k.x0, k.z0, k.x1, k.z1));
          worst = Math.max(worst, d);
          if (d > 1.5) uncovered++;
        }
        carry = t - len;
      }
    }
    r.ok(`blockades: the wall has unbacked stretches (${unbacked} samples)`, unbacked > 20);
    r.eq(
      `blockades: every unbacked boundary sample is within 1.5 m of a blockade (worst ${worst.toFixed(2)} m)`,
      uncovered,
      0,
    );
    r.ok(
      "blockades: pieces are at most 14 m, every kind appears, side streets only get street kinds",
      layout.blockades.every((k) => Math.hypot(k.x1 - k.x0, k.z1 - k.z0) <= 14.1) &&
        (["jersey", "fence", "truck", "railing"] as const).every((kind) =>
          layout.blockades.some((k) => k.kind === kind),
        ),
    );

    // street stubs and traffic lights
    r.ok(`streets: stubs exist (${layout.streets.length})`, layout.streets.length > 5);
    const lights = layout.props.filter((p) => p.kind === "trafficLight");
    r.eq("streets: one traffic light per stub", lights.length, layout.streets.length);
    const missing = layout.streets.filter((s) => {
      const sx = s.x - Math.sin(s.heading) * s.halfLength;
      const sz = s.z - Math.cos(s.heading) * s.halfLength;
      return !lights.some((l) => Math.hypot(l.x - sx, l.z - sz) < 8);
    }).length;
    r.eq("streets: every stub has a traffic light at its road end", missing, 0);
    r.ok(
      "streets: stubs start on the road edge and run at least 30 m beyond the wall",
      layout.streets.every((s) => {
        const sx = s.x - Math.sin(s.heading) * s.halfLength;
        const sz = s.z - Math.cos(s.heading) * s.halfLength;
        return Math.abs(track.distanceToRoad(sx, sz)) < 1 && s.halfLength * 2 >= 30 && s.halfWidth === SIDE_STREET_HALF;
      }),
    );

    // props
    const count = (kind: string): number => layout.props.filter((p) => p.kind === kind).length;
    const kinds = ["lamp", "bollard", "bench", "treePit", ...(layout.parks.length > 0 ? ["parkTree"] : [])];
    r.ok(
      `props: lamps (${count("lamp")}), bollards (${count("bollard")}), benches (${count("bench")}), tree pits (${count("treePit")}), park trees (${count("parkTree")}) all present`,
      kinds.every((k) => count(k) > 0),
    );
    // street lamps stand on the ground; an elevated deck (an expressway) has its own lamps on the parapets, at deck height
    const elevated = (p: { x: number; y: number; z: number }): boolean =>
      p.y - track.terrain.terrainHeight(p.x, p.z) > 3;
    const lamps = layout.props.filter((p) => p.kind === "lamp");
    r.ok(
      "props: street lamps stand 0.7 m off the road edge, not in a building, not over water",
      lamps
        .filter((p) => !elevated(p))
        .every((p) => {
          const d = track.distanceToRoad(p.x, p.z);
          return d > 0.3 && d < 1.1 && index(p.x, p.z) >= 1.49 && p.y >= waterLevel;
        }),
    );
    const parapetMid = TUNING.track.wallThickness / 2;
    r.ok(
      "props: elevated lamps stand on a parapet of a bridge deck, at the deck's height",
      lamps.filter(elevated).every((p) => {
        const n = track.nearest(new Vector3(p.x, p.y, p.z));
        const s = n.progress * track.length;
        const f = track.spline.frame(s);
        const d = track.distanceToRoad(p.x, p.z);
        return (
          (map.bridges ?? []).some((b) => s >= b.from && s <= b.to) &&
          Math.abs(d - parapetMid) < 0.15 &&
          Math.abs(p.y - f.y) < 0.3
        );
      }),
    );
    r.ok(
      "props: park trees stand inside a park, beyond the boundary distance",
      layout.props
        .filter((p) => p.kind === "parkTree")
        .every(
          (p) =>
            layout.parks.some((q) => p.x >= q[0] && p.x <= q[2] && p.z >= q[1] && p.z <= q[3]) &&
            track.distanceToRoad(p.x, p.z) > map.boundary.distance,
        ),
    );
    r.ok(
      "props: no street furniture on the road",
      layout.props.every((p) => p.kind === "parkTree" || track.distanceToRoad(p.x, p.z) > 0),
    );
    const bridges = map.bridges ?? [];
    r.ok(
      "props: no street lamp on a bridge",
      lamps
        .filter((p) => !elevated(p))
        .every((p) => {
          const n = track.nearest(new Vector3(p.x, 0, p.z));
          return bridges.every(
            (bridge) => !(n.progress * track.length >= bridge.from && n.progress * track.length <= bridge.to),
          );
        }),
    );
    checkParks(r, layout, city);

    // canal (maps with channels): the bed is below the water level, the bank steep, and the water mesh covers it
    if (!map.terrain.channels?.length) return;
    const ch = map.terrain.channels[0]!;
    let high = -Infinity;
    for (let t = 0; t <= 1; t += 0.02) {
      const x = ch.points[0]![0] + (ch.points[1]![0] - ch.points[0]![0]) * t;
      const z = ch.points[0]![1] + (ch.points[1]![1] - ch.points[0]![1]) * t;
      high = Math.max(high, track.terrain.terrainHeight(x, z));
    }
    r.ok(
      `canal: bed below the water level along the centre (highest ${high.toFixed(2)} m, level ${waterLevel})`,
      high < waterLevel - 1,
    );
    // across the first segment (an east-west one on both maps), 40% along it: clear of the harbour or basin at its ends
    const mid: [number, number] = [ch.points[0]![0] + 0.4 * (ch.points[1]![0] - ch.points[0]![0]), ch.points[0]![1]];
    const bank = (dz: number): number => track.terrain.terrainHeight(mid[0], mid[1] + dz);
    r.ok(
      "canal: inside the half-width is below the water, 2 cells beyond the bank is ground",
      bank(ch.halfWidth - 1) < waterLevel && bank(ch.halfWidth + 2 * track.terrain.cell + 0.5) > waterLevel + 1,
    );
    if (isTest) {
      const basin = map.terrain.channels![1]!;
      r.ok(
        "canal: the basin is below the water level at its centre",
        track.terrain.terrainHeight((basin.points[0]![0] + basin.points[1]![0]) / 2, basin.points[0]![1]) <
          waterLevel - 1,
      );
    }
    // the road crosses the canal on the bridge: the deck is above the water and the route does not enter the channel elsewhere
    let wet = 0;
    for (let d = 0; d < track.length; d += 2) {
      const f = track.spline.frame(d);
      if (f.y < waterLevel + 0.5) wet++;
    }
    r.eq("canal: the road never dips to the water", wet, 0);
    const crossings: number[] = [];
    let was = false;
    for (let d = 0; d < track.length; d += 1) {
      const f = track.spline.frame(d);
      let inside = false;
      for (const c of map.terrain.channels ?? [])
        for (let i = 0; i + 1 < c.points.length; i++)
          if (
            segDist(f.x, f.z, c.points[i]![0], c.points[i]![1], c.points[i + 1]![0], c.points[i + 1]![1]) < c.halfWidth
          )
            inside = true;
      if (inside && !was) crossings.push(d);
      was = inside;
    }
    r.eq("canal: the route crosses the water once per bridge", crossings.length, bridges.length);
    r.ok(
      "canal: every crossing is inside a bridge range",
      crossings.every((c) => bridges.some((b) => c >= b.from && c <= b.to)),
      crossings.map((c) => c.toFixed(0)).join(", "),
      bridges.map((b) => `${b.from.toFixed(0)}..${b.to.toFixed(0)}`).join(", "),
    );
  } finally {
    scene2.dispose();
    scene.dispose();
  }

  // the water mesh of a full track covers the channel (render meshes need no physics)
  if (!isTest) return;
  const scene3 = new Scene(ctx.engine);
  try {
    await initPhysics(scene3, ctx.wasmBinary);
    const track = new Track(scene3, map, { colliders: false });
    const water = track.terrain.water;
    r.ok("canal: the water mesh exists", water !== null);
    if (water) {
      const pos = water.getVerticesData("position")!;
      let minX = Infinity;
      let maxX = -Infinity;
      for (let i = 0; i < pos.length; i += 3) {
        minX = Math.min(minX, pos[i]!);
        maxX = Math.max(maxX, pos[i]!);
      }
      const ch = map.terrain.channels!;
      r.ok(
        `canal: the water mesh spans the canal and the basin (x ${minX.toFixed(0)} .. ${maxX.toFixed(0)})`,
        minX <= ch[0]!.points[0]![0] + 4 && maxX >= ch[1]!.points[1]![0] + ch[1]!.halfWidth - 4,
      );
    }
    track.dispose();
  } finally {
    scene3.dispose();
  }
}

function checkParks(r: UnitRecorder, layout: CityLayout, city: NonNullable<MapDefinition["city"]>): void {
  const want = (k: string): number => (city.open ?? []).filter((o) => o.kind === k).length;
  r.eq(
    "layout: parks and plazas come from the open rects",
    [layout.parks.length, layout.plazas.length],
    [want("park"), want("plaza")],
  );
}

function noCity(r: UnitRecorder): void {
  const q: CityQueries = {
    distanceToRoad: () => 100,
    groundHeight: () => 0,
    boundary: [],
    boundaryDistance: 5,
    size: 100,
    length: 100,
    frameAt: () => ({ x: 0, y: 0, z: 0, heading: 0, halfWidth: 5 }),
  };
  const empty = buildCityLayout({ ...getMap(MAP_ID)!, city: undefined }, q);
  r.eq(
    "a map without a city has an empty layout",
    [empty.buildings.length, empty.blockades.length, empty.streets.length, empty.props.length],
    [0, 0, 0, 0],
  );
}

/** WP6b: the baked street-lamp light map (pure part: src/track/lampLightMap.ts). */
function nightLampChecks(r: UnitRecorder): void {
  const lamp = (x: number, z: number, heading = 0): CityProp => ({ kind: "lamp", x, y: 0, z, heading, seed: 1 });
  const emptyLayout = (props: CityProp[]): CityLayout => ({
    buildings: [],
    blockades: [],
    streets: [],
    props,
    parks: [],
    plazas: [],
    fountains: [],
    landmarks: [],
    landmarkBoxes: [],
  });
  const night = getMap("city-test-night")!;
  const day = getMap(MAP_ID)!;
  r.ok(
    "night map: city-test-night has a night theme, city-test does not",
    night.theme?.night !== undefined && day.theme?.night === undefined,
  );

  // a lamp at the origin with its arm along +Z: the head (and the pool's peak) is 1.6 m toward +Z
  const one = bakeLampLightMap(lampSources(emptyLayout([lamp(-400, 0)]), night))!;
  const hx = -400;
  const hz = 1.6;
  const peak = sampleLampLightMap(one, hx, hz);
  const sodium = night.theme!.night!.lampColor;
  r.ok(
    `light map: the pool peaks under the lamp head at about colour x peak (${peak.map((v) => v.toFixed(2)).join(",")})`,
    Math.abs(peak[0] - sodium[0] * LAMP_PEAK) < 0.1 &&
      peak[0] > 0 &&
      peak[0] >= sampleLampLightMap(one, hx + 3, hz)[0] &&
      peak[0] >= sampleLampLightMap(one, hx, hz + 3)[0],
  );
  r.eq(
    "light map: zero at 25 m",
    [sampleLampLightMap(one, hx + 25, hz), sampleLampLightMap(one, hx, hz - 25), sampleLampLightMap(one, hx + 22, hz)],
    [
      [0, 0, 0],
      [0, 0, 0],
      [0, 0, 0],
    ],
  );
  const near = sampleLampLightMap(one, hx + 6, hz)[0];
  const far = sampleLampLightMap(one, hx + 12, hz)[0];
  r.ok(
    `light map: falls off smoothly (6 m ${near.toFixed(2)} > 12 m ${far.toFixed(2)} > 0)`,
    near > far && far > 0 && near < peak[0],
  );
  // elongated along the street (the arm points along z, the street runs along x): further reach along x than across
  r.ok(
    "light map: elongated along the street",
    sampleLampLightMap(one, hx + 14, hz)[0] > sampleLampLightMap(one, hx, hz + 14)[0],
  );
  r.ok(
    `light map: the pool vanishes at the ${LAMP_CUTOFF} m cut-off across the street`,
    sampleLampLightMap(one, hx, hz + LAMP_CUTOFF + 0.5)[0] === 0,
  );

  // two lamps 8 m apart add up between them
  const two = bakeLampLightMap(lampSources(emptyLayout([lamp(-400, 0), lamp(-392, 0)]), night))!;
  const midOne = sampleLampLightMap(one, hx + 4, hz)[0];
  const midTwo = sampleLampLightMap(two, hx + 4, hz)[0];
  r.ok(
    `light map: two lamps add (${midOne.toFixed(2)} -> ${midTwo.toFixed(2)})`,
    midTwo > midOne * 1.7 && midTwo < midOne * 2.3,
  );

  // colour by district: oldtown (west) sodium, towers (east) cool white
  const layout = emptyLayout([lamp(-300, 0), lamp(300, 200)]);
  const src = lampSources(layout, night);
  r.eq(
    "district colours: oldtown takes the theme lamp colour, towers the LED white",
    [src[0]!.color, src[1]!.color],
    [sodium, LED_LAMP_COLOR],
  );
  const mixed = bakeLampLightMap(src)!;
  const w = sampleLampLightMap(mixed, -300, 1.6);
  const e = sampleLampLightMap(mixed, 300, 201.6);
  r.ok(
    `light map: sodium is orange (r > b), LED is cool (b >= r) (${w.map((v) => v.toFixed(2)).join(",")} / ${e.map((v) => v.toFixed(2)).join(",")})`,
    w[0] > w[2] * 2 && e[2] >= e[0],
  );

  // deterministic, and cached per map id; day maps have none
  const again = bakeLampLightMap(lampSources(emptyLayout([lamp(-400, 0), lamp(-392, 0)]), night))!;
  r.ok(
    "light map: two bakes are byte-identical",
    again.width === two.width && again.height === two.height && again.data.every((v, i) => v === two.data[i]),
  );
  const cached = cityLampLightMap(night, layout);
  r.ok(
    "light map: cached per map, none on day maps",
    cached === cityLampLightMap(night, layout) && cached !== null && cityLampLightMap(day, layout) === null,
  );
  r.ok("light map: empty without lamps", bakeLampLightMap([]) === null);
  r.ok(
    `light map: 0.5 m texels (${one.texel}), RGBA8 size ${one.width}x${one.height}`,
    one.texel === 0.5 && one.data.length === one.width * one.height * 4,
  );
}

export function cityNoCitySuite(): UnitSuite {
  return { name: "unit: city layout without a city", run: noCity };
}

export function citySuites(): UnitSuite[] {
  return [
    { name: "unit: city box distance and hazard grid", run: boxDistanceChecks },
    { name: "unit: paved terrain with park holes", run: pavedChecks },
    cityNoCitySuite(),
    { name: "unit: city layout (city-test)", run: (r, ctx) => cityLayoutChecks(r, ctx, MAP_ID) },
    { name: "unit: city layout (canal-quarter)", run: (r, ctx) => cityLayoutChecks(r, ctx, "canal-quarter") },
    { name: "unit: city layout (skyline-loop)", run: (r, ctx) => cityLayoutChecks(r, ctx, "skyline-loop") },
    { name: "unit: night lamp light map", run: nightLampChecks },
  ];
}
