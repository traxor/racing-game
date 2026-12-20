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
import { peakRoadWetness } from "../effects/rainMath";
import type {
  ArcRange,
  ArenaSpec,
  MapDefinition,
  RoadSurfaceKind,
  SurfaceRange,
  TrackPlacement,
  TunnelSpec,
} from "../maps/types";
import { surfaceAtDistance, tunnelDepthAt } from "./arcRanges";
import { makePause, runSliced, runSync, scaled } from "../core/slicing";
import type { BuildPacing, Sliced } from "../core/slicing";
import { solidPlacementSliced } from "../scenery/Placement";
import type { PlacementTrack, SolidPlacement } from "../scenery/Placement";
import type { Spot } from "../types";
import { blockedField, computeBoundaryGen } from "./Boundary";
import { buildCityLayoutGen, FOUNTAIN_RIM_HEIGHT } from "./City";
import type { CityLayout } from "./City";
import { bayHeight } from "./containerYard";
import type { BoundaryContour, BoundarySource } from "./Boundary";
import { generateCheckpoints, openSkyGates } from "./Checkpoints";
import { allPickupPlacements } from "./placements";
import { inRampGap, rampFrameOf, rampGap, rampTopHeight } from "./rampFlight";
import { jumpGaps, jumpTerrainRanges, jumpZones, planJumps } from "./jumps";
import type { JumpPlan } from "./jumps";
import type { RampFrame, RampGap } from "./rampFlight";
import { Ramps } from "./Ramps";
import { ObstacleColliders } from "./Obstacles";
import { PostMarkers, postObstacle } from "./Posts";
import { buildIceSheet, iceMarkerSpots, iceSheetCovers, iceSheetHeight } from "./IceSheet";
import type { IceLaneFrame, IceSheetGrid } from "./IceSheet";
import { IceSheetObjects } from "./IceSheetBuilder";
import { onAnyRoad, selfCrossings } from "./roadOutline";
import { arrayGrid, clearRoadGen } from "./clearRoad";
import { hashString, Terrain, terrainHeightsGen, terrainSampler, tunnelGround } from "./Terrain";
import { tiledHeightsGen } from "./TerrainTiles";
import type { TiledHeights } from "./TerrainTiles";
import { TrackBuilder } from "./TrackBuilder";
import { TunnelBuilder } from "./TunnelBuilder";
import { airportSolids } from "./airportSolids";
import { capHalfWidth, tunnelDims, tunnelZone } from "./Tunnel";
import type { TrackVisuals } from "./TrackBuilder";
import type { BranchInfo, Checkpoint, NearestResult, RampPose, SolidObstacle, TrackLayout } from "./TrackLayout";
import {
  arcOfLap,
  barriersWithGaps,
  branchLengthProblem,
  branchProblem,
  buildBranch,
  forkBarrierCuts,
  mapToLap,
  MAIN_ROUTE_ID,
  pairGates,
} from "./branches";
import type { BranchRoute } from "./branches";
import { RoadNet } from "./RoadNet";
import { newHit, roadSurfaceHeight, TrackSpline, WAYPOINT_STEP } from "./TrackSpline";
import type { Frame, RoadHit } from "./TrackSpline";
import { combineExclusions, setPieceExclusion, setPieceObstacles } from "./setPieces";

export interface TrackOptions {
  /** Headless: skip render-only meshes (lines, kerbs, barrier/terrain visuals, water). Physics is identical. */
  lite?: boolean;
  /** false: visuals only, no Havok bodies (the scene needs no physics). Default true. */
  colliders?: boolean;
  /** false: the map's parked dummy spots are left out (empty `dummySpots`), so nothing (e.g. the AI racing line)
   *  plans around cars that are not there. Default true. */
  dummies?: boolean;
  /** Browser: a store for the pure heavy data of a map (terrain heights, keyed by map id), so a second Track of the same
   *  map (the race after the menu backdrop, a restart) skips recomputing it. Entries are shared and read-only. The
   *  headless sim passes none. */
  dataCache?: Map<string, unknown>;
  /** Tiled terrain (TerrainSpec.tiles): the finest render LOD built (a phone's grand-map profile passes 1). Default 0. */
  terrainMinLod?: number;
}

/** BoundarySpec.wallWater: water within this many metres of a bridge deck's edge (and of its ends) is not walled (the parapets are). */
const BRIDGE_WATER_OPEN = 4;

/** Contours are a pure function of the map: computed once per map id and shared by every Track of it. */
const boundaryByMap = new Map<string, BoundaryContour[]>();
function* cachedBoundary(mapId: string, src: BoundarySource, distance: number): Sliced<BoundaryContour[]> {
  let c = boundaryByMap.get(mapId);
  if (!c) {
    c = yield* computeBoundaryGen(src, distance);
    boundaryByMap.set(mapId, c);
  }
  return c;
}

/** The city layout is a pure function of the map too (and costs a few hundred ms): built once per map id. */
const cityByMap = new Map<string, CityLayout>();

function waypointsOf(sp: TrackSpline): Vector3[] {
  const out: Vector3[] = [];
  for (let i = 0; i < sp.count; i += WAYPOINT_STEP) out.push(new Vector3(sp.px[i]!, sp.py[i]!, sp.pz[i]!));
  return out;
}

