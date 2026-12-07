// Track: the generic spline track built from a MapDefinition. Implements TrackLayout (queries for
// gameplay, AI and race logic) and owns the scene objects (road, terrain, barriers, ...).
//
// nearest() is called every tick for every car (plus the AI and the debug snapshot): it uses a coarse
// 16 m spatial grid over the ~1 m frames (cost: a handful of cells, ~100-200 distance checks), or a
// +-48 frame window around an optional hint, then refines on the polyline. Deterministic, no allocation
// besides the result.
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import type { Scene } from "@babylonjs/core/scene";
import { TUNING } from "../config/tuning";
import type { ArcRange, MapDefinition, TrackPlacement } from "../maps/types";
import { solidPlacement } from "../scenery/Placement";
import type { Spot } from "../types";
import { computeBoundary } from "./Boundary";
import { buildCityLayout, FOUNTAIN_RIM_HEIGHT } from "./City";
import type { CityLayout } from "./City";
import type { BoundaryContour, BoundarySource } from "./Boundary";
import { generateCheckpoints } from "./Checkpoints";
import { allPickupPlacements } from "./placements";
import { inRampGap, rampFrameOf, rampGap, rampTopHeight } from "./rampFlight";
import type { RampFrame, RampGap } from "./rampFlight";
import { Ramps } from "./Ramps";
import { ObstacleColliders } from "./Obstacles";
import { hashString, Terrain } from "./Terrain";
import { TrackBuilder } from "./TrackBuilder";
import type { TrackVisuals } from "./TrackBuilder";
import type { Checkpoint, NearestResult, RampPose, SolidObstacle, TrackLayout } from "./TrackLayout";
import { newHit, roadSurfaceHeight, TrackSpline, WAYPOINT_STEP } from "./TrackSpline";
import type { RoadHit } from "./TrackSpline";

export interface TrackOptions {
  /** Headless: skip render-only meshes (lines, kerbs, barrier/terrain visuals, water). Physics is identical. */
  lite?: boolean;
  /** false: visuals only, no Havok bodies (the scene needs no physics). Default true. */
  colliders?: boolean;
  /** false: the map's parked dummy spots are left out (empty `dummySpots`), so nothing (e.g. the AI racing line)
   *  plans around cars that are not there. Default true. */
  dummies?: boolean;
}

/** Contours are a pure function of the map: computed once per map id and shared by every Track of it. */
const boundaryByMap = new Map<string, BoundaryContour[]>();
function cachedBoundary(mapId: string, src: BoundarySource, distance: number): BoundaryContour[] {
  let c = boundaryByMap.get(mapId);
  if (!c) {
    c = computeBoundary(src, distance);
    boundaryByMap.set(mapId, c);
  }
  return c;
}

/** The city layout is a pure function of the map too (and costs a few hundred ms): built once per map id. */
const cityByMap = new Map<string, CityLayout>();

export class Track implements TrackLayout {
  readonly mapId: string;
  readonly waypoints: Vector3[] = [];
  readonly length: number;
  readonly halfWidth: number;
  readonly spawn: Spot;
  readonly dummySpots: Spot[] = [];
  readonly pickupSpots: Vector3[] = [];
  /** Per pickupSpots entry: metres above the road surface (TrackPlacement.height; > 0 = air box). */
  readonly pickupHeights: number[] = [];
  readonly boostPadSpots: Spot[] = [];
  readonly ramps: RampPose[] = [];
  readonly bridges: ArcRange[];
  /** Per `ramps` entry: the ramp's rigid frame (src/track/rampFlight.ts), for its top surface and flight maths. */
  readonly rampFrames: RampFrame[] = [];
  /** Drawbridge deck gaps (RampSpec.gap, src/track/rampFlight.ts rampGap): no road there (heightAt, road collider). */
  readonly rampGaps: RampGap[] = [];
  readonly shadowCasters: AbstractMesh[] = [];
  readonly visuals: TrackVisuals;
  readonly spline: TrackSpline;
  readonly terrain: Terrain;
  readonly checkpoints: Checkpoint[];
  readonly boundary: BoundaryContour[];
  readonly obstacles: SolidObstacle[];
  /** City maps (MapDefinition.city): buildings, blockades, side streets and props (src/track/City.ts); else null. */
  readonly city: CityLayout | null;

  private readonly spawnPlacement: TrackPlacement;
  private readonly builder: TrackBuilder;
  private obstacleColliders: ObstacleColliders | null = null;
  private readonly rampObjects: Ramps;
  private readonly hit = newHit();
  private readonly hits: RoadHit[] = [];