/** Scenery exclusion around the tunnels (Placement `noScenery`): inside a tunnel zone (the range and its cuttings) within
 *  the cap's half-width plus a 2 m margin of the centre line nothing grows (the trench floor and the cap are no place for
 *  trees). Undefined for a map without tunnels. */
export function tunnelExclusion(
  sp: TrackSpline,
  tunnels: readonly TunnelSpec[],
  cell: number,
): ((x: number, z: number) => boolean) | undefined {
  if (tunnels.length === 0) return undefined;
  const dims = tunnels.map(tunnelDims);
  const hits: RoadHit[] = [];
  // bounding box of every frame in a zone, grown by the widest reach: most scenery candidates are rejected by it
  let x0 = Infinity;
  let x1 = -Infinity;
  let z0 = Infinity;
  let z1 = -Infinity;
  for (let i = 0; i < sp.count; i++) {
    if (tunnelZone(tunnels, i * sp.ds, sp.length).w <= 0) continue;
    x0 = Math.min(x0, sp.px[i]!);
    x1 = Math.max(x1, sp.px[i]!);
    z0 = Math.min(z0, sp.pz[i]!);
    z1 = Math.max(z1, sp.pz[i]!);
  }
  const reach = sp.maxHalfWidth + 8 + 2.5 * cell + 6 + 2;
  return (x, z) => {
    if (x < x0 - reach || x > x1 + reach || z < z0 - reach || z > z1 + reach) return false;
    const n = sp.roadHits(x, z, sp.maxHalfWidth + 40, hits);
    for (let q = 0; q < n; q++) {
      const h = hits[q]!;
      const zone = tunnelZone(tunnels, h.s, sp.length);
      if (zone.w <= 0) continue;
      if (Math.abs(h.lateral) <= capHalfWidth(h.hw, dims[zone.index]!, cell) + 2) return true;
    }
    return false;
  };
}

/** The pure, expensive part of a Track (no scene): everything a `Track` is built on. */
export interface TrackPrep {
  spline: TrackSpline;
  /** Terrain heights (read-only, may be shared through TrackOptions.dataCache). */
  heights: Float32Array;
  /** Tiled terrain (TerrainSpec.tiles): the tiles' heights (`heights` is then empty); null for a single-grid map. */
  tiled: TiledHeights | null;
  boundary: BoundaryContour[];
  /** The boundary's blocked field (> 0 blocked): tells the wall which side of a contour is outward. */
  blocked: (x: number, z: number) => number;
  solid: SolidPlacement;
  city: CityLayout | null;
  /** Route branches (v31 WP4b; empty on an ordinary map) and the road queries over the main road and them. */
  branches: BranchRoute[];
  net: RoadNet;
}

/**
 * Computes a map's TrackPrep as a resumable computation (core/slicing.ts): spline, terrain heights, boundary contours,
 * solid scenery placement and the city layout, each time-sliceable. The module-level per-map memos (boundary, solid
 * placement, city layout) and `opts.dataCache` (heights) make a repeat of the same map almost free. `new Track(...)`
 * runs this synchronously when no prep is given, so sync and sliced Tracks are identical.
 */