  constructor(scene: Scene, map: MapDefinition, opts: TrackOptions = {}) {
    this.mapId = map.id;
    this.halfWidth = map.halfWidth;
    const sp = new TrackSpline(map.controlPoints, map.halfWidth);
    this.spline = sp;
    this.length = sp.length;
    for (let i = 0; i < sp.count; i += WAYPOINT_STEP) {
      this.waypoints.push(new Vector3(sp.px[i]!, sp.py[i]!, sp.pz[i]!));
    }
    const bridges = map.bridges ?? [];
    this.bridges = bridges.map((b) => ({ from: b.from, to: b.to }));
    this.terrain = new Terrain(scene, map.terrain, sp, bridges, hashString(map.id), {
      lite: opts.lite,
      colliders: opts.colliders,
      parks: (map.city?.open ?? [])
        .filter((o) => o.kind === "park")
        .map((o) => ({ minX: o.rect[0], minZ: o.rect[1], maxX: o.rect[2], maxZ: o.rect[3] })),
    });
    // the boundary needs distanceToRoad (spline + terrain only), so it is ready before the builder
    this.boundary = cachedBoundary(
      map.id,
      {
        size: map.terrain.size,
        distanceToRoad: (x, z) => this.distanceToRoad(x, z),
      },
      map.boundary.distance,
    );
    for (const r of map.ramps ?? []) {
      const g = rampGap(r);
      if (g) this.rampGaps.push(g);
    }
    this.builder = new TrackBuilder(scene, sp, bridges, map.barriers ?? true, this.terrain, {
      gaps: this.rampGaps,
      lite: opts.lite,
      colliders: opts.colliders,
      boundary: { contours: this.boundary, height: map.boundary.height ?? 8 },
      kerbStyle: map.city ? "curb" : "rumble",
    });
    this.visuals = this.builder.visuals;
    this.shadowCasters.push(...this.builder.shadowCasters);

    this.spawnPlacement = map.spawn;
    this.spawn = this.placement(map.spawn);
    if (opts.dummies !== false) for (const d of map.dummies) this.dummySpots.push(this.placement(d));
    const downGradeAt = (d: number): number => {
      const f = sp.frame(d);
      return -f.ty / Math.max(1e-6, Math.hypot(f.tx, f.tz));
    };
    for (const p of allPickupPlacements(map, TUNING.pickup.rowSpacing, downGradeAt)) {
      const pos = this.placement(p).position;
      pos.y += p.height ?? 0;
      this.pickupSpots.push(pos);
      this.pickupHeights.push(p.height ?? 0);
    }
    for (const r of map.ramps ?? []) {
      this.ramps.push({ spec: r, lip: this.spotAt(r.distance, r.lateral) });
      this.rampFrames.push(rampFrameOf(r, sp.frame(r.distance)));
    }
    this.rampObjects = new Ramps(scene, this.rampFrames, { lite: opts.lite, colliders: opts.colliders });
    this.visuals.ramps.push(...this.rampObjects.tops);
    this.shadowCasters.push(...this.rampObjects.shadowCasters);
    for (const p of map.boostPads) this.boostPadSpots.push(this.placement(p));
    this.checkpoints = generateCheckpoints(sp, map);
    // solid trees and rocks: pure placement (identical headless and in the browser), one static compound
    // a copy: the solid placement is memoised per map, and the city buildings are appended below
    this.obstacles = [...solidPlacement(this, map, (x, z) => this.terrain.terrainHeight(x, z)).obstacles];
    this.city = null;
    if (map.city) {
      let layout = cityByMap.get(map.id);
      if (!layout) {
        layout = buildCityLayout(map, {
          distanceToRoad: (x, z) => this.distanceToRoad(x, z),
          groundHeight: (x, z) => this.terrain.terrainHeight(x, z),
          boundary: this.boundary,
          boundaryDistance: map.boundary.distance,
          size: map.terrain.size,
          length: this.length,
          frameAt: (d) => {
            const f = sp.frame(d);
            return { x: f.x, y: f.y, z: f.z, heading: f.heading, halfWidth: f.hw };
          },
        });
        cityByMap.set(map.id, layout);
      }
      this.city = layout;
      for (const b of layout.buildings)
        this.obstacles.push({
          kind: "building",
          x: b.x,
          y: b.y,
          z: b.z,
          radius: b.halfWidth,
          halfAlong: b.halfDepth,
          heading: b.heading,
          height: b.height,
        });
      // fountains: a round basin is a cylinder collider (a "rock" without halfAlong: ObstacleColliders builds a vertical
      // cylinder of `radius`, ai/Hazards a circle of `radius`), after the buildings
      for (const f of layout.fountains)
        this.obstacles.push({ kind: "rock", x: f.x, y: f.y, z: f.z, radius: f.radius, height: FOUNTAIN_RIM_HEIGHT });
    }
    if (opts.colliders !== false) this.obstacleColliders = new ObstacleColliders(scene, this.obstacles);
  }