export function* prepareTrack(map: MapDefinition, opts: Pick<TrackOptions, "dataCache"> = {}): Sliced<TrackPrep> {
  const spline = new TrackSpline(map.controlPoints, map.halfWidth);
  const branchSpecs = map.branches ?? [];
  if (branchSpecs.length > 0) {
    const bad = branchProblem(branchSpecs, spline.length);
    if (bad) throw new Error(`map ${map.id}: ${bad}`);
  }
  const branches = branchSpecs.map((b, i) => buildBranch(b, i, spline, map.halfWidth));
  const lenBad = branchLengthProblem(branches);
  if (lenBad) throw new Error(`map ${map.id}: ${lenBad}`);
  const net = new RoadNet(spline, branches);
  const bridges = [...(map.bridges ?? []), ...jumpTerrainRanges(map)]; // a mandatory jump's chasm is cut like a bridge
  yield 0.02;
  const heightsKey = `terrainHeights:${map.id}`;
  let heights = opts.dataCache?.get(heightsKey) as Float32Array | undefined;
  let tiled: TiledHeights | null = null;
  if (map.terrain.tiles) {
    // tiled terrain: the tiles' heights stand in for the single grid
    tiled = (opts.dataCache?.get(heightsKey) as TiledHeights | undefined) ?? null;
    if (!tiled) {
      tiled = yield* scaled(
        tiledHeightsGen(map.terrain, spline, bridges, hashString(map.id), {
          tunnels: map.tunnels,
          net: branches.length > 0 ? net : undefined,
        }),
        0.02,
        0.3,
      );
      opts.dataCache?.set(heightsKey, tiled);
    }
    heights = new Float32Array(0);
  } else if (!heights) {
    heights = yield* scaled(
      terrainHeightsGen(
        map.terrain,
        spline,
        bridges,
        hashString(map.id),
        map.tunnels,
        branches.length > 0 ? net : undefined,
      ),
      0.02,
      0.3,
    );
    opts.dataCache?.set(heightsKey, heights);
  }
  const ground = tiled ? (x: number, z: number): number => tiled!.sample(x, z) : terrainSampler(map.terrain, heights!);
  const hits: RoadHit[] = [];
  const distanceToRoad = (x: number, z: number): number => net.distanceToRoad(x, z, hits);
  const roadArc = (x: number, z: number): number => net.roadArc(x, z, hits);
  const areas = map.boundary.areas;
  // BoundarySpec.areas: an open rectangle is as good as road for the wall (distance to its edge, 0 inside)
  const boundaryDistance =
    areas && areas.length > 0
      ? (x: number, z: number): number => {
          let d = distanceToRoad(x, z);
          for (const r of areas) {
            const dx = Math.max(r.minX - x, 0, x - r.maxX);
            const dz = Math.max(r.minZ - z, 0, z - r.maxZ);
            d = Math.min(d, Math.hypot(dx, dz));
          }
          return d;
        }
      : distanceToRoad;
  const boundarySrc: BoundarySource = {
    size: map.terrain.size,
    distanceToRoad: boundaryDistance,
    ranges: map.boundary.ranges,
    roadArc,
    length: spline.length,
  };
  if (map.boundary.wallWater && map.terrain.waterLevel !== undefined) {
    const waterLevel = map.terrain.waterLevel;
    // beside a bridge (and its abutments) the parapets wall the water off: no boundary wall there, or the shore contour
    // next to the deck edge would stand on the road
    const nearBridge = (x: number, z: number): boolean => {
      if (distanceToRoad(x, z) > BRIDGE_WATER_OPEN) return false;
      const s = roadArc(x, z);
      return bridges.some((b) => s >= b.from - BRIDGE_WATER_OPEN && s <= b.to + BRIDGE_WATER_OPEN);
    };
    boundarySrc.isWater = (x, z) => ground(x, z) < waterLevel && !nearBridge(x, z);
  }
  const boundary = yield* scaled(cachedBoundary(map.id, boundarySrc, map.boundary.distance), 0.3, 0.45);
  const cell = tiled ? tiled.nearCell : map.terrain.size / (Math.max(2, Math.round(map.terrain.resolution)) - 1);
  const pt: PlacementTrack = {
    waypoints:
      branches.length > 0
        ? [...waypointsOf(spline), ...branches.flatMap((b) => waypointsOf(b.spline))]
        : waypointsOf(spline),
    halfWidth: map.halfWidth,
    distanceToRoad,
    heightAt: ground,
    noScenery: combineExclusions(tunnelExclusion(spline, map.tunnels ?? [], cell), setPieceExclusion(map)),
  };
  const solid = yield* scaled(solidPlacementSliced(pt, map, ground), 0.45, 0.8);
  let city: CityLayout | null = null;
  if (map.city) {
    city = cityByMap.get(map.id) ?? null;
    if (!city) {
      city = yield* scaled(
        buildCityLayoutGen(map, {
          distanceToRoad,
          groundHeight: ground,
          boundary,
          boundaryDistance: map.boundary.distance,
          size: map.terrain.size,
          length: spline.length,
          frameAt: (d) => {
            const f = spline.frame(d);
            return { x: f.x, y: f.y, z: f.z, heading: f.heading, halfWidth: f.hw };
          },
          noProps: tunnelExclusion(spline, map.tunnels ?? [], cell),
          onRoad: (x, y, z) => onAnyRoad(net.splines, x, y, z),
        }),
        0.8,
        1,
      );
      cityByMap.set(map.id, city);
    }
  }
  const blocked = (x: number, z: number): number => blockedField(boundarySrc, map.boundary.distance, x, z);
  return { spline, heights: heights!, tiled, boundary, blocked, solid, city, branches, net };
}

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
  /** Repair kits (MapDefinition.repairKits), road surface points. */
  readonly repairKitSpots: Vector3[] = [];
  readonly ramps: RampPose[] = [];
  readonly bridges: (ArcRange & { lineMargin?: number })[];
  readonly surfaces: SurfaceRange[];
  /** The road's peak wetness 0..1 on a rain map (TrackLayout.rainWetness). */
  readonly rainWetness: number;
  readonly tunnels: TunnelSpec[];
  /** Per `ramps` entry: the ramp's rigid frame (src/track/rampFlight.ts), for its top surface and flight maths. */
  readonly rampFrames: RampFrame[] = [];
  /** Per ramp: false for a `whileJump` kicker whose jump is off (no collider, no look, no height). */
  private readonly rampOn: boolean[] = [];
  /** Drawbridge deck gaps (RampSpec.gap, src/track/rampFlight.ts rampGap): no road there (heightAt, road collider). */
  readonly rampGaps: RampGap[] = [];
  /** Mandatory jumps resolved on this track (MapDefinition.jumps, src/track/jumps.ts); empty on most maps. */
  readonly jumps: JumpPlan[];
  readonly shadowCasters: AbstractMesh[] = [];
  readonly visuals: TrackVisuals;
  readonly spline: TrackSpline;
  /** v31 WP4b: the route branches, their piece-aware road queries and the branch info for the consumers (the minimap, the AI). */
  readonly net: RoadNet;
  readonly branchRoutes: readonly BranchRoute[];
  readonly branches: BranchInfo[] = [];
  private readonly branchBuilders: TrackBuilder[] = [];
  /** Course phases (v31 WP4a): surface kinds set during the race, latest last (`piece` -1: every route). */
  private readonly surfaceOverrides: { from: number; to: number; kind: RoadSurfaceKind; piece: number }[] = [];
  readonly terrain: Terrain;
  readonly checkpoints: Checkpoint[];
  readonly boundary: BoundaryContour[];
  readonly obstacles: SolidObstacle[];
  /** City maps (MapDefinition.city): buildings, blockades, side streets and props (src/track/City.ts); else null. */
  readonly city: CityLayout | null;
  /** Scenery exclusion around the tunnels (Placement `noScenery`); undefined for a map without tunnels. */
  readonly noScenery: ((x: number, z: number) => boolean) | undefined;

  private readonly spawnPlacement: TrackPlacement;
  /** The map's battle arena (v40): its spawns are the grid. */
  private readonly arenaSpec: ArenaSpec | undefined;
  /** The map's battle arena, if it is one (TrackLayout.arena). */
  get arena(): ArenaSpec | undefined {
    return this.arenaSpec;
  }
  private readonly builder: TrackBuilder;
  private readonly tunnelBuilder: TunnelBuilder | null = null;
  private obstacleColliders: ObstacleColliders | null = null;
  private postMarkers: PostMarkers | null = null;
  /** Frozen lake (TerrainSpec.frozen): the ice sheet's heights and scene objects; null otherwise. */
  readonly iceSheet: IceSheetGrid | null;
  private iceSheetObjects: IceSheetObjects | null = null;
  private readonly rampObjects: Ramps;
  private deferredFill: { scene: Scene; obstacles: SolidObstacle[] } | null = null;
  private readonly hit = newHit();
  private readonly hits: RoadHit[] = [];

  /**
   * `prep` is the pure heavy part (spline, terrain heights, boundary, solid placement, city layout: `prepareTrack`);
   * without it the constructor computes it synchronously. `Track.createAsync` computes it time-sliced first.
   */
  constructor(scene: Scene, map: MapDefinition, opts: TrackOptions = {}, prep?: TrackPrep, deferColliders = false) {
    const pre = prep ?? runSync(prepareTrack(map, opts));
    this.mapId = map.id;
    this.halfWidth = map.halfWidth;
    const sp = pre.spline;
    this.spline = sp;
    this.net = pre.net;
    this.branchRoutes = pre.branches;
    this.length = sp.length;
    this.waypoints.push(...waypointsOf(sp));
    const bridges = map.bridges ?? [];
    this.bridges = bridges.map((b) => ({ from: b.from, to: b.to, lineMargin: b.lineMargin }));
    this.surfaces = (map.surfaces ?? []).map((s) => ({ ...s }));
    this.rainWetness = peakRoadWetness(map.theme?.weather?.rain);
    this.tunnels = (map.tunnels ?? []).map((t) => ({ ...t }));
    this.terrain = new Terrain(scene, map.terrain, sp, [...bridges, ...jumpTerrainRanges(map)], hashString(map.id), {
      lite: opts.lite,
      colliders: opts.colliders,
      heights: pre.heights,
      tiled: pre.tiled ?? undefined,
      minLod: opts.terrainMinLod,
      roads: pre.net.splines,
      tunnels: map.tunnels,
      parks: (map.city?.open ?? [])
        .filter((o) => o.kind === "park")
        .map((o) => ({ minX: o.rect[0], minZ: o.rect[1], maxX: o.rect[2], maxZ: o.rect[3] })),
    });
    this.boundary = pre.boundary;
    for (const r of map.ramps ?? []) {
      const g = r.branch === undefined ? rampGap(r) : null; // a deck gap is a main-road feature
      if (g) this.rampGaps.push(g);
    }
    this.jumps = planJumps(map, sp);
    this.rampGaps.push(...jumpGaps(this.jumps)); // mandatory jumps: no road at all over the chasm
    this.builder = new TrackBuilder(
      scene,
      sp,
      bridges,
      barriersWithGaps(map.barriers ?? true, sp.length, forkBarrierCuts(pre.branches)),
      this.terrain,
      {
        gaps: this.rampGaps,
        lite: opts.lite,
        colliders: opts.colliders,
        boundary: {
          contours: this.boundary,
          height: map.boundary.height ?? 8,
          outward: pre.blocked,
          buildings: pre.city?.containers?.length
            ? [...pre.city.buildings, ...pre.city.containers]
            : pre.city?.buildings,
          blockades: pre.city?.blockades,
        },
        kerbStyle: map.city ? "curb" : "rumble",
        deferWalls: deferColliders,
        surfaces: this.surfaces,
        chunkM: map.terrain.tiles ? TUNING.longMap.roadChunkM : undefined,
        roadLooks: map.roadLooks,
        joins: opts.lite
          ? undefined
          : [
              ...pre.branches.map((b) => ({ spline: b.spline, from: b.from, to: b.to })),
              ...selfCrossings(sp).map((r) => ({ spline: sp, ...r })),
            ],
      },
    );
    this.visuals = this.builder.visuals;
    this.buildBranches(scene, map, opts);
    this.shadowCasters.push(...this.builder.shadowCasters);
    this.iceSheet = this.buildIceSheet(scene, map, opts);
    this.noScenery = combineExclusions(tunnelExclusion(sp, this.tunnels, this.terrain.cell), setPieceExclusion(map));
    const capGround = pre.tiled ? pre.tiled.uncarved : tunnelGround(map.terrain, pre.heights);
    if (this.tunnels.length > 0 && capGround) {
      this.tunnelBuilder = new TunnelBuilder(scene, sp, this.tunnels, this.terrain, capGround, {
        lite: opts.lite,
        colliders: opts.colliders,
      });
      this.visuals.barriers.push(...this.tunnelBuilder.concrete);
      this.visuals.tunnelRock.push(...this.tunnelBuilder.rock);
      this.shadowCasters.push(...this.tunnelBuilder.shadowCasters);
    }

    this.spawnPlacement = map.spawn;
    this.arenaSpec = map.arena;
    this.spawn = this.placement(map.spawn);
    if (opts.dummies !== false) for (const d of map.dummies) this.dummySpots.push(this.placement(d));
    const pieceOf = (id: string | undefined): number => this.pieceOfBranch(id);
    const downGradeAt = (d: number): number => {
      const f = sp.frame(d);
      return -f.ty / Math.max(1e-6, Math.hypot(f.tx, f.tz));
    };
    const guarded = jumpZones(this.jumps); // no item box on a jump's run-up, gap or landing
    for (const p of allPickupPlacements(map, TUNING.pickup.rowSpacing, downGradeAt)) {
      if (guarded.some(([a, b]) => p.distance >= a && p.distance <= b)) continue;
      const pos = this.placement(p).position;
      pos.y += p.height ?? 0;
      this.pickupSpots.push(pos);
      this.pickupHeights.push(p.height ?? 0);
    }
    for (const r of map.ramps ?? []) {
      const piece = pieceOf(r.branch);
      this.ramps.push({ spec: r, lip: this.spotAt(r.distance, r.lateral, 0, piece) });
      this.rampFrames.push(rampFrameOf(r, this.frameOfPiece(piece, r.distance)));
      this.rampOn.push(!r.whileJump);
    }
    this.rampObjects = new Ramps(scene, this.rampFrames, { lite: opts.lite, colliders: opts.colliders });
    this.visuals.ramps.push(...this.rampObjects.tops);
    this.shadowCasters.push(...this.rampObjects.shadowCasters);
    for (const p of map.boostPads) this.boostPadSpots.push(this.placement(p));
    for (const p of map.repairKits ?? []) this.repairKitSpots.push(this.placement(p).position);
    // an arena has no course: no gates (RaceManager runs `noCourse`)
    this.checkpoints = map.arena ? [] : generateCheckpoints(sp, map);
    if (this.branchRoutes.length > 0) pairGates(this.checkpoints, this.branchRoutes, TUNING.race.checkpoints.margin);
    openSkyGates(this.checkpoints, [sp, ...this.branchRoutes.map((b) => b.spline)]);
    // solid trees and rocks: pure placement (identical headless and in the browser), one static compound
    // a copy: the solid placement is memoised per map, and the city buildings are appended below
    this.obstacles = [...pre.solid.obstacles];
    this.city = null;
    if (pre.city) {
      const layout = pre.city;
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
      // landmark boxes (CitySpec.landmarks): solid boxes like buildings, not drawn by the generic building renderer
      for (const b of layout.landmarkBoxes)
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
      // container bays (CitySpec.containers): one solid box per bay, drawn by scenery/ContainerYard.ts
      for (const b of layout.containers ?? [])
        this.obstacles.push({
          kind: "building",
          x: b.x,
          y: b.y,
          z: b.z,
          radius: b.halfWidth,
          halfAlong: b.halfDepth,
          heading: b.heading,
          height: bayHeight(b),
        });
      // fountains: a round basin is a cylinder collider (a "rock" without halfAlong: ObstacleColliders builds a vertical
      // cylinder of `radius`, ai/Hazards a circle of `radius`), after the buildings
      for (const f of layout.fountains)
        this.obstacles.push({ kind: "rock", x: f.x, y: f.y, z: f.z, radius: f.radius, height: FOUNTAIN_RIM_HEIGHT });
    }
    // an airport map's buildings, parked airliners and container yards (MapDefinition.airport)
    if (map.airport) this.obstacles.push(...airportSolids(map.airport, map.terrain.baseHeight ?? 0));
    // marked posts (MapDefinition.posts): solid poles the Grapple can hook, painted unless headless
    const postObstacles = (map.posts ?? []).map((p) => {
      const at = this.spotAt(p.distance, p.lateral);
      return postObstacle(p, at.position.x, at.position.y, at.position.z);
    });
    this.obstacles.push(...postObstacles);
    // set pieces (MapDefinition.setPieces): the solid boxes and posts of the town, the station, the trestle ...
    this.obstacles.push(...setPieceObstacles(map.setPieces, (x, z) => this.terrain.terrainHeight(x, z)));
    if (postObstacles.length > 0 && !opts.lite) this.postMarkers = new PostMarkers(scene, postObstacles);
    if (opts.colliders !== false) this.obstacleColliders = new ObstacleColliders(scene, this.obstacles, deferColliders);
    this.deferredFill = deferColliders && opts.colliders !== false ? { scene, obstacles: this.obstacles } : null;
  }

  /** The Havok boxes and shapes left out by a deferred constructor (createAsync): boundary wall boxes, then the solid
   *  scenery compound. A resumable computation; a no-op on a normally built Track. */
  private *fillColliders(): Sliced<void> {
    const f = this.deferredFill;
    if (!f) return;
    this.deferredFill = null;
    yield* this.builder.completeWalls();
    yield* this.obstacleColliders!.fill(f.scene, f.obstacles);
  }

  /**
   * `new Track(...)` with the heavy pure part time-sliced: the browser builds (loading screen, menu backdrop) use this so
   * frames keep painting. The same Track as the sync constructor. The scene-touching rest of the constructor runs in one
   * go afterwards. Throws SliceCancelled (core/slicing.ts) when `pacing.isCancelled()` turns true.
   */
  static async createAsync(
    scene: Scene,
    map: MapDefinition,
    opts: TrackOptions = {},
    pacing?: BuildPacing,
  ): Promise<Track> {
    if (!pacing) return new Track(scene, map, opts);
    const prep = await runSliced(prepareTrack(map, opts), pacing.slicer, {
      onProgress: (f) => pacing.onProgress?.(0.9 * f),
      isCancelled: pacing.isCancelled,
    });
    await makePause(pacing)();
    const track = new Track(scene, map, opts, prep, true);
    try {
      await runSliced(track.fillColliders(), pacing.slicer, { isCancelled: pacing.isCancelled });
    } catch (e) {
      track.dispose(); // cancelled half way: free the bodies and meshes made so far
      throw e;
    }
    pacing.onProgress?.(1);
    return track;
  }

  private placement(p: TrackPlacement): Spot {
    return this.spotAt(p.distance, p.lateral, p.headingOffset ?? 0, this.pieceOfBranch(p.branch));
  }

  /** Piece id of a branch id (0 = the main road for undefined or "main"). */
  pieceOfBranch(id: string | undefined): number {
    if (id === undefined || id === MAIN_ROUTE_ID) return 0;
    const b = this.branchRoutes.find((r) => r.id === id);
    if (!b) throw new Error(`map ${this.mapId}: unknown branch "${id}"`);
    return b.piece;
  }

  /** The road frame at lap distance `d` on `piece` (the mapped distance on a branch). */
  frameOfPiece(piece: number, d: number): Frame {
    if (piece <= 0) return this.spline.frame(d);
    const b = this.branchRoutes[piece - 1]!;
    return b.spline.frame(arcOfLap(b, d));
  }

  /** Builds the road of every route branch (ribbon, kerbs, barriers, colliders) next to the main road's. */
  private buildBranches(scene: Scene, map: MapDefinition, opts: TrackOptions): void {
    const T = TUNING.track.branch;
    for (const b of this.branchRoutes) {
      const barriers = map.barriers === false ? false : [{ from: T.barrierOpenM, to: b.length - T.barrierOpenM }];
      const bb = new TrackBuilder(scene, b.spline, [], barriers, this.terrain, {
        lite: opts.lite,
        colliders: opts.colliders,
        kerbStyle: map.city ? "curb" : "rumble",
        branch: true,
        joins: [{ spline: this.spline }],
        chunkM: map.terrain.tiles ? TUNING.longMap.roadChunkM : undefined,
      });
      this.branchBuilders.push(bb);
      // the road material goes on every mesh in `visuals.ramps` (dressTrack); the rest joins the main lists
      this.visuals.ramps.push(bb.visuals.road, ...bb.visuals.roadChunks);
      this.visuals.lines.push(...bb.visuals.lines);
      this.visuals.kerbs.push(...bb.visuals.kerbs);
      this.visuals.barriers.push(...bb.visuals.barriers);
      this.visuals.bridges.push(...bb.visuals.bridges);
      this.shadowCasters.push(...bb.shadowCasters);
      this.branches.push({
        id: b.id,
        piece: b.piece,
        from: b.from,
        to: b.to,
        length: b.length,
        waypoints: waypointsOf(b.spline),
      });
    }
  }

  /**
   * Start grid slot `slot` of a race with `count` racers. One racer starts exactly at `spawn`; with 2+ the grid is
   * two-wide behind the spawn distance (TUNING.race.grid): row floor(slot / 2), left (even slots) or right (odd,
   * staggered back). Pure and deterministic.
   */
  gridSpot(slot: number, count: number): Spot {
    const arena = this.arenaSpec;
    if (arena && arena.spawns.length > 0) {
      const a = arena.spawns[slot % arena.spawns.length]!;
      return { position: new Vector3(a.x, this.heightAt(a.x, a.z), a.z), heading: a.heading };
    }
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
    if (this.branchRoutes.length > 0) return this.nearestRouted(position, hint);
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

  /** `nearest` on a map with branches: the main road and every branch near the point compete by 3D distance; the winner's
   *  result carries the mapped lap distance (`index`, `progress`) and its `piece`. */
  private nearestRouted(position: Vector3, hint?: number): NearestResult {
    const sp = this.spline;
    const K = sp.count;
    const m = sp.nearestFrame3D(
      position.x,
      position.y,
      position.z,
      hint === undefined ? undefined : hint * WAYPOINT_STEP,
    );
    let bestD2 = m.d2;
    let bestI = m.i;
    let bestB: BranchRoute | null = null;
    const reach = TUNING.track.branch.nearM;
    for (const b of this.branchRoutes) {
      if (!this.net.near(b, position.x, position.z, reach)) continue;
      const r = b.spline.nearestFrame3D(position.x, position.y, position.z);
      if (r.d2 < bestD2) {
        bestD2 = r.d2;
        bestI = r.i;
        bestB = b;
      }
    }
    const nwp = this.waypoints.length;
    if (!bestB) {
      const hit = sp.project(position.x, position.z, bestI, this.hit);
      let f = hit.i + hit.t;
      if (f >= K) f -= K;
      return {
        index: Math.round(f / WAYPOINT_STEP) % nwp,
        distance: hit.dist,
        lateral: hit.lateral,
        progress: f / K,
        heading: Math.atan2(hit.dirX, hit.dirZ),
        height: hit.y,
        piece: 0,
      };
    }
    const hit = bestB.spline.project(position.x, position.z, bestI, this.hit);
    const lap = mapToLap(bestB, hit.s);
    return {
      index: Math.round(lap / (sp.ds * WAYPOINT_STEP)) % nwp,
      distance: hit.dist,
      lateral: hit.lateral,
      progress: lap / this.length,
      heading: Math.atan2(hit.dirX, hit.dirZ),
      height: hit.y,
      piece: bestB.piece,
    };
  }

  /** `nearest` on one route piece only (the main road, or a branch): the AI's route views (src/track/routeViews.ts) steer by it. */
  nearestOnPiece(position: Vector3, piece: number, hint?: number): NearestResult {
    const sp = this.spline;
    const nwp = this.waypoints.length;
    if (piece <= 0) {
      const { i } = sp.nearestFrame3D(
        position.x,
        position.y,
        position.z,
        hint === undefined ? undefined : hint * WAYPOINT_STEP,
      );
      const hit = sp.project(position.x, position.z, i, this.hit);
      let f = hit.i + hit.t;
      if (f >= sp.count) f -= sp.count;
      return {
        index: Math.round(f / WAYPOINT_STEP) % nwp,
        distance: hit.dist,
        lateral: hit.lateral,
        progress: f / sp.count,
        heading: Math.atan2(hit.dirX, hit.dirZ),
        height: hit.y,
        piece: 0,
      };
    }
    const b = this.branchRoutes[piece - 1]!;
    const { i } = b.spline.nearestFrame3D(position.x, position.y, position.z);
    const hit = b.spline.project(position.x, position.z, i, this.hit);
    const lap = mapToLap(b, hit.s);
    return {
      index: Math.round(lap / (sp.ds * WAYPOINT_STEP)) % nwp,
      distance: hit.dist,
      lateral: hit.lateral,
      progress: lap / this.length,
      heading: Math.atan2(hit.dirX, hit.dirZ),
      height: hit.y,
      piece: b.piece,
    };
  }

  halfWidthAt(index: number, piece = 0): number {
    if (piece > 0) {
      const b = this.branchRoutes[piece - 1]!;
      return b.spline.frame(arcOfLap(b, index * this.spline.ds * WAYPOINT_STEP)).hw;
    }
    return this.spline.hw[this.spline.wrap(index * WAYPOINT_STEP)]!;
  }

  heightAt(x: number, z: number, nearY?: number): number {
    const net = this.net;
    const n = net.roadHits(x, z, net.maxHalfWidth, this.hits);
    let best = this.terrain.terrainHeight(x, z);
    if (this.iceSheet !== null) {
      // the lake's ice sheet (flat at the water level, berms beside the ice lane); the shore terrain is the higher surface outside the outline
      const ice = iceSheetHeight(this.iceSheet, x, z);
      if (ice > best) best = ice;
    }
    for (let q = 0; q < n; q++) {
      const h = this.hits[q]!;
      if (Math.abs(h.lateral) > h.hw) continue;
      if (h.piece === 0 && this.inGap(h.s, h.lateral)) continue;
      const y = roadSurfaceHeight(h, h.lateral);
      if (nearY === undefined ? y > best : Math.abs(y - nearY) < Math.abs(best - nearY)) best = y;
    }
    for (let r = 0; r < this.rampFrames.length; r++) {
      if (!this.rampOn[r]) continue;
      const y = rampTopHeight(this.rampFrames[r]!, x, z);
      if (y === null) continue;
      if (nearY === undefined ? y > best : Math.abs(y - nearY) < Math.abs(best - nearY)) best = y;
    }
    return best;
  }

  /** Switches a `RampSpec.whileJump` kicker (its collider, look and height); a no-op for any other ramp. */
  setRampActive(i: number, on: boolean): void {
    const spec = this.rampFrames[i]?.spec;
    if (!spec?.whileJump) return;
    this.rampOn[i] = on;
    this.rampObjects.setActive(i, on);
  }

  /** Open water at (x, z): below the water level with no ice over it. A frozen lake is not open water (an ice hole is, docs/PLAN-v8-snow.md WP2b). */
  isOpenWater(x: number, z: number): boolean {
    const wl = this.terrain.spec.waterLevel;
    if (wl === undefined || this.terrain.terrainHeight(x, z) >= wl) return false;
    return !this.onIceSheet(x, z);
  }

  /** (x, z) is on the frozen lake's ice sheet (inside the lake outline). */
  onIceSheet(x: number, z: number): boolean {
    return this.iceSheet !== null && iceSheetCovers(this.iceSheet, x, z);
  }

  /** (x, z) is on the ploughed ice lane (within the half-width of a road frame whose lap distance is in an "ice" surface range). */
  onIceLane(x: number, z: number): boolean {
    if (this.surfaces.length === 0 && this.surfaceOverrides.length === 0) return false;
    const net = this.net;
    const n = net.roadHits(x, z, net.maxHalfWidth, this.hits);
    for (let q = 0; q < n; q++) {
      const h = this.hits[q]!;
      if (Math.abs(h.lateral) > h.hw) continue;
      if (this.surfaceAt(h.lap, h.piece) === "ice") return true;
    }
    return false;
  }

  /** The kind a course phase has set on the road under (x, z), or null where no override covers it (a wheel then keeps the
   *  surface its ray hit). One cheap test while no phase changed a surface. */
  phaseSurfaceAt(x: number, z: number): RoadSurfaceKind | null {
    const o = this.surfaceOverrides;
    if (o.length === 0) return null;
    const n = this.net.roadHits(x, z, this.net.maxHalfWidth, this.hits);
    for (let q = 0; q < n; q++) {
      const h = this.hits[q]!;
      if (Math.abs(h.lateral) > h.hw) continue;
      for (let i = o.length - 1; i >= 0; i--) {
        const r = o[i]!;
        if ((r.piece === h.piece || r.piece === -1) && h.lap >= r.from && h.lap <= r.to) return r.kind;
      }
    }
    return null;
  }

  /** True when the road point (lap distance s, lateral) lies in a drawbridge deck gap (no deck: heightAt skips it). */
  inGap(s: number, lateral: number): boolean {
    for (const g of this.rampGaps) if (inRampGap(g, s, lateral, this.length)) return true;
    return false;
  }

  distanceToRoad(x: number, z: number): number {
    return this.net.distanceToRoad(x, z, this.hits);
  }

  spotAt(distance: number, lateral: number, headingOffset = 0, piece = 0): Spot {
    const f = this.frameOfPiece(piece, distance);
    return {
      position: new Vector3(f.x + f.rx * lateral, f.y + f.ry * lateral, f.z + f.rz * lateral),
      heading: f.heading + headingOffset,
    };
  }

  dispose(): void {
    this.obstacleColliders?.dispose();
    this.obstacleColliders = null;
    this.postMarkers?.dispose();
    this.postMarkers = null;
    this.rampObjects.dispose();
    this.iceSheetObjects?.dispose();
    this.iceSheetObjects = null;
    this.tunnelBuilder?.dispose();
    for (const b of this.branchBuilders) b.dispose();
    this.branchBuilders.length = 0;
    this.builder.dispose();
    this.terrain.dispose();
  }

  /** The frozen lake's ice sheet: heights, and its Havok body / render mesh (sets `visuals.iceSheet`). */
  private buildIceSheet(scene: Scene, map: MapDefinition, opts: TrackOptions): IceSheetGrid | null {
    const frozen = map.terrain.frozen;
    const wl = map.terrain.waterLevel;
    if (!frozen || wl === undefined) return null;
    const sp = this.spline;
    const frames: IceLaneFrame[] = [];
    for (let i = 0; i < sp.count; i++) {
      if (surfaceAtDistance(this.surfaces, i * sp.ds, this.length) !== "ice") continue;
      const f = sp.frame(i * sp.ds);
      frames.push({ x: f.x, y: f.y, z: f.z, tx: f.tx, tz: f.tz, rx: f.rx, rz: f.rz, hw: f.hw });
    }
    const T = TUNING.track.build;
    const grid = buildIceSheet(frozen, wl, frames, sp.ds, {
      cell: T.iceSheetCell,
      bermWidth: T.bermWidth,
      bermPeak: T.bermPeak,
    });
    // the berms are a 1 m grid beside the lane: their triangles may not reach over its edge (but meet it flush: no dark seam)
    runSync(clearRoadGen(arrayGrid(grid.heights, grid.n, grid.minX, grid.minZ, grid.cell), [sp], 0.005));
    const markers = opts.lite ? [] : iceMarkerSpots(grid, frames, sp.ds, T.iceMarkerSpacing, T.bermPeak);
    this.iceSheetObjects = new IceSheetObjects(scene, grid, this.terrain.water, {
      lite: opts.lite,
      colliders: opts.colliders,
      markers,
    });
    this.visuals.iceSheet = this.iceSheetObjects.mesh;
    return grid;
  }

  /** The surface at a lap distance: the latest course-phase override that covers it (`piece`: on that route; -1 = every route),
   *  else the map's `surfaces` range, else asphalt. */
  surfaceAt(distance: number, piece = 0): RoadSurfaceKind {
    const o = this.surfaceOverrides;
    for (let i = o.length - 1; i >= 0; i--) {
      const r = o[i]!;
      if ((r.piece === piece || r.piece === -1) && distance >= r.from && distance <= r.to) return r.kind;
    }
    return surfaceAtDistance(this.surfaces, distance, this.length);
  }

  /** v31 WP4a: a course phase changes the surface of a lap range (on `piece`, or -1 for every route). The kind is the logical
   *  one (`surfaceAt`); the road colliders and the road look are built once (a wet / puddle look and grip are the rain
   *  package's, which reads `surfaceAt`). Idempotent per (range, piece): a later call for the same range replaces it. */
  setSurfaceOverride(from: number, to: number, kind: RoadSurfaceKind, piece = -1): void {
    const o = this.surfaceOverrides;
    for (const r of o) {
      if (r.from === from && r.to === to && r.piece === piece) {
        r.kind = kind;
        return;
      }
    }
    o.push({ from, to, kind, piece });
  }

  /** Forgets every surface override (a race restart). */
  clearSurfaceOverrides(): void {
    this.surfaceOverrides.length = 0;
  }

  inTunnel(distance: number, piece = 0): number {
    return piece > 0 ? 0 : tunnelDepthAt(this.tunnels, distance, this.length);
  }
}