  private placement(p: TrackPlacement): Spot {
    return this.spotAt(p.distance, p.lateral, p.headingOffset ?? 0);
  }

  /**
   * Start grid slot `slot` of a race with `count` racers. One racer starts exactly at `spawn`; with 2+ the grid is
   * two-wide behind the spawn distance (TUNING.race.grid): row floor(slot / 2), left (even slots) or right (odd,
   * staggered back). Pure and deterministic.
   */
  gridSpot(slot: number, count: number): Spot {
    const p = this.spawnPlacement;
    if (count <= 1) return this.spawn;
    const g = TUNING.race.grid;
    const row = Math.floor(slot / 2);
    const right = slot % 2 === 1;
    return this.spotAt(
      p.distance - row * g.rowSpacing - (right ? g.stagger : 0),
      p.lateral + (right ? g.lateralOffset : -g.lateralOffset),
      p.headingOffset ?? 0,
    );
  }

  nearest(position: Vector3, hint?: number): NearestResult {
    const sp = this.spline;
    const K = sp.count;
    const { i } = sp.nearestFrame3D(
      position.x,
      position.y,
      position.z,
      hint === undefined ? undefined : hint * WAYPOINT_STEP,
    );
    const hit = sp.project(position.x, position.z, i, this.hit);
    let f = hit.i + hit.t;
    if (f >= K) f -= K;
    return {
      index: Math.round(f / WAYPOINT_STEP) % this.waypoints.length,
      distance: hit.dist,
      lateral: hit.lateral,
      progress: f / K,
      heading: Math.atan2(hit.dirX, hit.dirZ),
      height: hit.y,
    };
  }

  halfWidthAt(index: number): number {
    return this.spline.hw[this.spline.wrap(index * WAYPOINT_STEP)]!;
  }

  heightAt(x: number, z: number, nearY?: number): number {
    const sp = this.spline;
    const n = sp.roadHits(x, z, sp.maxHalfWidth, this.hits);
    let best = this.terrain.terrainHeight(x, z);
    for (let q = 0; q < n; q++) {
      const h = this.hits[q]!;
      if (Math.abs(h.lateral) > h.hw) continue;
      if (this.inGap(h.s, h.lateral)) continue;
      const y = roadSurfaceHeight(h, h.lateral);
      if (nearY === undefined ? y > best : Math.abs(y - nearY) < Math.abs(best - nearY)) best = y;
    }
    for (const fr of this.rampFrames) {
      const y = rampTopHeight(fr, x, z);
      if (y === null) continue;
      if (nearY === undefined ? y > best : Math.abs(y - nearY) < Math.abs(best - nearY)) best = y;
    }
    return best;
  }

  /** True when the road point (lap distance s, lateral) lies in a drawbridge deck gap (no deck: heightAt skips it). */
  inGap(s: number, lateral: number): boolean {
    for (const g of this.rampGaps) if (inRampGap(g, s, lateral, this.length)) return true;
    return false;
  }

  distanceToRoad(x: number, z: number): number {
    const sp = this.spline;
    const n = sp.roadHits(x, z, sp.maxHalfWidth + 24, this.hits);
    if (n > 0) {
      let best = Infinity;
      for (let q = 0; q < n; q++) {
        const h = this.hits[q]!;
        best = Math.min(best, h.dist - h.hw);
      }
      return best;
    }
    const { i } = sp.nearestFrame3D(x, 0, z, undefined, 0, true);
    const h = sp.project(x, z, i, this.hit);
    return h.dist - h.hw;
  }

  spotAt(distance: number, lateral: number, headingOffset = 0): Spot {
    const f = this.spline.frame(distance);
    return {
      position: new Vector3(f.x + f.rx * lateral, f.y + f.ry * lateral, f.z + f.rz * lateral),
      heading: f.heading + headingOffset,
    };
  }

  dispose(): void {
    this.obstacleColliders?.dispose();
    this.obstacleColliders = null;
    this.rampObjects.dispose();
    this.builder.dispose();
    this.terrain.dispose();
  }
}
