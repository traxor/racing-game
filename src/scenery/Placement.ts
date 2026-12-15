// Scenery placement: seeded, deterministic, DOM-free (no Babylon scene needed), so it can be unit
// tested or run in the sim. Candidates are sampled on a jittered grid over the cells near the track,
// then filtered by road distance, slope, water and terrain bounds.
import type { GraphicsConfig } from "../app/GraphicsConfig";
import type { MapDefinition, SceneryKind, SceneryRule } from "../maps/types";
import { TUNING } from "../config/tuning";
import { isGrand } from "../maps/scale";
import { pointInPolygon } from "../track/Terrain";
import type { SolidObstacle, TrackLayout } from "../track/TrackLayout";
import { runSliced, runSync, scaled, SliceCancelled } from "../core/slicing";
import type { BuildPacing, Sliced } from "../core/slicing";
import { makeRng } from "./MeshData";

export interface SceneryInstance {
  x: number;
  y: number;
  z: number;
  yaw: number;
  /** Rule scale (multiplies the kind's base size). */
  scale: number;
  /** Small random tilt, radians (rocks, dead trees). */
  tiltX: number;
  tiltZ: number;
  /** Colour multiplier. */
  r: number;
  g: number;
  b: number;
  /** Geometry variant seed. */
  variant: number;
}

/** What placement needs from a track (Track provides it before it is a complete TrackLayout). */
export type PlacementTrack = Pick<TrackLayout, "waypoints" | "halfWidth" | "distanceToRoad" | "heightAt"> & {
  /** (x, z) where nothing may be placed (the tunnel corridors: Track.noScenery). */
  noScenery?: (x: number, z: number) => boolean;
};

export type PlacementResult = Map<SceneryKind, SceneryInstance[]>;

/** Number of geometry variants per kind (the model-based kinds use 1 when the GLB loads). */
export const VARIANTS: Record<SceneryKind, number> = {
  conifer: 5, // 3 fir shapes, a tall narrow spruce and a young short fir
  broadleaf: 2,
  deadTree: 2,
  bush: 1,
  rock: 1,
  grass: 1,
  cactus: 3,
  grassTall: 1,
  flowers: 1,
  fern: 1,
  pebbles: 1,
  scrub: 1,
  birch: 2,
  boulder: 1,
};

/** Kinds scaled by graphics.grassDensity (the low plants); everything else follows foliageDensity. */
export const GRASS_KINDS: ReadonlySet<SceneryKind> = new Set<SceneryKind>([
  "grass",
  "grassTall",
  "flowers",
  "fern",
  "scrub",
]);

const CELL = 25;
const MAX_PER_RULE = 80000;
const SLOPE_STEP = 1.5;
/** Scatter cells between two safe points (time-slicing granularity). */
const YIELD_CELLS = 12;

function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** Tint range per kind: [base rgb, jitter amplitude]. */
function tintFor(
  kind: SceneryKind,
  surface: MapDefinition["terrain"]["surface"],
  rnd: () => number,
): [number, number, number] {
  const b = 0.82 + rnd() * 0.3;
  const hue = (rnd() - 0.5) * 0.12;
  switch (kind) {
    case "grass": {
      const base: [number, number, number] =
        surface === "canyon" ? [1.25, 1.0, 0.6] : surface === "forest" ? [0.75, 0.95, 0.6] : [1.0, 1.05, 0.75];
      return [base[0] * b * (1 + hue), base[1] * b, base[2] * b * (1 - hue)];
    }
    case "rock":
    case "pebbles":
    case "boulder": {
      const base: [number, number, number] = surface === "canyon" ? [1.15, 0.85, 0.7] : [0.95, 0.95, 0.95];
      const k = kind === "boulder" ? 0.8 : kind === "pebbles" ? 1.1 : 1;
      return [base[0] * b * k, base[1] * b * k, base[2] * b * k];
    }
    default:
      return [b * (1 + hue), b, b * (1 - hue)];
  }
}

/** Kinds with colliders (inside the boundary). Rocks only above SOLID_ROCK_MIN_SCALE. */
export const SOLID_KINDS: ReadonlySet<SceneryKind> = new Set<SceneryKind>(["conifer", "broadleaf", "deadTree", "rock"]);
export const SOLID_ROCK_MIN_SCALE = 0.7;
/** Distance kept between a solid object's collider and the road edge, metres. */
const SOLID_ROAD_GAP = 1.2;
/** No solid trees/rocks within this distance of the water: the lake can be driven into (and a trunk
 *  must not sit on every approach), so its shore is an open beach. */
const SHORE_CLEAR = 40;

/** Water (ground below `level`) within SHORE_CLEAR of (x, z): probes 8 directions every 10 m. */
function nearWater(ground: (x: number, z: number) => number, level: number, x: number, z: number): boolean {
  for (let a = 0; a < 8; a++) {
    const dx = Math.cos((a * Math.PI) / 4);
    const dz = Math.sin((a * Math.PI) / 4);
    for (let d = 10; d <= SHORE_CLEAR; d += 10) if (ground(x + dx * d, z + dz * d) < level) return true;
  }
  return false;
}

/** Collider sizes per kind at instance scale 1 (headless has no model bounds; these match the rendered
 *  trunk / rock_09 / dead_tree models, see Scenery.ts BASE_HEIGHT / BASE_LENGTH). */
const SOLID_SIZE = {
  conifer: { radius: 0.34, height: 6 },
  broadleaf: { radius: 0.32, height: 5 },
  // rock_09 normalised to 1.6 m high is about 3.6 x 7.1 m (long axis = model z); collider ~0.85 of that
  rock: { across: 1.55, along: 3.0, height: 1.6 },
  // dead_tree.glb normalised to 5 m long (model x), about 0.5 m thick
  deadTree: { length: 5, radius: 0.3, height: 0.6 },
};

function solidObstacle(kind: SceneryKind, inst: SceneryInstance): SolidObstacle {
  const s = inst.scale;
  switch (kind) {
    case "rock": {
      const z = SOLID_SIZE.rock;
      return {
        kind,
        x: inst.x,
        y: inst.y,
        z: inst.z,
        radius: z.across * s,
        halfAlong: z.along * s,
        height: z.height * s,
        heading: inst.yaw,
      };
    }
    case "deadTree": {
      const z = SOLID_SIZE.deadTree;
      // model x axis after RotationY(yaw) is (cos yaw, -sin yaw): heading = yaw + PI / 2
      return {
        kind,
        x: inst.x,
        y: inst.y,
        z: inst.z,
        radius: z.radius * s,
        height: z.height * s,
        length: z.length * s,
        heading: inst.yaw + Math.PI / 2,
      };
    }
    default: {
      const z = SOLID_SIZE[kind as "conifer" | "broadleaf"];
      return { kind, x: inst.x, y: inst.y, z: inst.z, radius: z.radius * s, height: z.height * s };
    }
  }
}

/** Farthest reach of a collider from its centre, metres. */
function solidExtent(o: SolidObstacle): number {
  if (o.length !== undefined) return o.length / 2 + o.radius;
  if (o.halfAlong !== undefined) return Math.hypot(o.radius, o.halfAlong);
  return o.radius;
}

function isSolid(kind: SceneryKind, scale: number): boolean {
  return SOLID_KINDS.has(kind) && (kind !== "rock" || scale >= SOLID_ROCK_MIN_SCALE);
}

/** Integer-lattice hash to 0..1 (pure, no RNG stream: rule filters must not shift the seeded sequence). */
function hash01(ix: number, iz: number, seed: number): number {
  let h = Math.imul(ix, 0x27d4eb2d) ^ Math.imul(iz, 0x165667b1) ^ Math.imul(seed, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Smooth value noise 0..1 with the given wavelength in metres. */
function valueNoise(x: number, z: number, wavelength: number, seed: number): number {
  const fx = x / wavelength;
  const fz = z / wavelength;
  const ix = Math.floor(fx);
  const iz = Math.floor(fz);
  const tx = fx - ix;
  const tz = fz - iz;
  const sx = tx * tx * (3 - 2 * tx);
  const sz = tz * tz * (3 - 2 * tz);
  const a = hash01(ix, iz, seed);
  const b = hash01(ix + 1, iz, seed);
  const c = hash01(ix, iz + 1, seed);
  const d = hash01(ix + 1, iz + 1, seed);
  return a + (b - a) * sx + (c - a) * sz + (a - b - c + d) * sx * sz;
}

/** roadFalloff curve value at distance `d` (points sorted by distance, clamped at both ends). */
function falloffAt(curve: readonly [number, number][], d: number): number {
  const first = curve[0]!;
  if (d <= first[0]) return first[1];
  for (let i = 1; i < curve.length; i++) {
    const [d1, m1] = curve[i]!;
    if (d <= d1) {
      const [d0, m0] = curve[i - 1]!;
      return m0 + ((m1 - m0) * (d - d0)) / Math.max(d1 - d0, 1e-6);
    }
  }
  return curve[curve.length - 1]![1];
}

/** (x, z) lies in one of the world rectangles [minX, minZ, maxX, maxZ]. */
export function inAnyRect(rects: readonly [number, number, number, number][], x: number, z: number): boolean {
  for (const r of rects) if (x >= r[0] && x < r[2] && z >= r[1] && z < r[3]) return true;
  return false;
}

/** The box [x0, z0, x1, z1] overlaps one of the world rectangles. */
function rectsTouch(
  rects: readonly [number, number, number, number][],
  x0: number,
  z0: number,
  x1: number,
  z1: number,
): boolean {
  for (const r of rects) if (x1 > r[0] && x0 < r[2] && z1 > r[1] && z0 < r[3]) return true;
  return false;
}

/** (x, z) is within `rows.width` metres of a row line: rows run perpendicular to the axis at `angle` (radians from +X),
 *  `rows.spacing` metres apart (SceneryRule.rows, vineyards). */
export function onRows(rows: { spacing: number; width: number; angle: number }, x: number, z: number): boolean {
  const u = x * Math.cos(rows.angle) + z * Math.sin(rows.angle);
  const m = ((u % rows.spacing) + rows.spacing) % rows.spacing;
  return Math.min(m, rows.spacing - m) <= rows.width / 2;
}

/** True inside a paved rectangle of the terrain (asphalt: no plants there), with a margin in metres. */
function onPaved(map: MapDefinition, x: number, z: number, margin: number): boolean {
  const rects = map.terrain.paved;
  if (!rects) return false;
  for (const r of rects)
    if (x > r.minX - margin && x < r.maxX + margin && z > r.minZ - margin && z < r.maxZ + margin) return true;
  return false;
}

/**
 * Seeded scatter of one rule on a jittered grid near the track. `accept` sees each candidate that passed
 * the road/slope/water/terrain filters (with its distance to the road) and decides whether it is kept.
 */
function* scatter(
  track: PlacementTrack,
  map: MapDefinition,
  rule: SceneryRule,
  ruleIdx: number,
  density: number,
  maxRoadDistance: number,
  ground: (x: number, z: number) => number,
  accept: (inst: SceneryInstance, roadDistance: number) => boolean,
): Sliced<SceneryInstance[]> {
  const list: SceneryInstance[] = [];
  // a grand map keeps its scenery in a corridor round the road (plan v31 WP7: the per-km instance count stays flat)
  if (isGrand(map)) maxRoadDistance = Math.min(maxRoadDistance, TUNING.longMap.scenery.maxRoadDistance);
  const half = map.terrain.size / 2 - 4;
  const water = map.terrain.waterLevel;
  const lake = map.terrain.frozen?.lake;
  const rnd = makeRng(hashString(map.id) ^ Math.imul(ruleIdx + 1, 0x9e3779b1));
  const maxSlope = rule.slopeRange ? rule.slopeRange[1] : (rule.maxSlope ?? Math.PI / 5);
  const minSlope = rule.slopeRange ? rule.slopeRange[0] : 0;
  const filterSeed = (hashString(map.id) ^ Math.imul(ruleIdx + 1, 0x85ebca6b)) | 0;
  const reach = track.halfWidth + maxRoadDistance + CELL;
  const cells = new Set<number>();
  const key = (cx: number, cz: number): number => (cx + 4096) * 8192 + (cz + 4096);
  for (const w of track.waypoints) {
    const x0 = Math.floor((w.x - reach) / CELL);
    const x1 = Math.floor((w.x + reach) / CELL);
    const z0 = Math.floor((w.z - reach) / CELL);
    const z1 = Math.floor((w.z + reach) / CELL);
    for (let cx = x0; cx <= x1; cx++) for (let cz = z0; cz <= z1; cz++) cells.add(key(cx, cz));
  }
  const sorted = [...cells].sort((a, b) => a - b);
  const perCell = (rule.density * density * CELL * CELL) / 10000;
  const variants = VARIANTS[rule.kind];
  let cellNo = 0;
  for (const k of sorted) {
    // a safe point every few cells (a cell is a few microseconds of work); progress = share of the cells done
    if (cellNo++ % YIELD_CELLS === 0) yield cellNo / sorted.length;
    const cx = Math.floor(k / 8192) - 4096;
    const cz = (k % 8192) - 4096;
    // a region rule skips the cells wholly outside its rectangles (the long map's other biomes cost nothing here)
    if (rule.region && !rectsTouch(rule.region, cx * CELL, cz * CELL, (cx + 1) * CELL, (cz + 1) * CELL)) continue;
    let n = Math.floor(perCell);
    if (rnd() < perCell - n) n++;
    for (let i = 0; i < n; i++) {
      const x = (cx + rnd()) * CELL;
      const z = (cz + rnd()) * CELL;
      // consume the random numbers unconditionally so rejections don't shift later placements
      const rYaw = rnd();
      const rScale = rnd();
      const rTilt1 = rnd();
      const rTilt2 = rnd();
      const rVar = rnd();
      const [tr, tg, tb] = tintFor(rule.kind, map.terrain.surface, rnd);
      if (Math.abs(x) > half || Math.abs(z) > half) continue;
      if (rule.region && !inAnyRect(rule.region, x, z)) continue; // the biome of one region of a long map
      if (rule.rows && !onRows(rule.rows, x, z)) continue; // vine rows
      const d = track.distanceToRoad(x, z);
      if (d < Math.max(rule.minRoadDistance, 0.2) || d > maxRoadDistance) continue;
      if (track.noScenery?.(x, z)) continue;
      if (lake && pointInPolygon(lake, x, z)) continue; // the lake bed is under the ice
      const y = ground(x, z);
      if (water !== undefined && y < water + 0.4) continue;
      if (rule.heightRange && (y < rule.heightRange[0] || y > rule.heightRange[1])) continue;
      if (rule.cluster && valueNoise(x, z, rule.cluster.scale, filterSeed) < rule.cluster.threshold) continue;
      if (
        rule.roadFalloff &&
        hash01(Math.round(x * 16), Math.round(z * 16), filterSeed ^ 0x5bd1e995) > falloffAt(rule.roadFalloff, d)
      )
        continue;
      if (map.terrain.paved && onPaved(map, x, z, map.terrain.pavedClear ?? 3)) continue;
      const sx = (ground(x + SLOPE_STEP, z) - ground(x - SLOPE_STEP, z)) / (2 * SLOPE_STEP);
      const sz = (ground(x, z + SLOPE_STEP) - ground(x, z - SLOPE_STEP)) / (2 * SLOPE_STEP);
      const slope = Math.atan(Math.hypot(sx, sz));
      if (slope > maxSlope || slope < minSlope) continue;
      const tiltAmp =
        rule.kind === "rock" || rule.kind === "pebbles"
          ? 0.25
          : rule.kind === "deadTree" || rule.kind === "boulder"
            ? 0.12
            : GRASS_KINDS.has(rule.kind)
              ? 0.1
              : 0.03;
      const inst: SceneryInstance = {
        x,
        y,
        z,
        yaw: rYaw * Math.PI * 2,
        scale: rule.scale[0] + (rule.scale[1] - rule.scale[0]) * rScale,
        tiltX: (rTilt1 - 0.5) * 2 * tiltAmp,
        tiltZ: (rTilt2 - 0.5) * 2 * tiltAmp,
        r: tr,
        g: tg,
        b: tb,
        variant: Math.min(variants - 1, Math.floor(rVar * variants)),
      };
      if (!accept(inst, d)) continue;
      list.push(inst);
      if (list.length >= MAX_PER_RULE) break;
    }
  }
  return list;
}

/** Gameplay placement: the solid trees and rocks inside the boundary. `obstacles[i]` is the collider of
 *  `instances[i]` (the renderer draws exactly these instances). */
export interface SolidPlacement {
  obstacles: SolidObstacle[];
  instances: SceneryInstance[];
  kinds: SceneryKind[];
}

const solidCache = new WeakMap<object, SolidPlacement>();
/** Memo across Track instances of the same map (the placement is a pure function of the map). */
const solidByMap = new Map<string, SolidPlacement>();

/**
 * Solid scenery for a map: kinds in SOLID_KINDS (rocks above SOLID_ROCK_MIN_SCALE) within
 * map.boundary.distance of the road, at density 1 regardless of graphics. Pure and deterministic (no
 * Babylon scene), so the headless sim builds the same colliders as the browser. Memoised per track.
 */
export function solidPlacement(
  track: PlacementTrack,
  map: MapDefinition,
  terrainHeight?: (x: number, z: number) => number,
): SolidPlacement {
  return runSync(solidPlacementSliced(track, map, terrainHeight));
}

/** solidPlacement as a resumable computation (see core/slicing.ts): the same result, with safe points between scatter cells. */
export function* solidPlacementSliced(
  track: PlacementTrack,
  map: MapDefinition,
  terrainHeight?: (x: number, z: number) => number,
): Sliced<SolidPlacement> {
  const cached = solidCache.get(track);
  if (cached) return cached;
  const byMap = solidByMap.get(map.id);
  if (byMap) {
    solidCache.set(track, byMap);
    return byMap;
  }
  const ground = terrainHeight ?? ((x: number, z: number) => track.heightAt(x, z));
  const out: SolidPlacement = { obstacles: [], instances: [], kinds: [] };
  const D = map.boundary.distance;
  const rules = map.scenery;
  for (let ruleIdx = 0; ruleIdx < rules.length; ruleIdx++) {
    const rule = rules[ruleIdx]!;
    if (!SOLID_KINDS.has(rule.kind) || rule.solid === false) continue;
    const water = map.terrain.waterLevel;
    const list = yield* scaled(
      scatter(track, map, rule, ruleIdx, 1, Math.min(rule.maxRoadDistance, D), ground, (inst, dr) => {
        if (!isSolid(rule.kind, inst.scale)) return false;
        if (water !== undefined && nearWater(ground, water, inst.x, inst.z)) return false;
        return dr >= SOLID_ROAD_GAP + solidExtent(solidObstacle(rule.kind, inst));
      }),
      ruleIdx / rules.length,
      (ruleIdx + 1) / rules.length,
    );
    for (const inst of list) {
      out.instances.push(inst);
      out.obstacles.push(solidObstacle(rule.kind, inst));
      out.kinds.push(rule.kind);
    }
  }
  solidCache.set(track, out);
  solidByMap.set(map.id, out);
  return out;
}

/**
 * Decoration placement for the renderer, scaled by graphics.foliageDensity (grass by grassDensity): everything that is not a
 * collider (bushes, grass, small rocks, and the solid kinds outside the boundary), plus the solid
 * instances themselves (from solidPlacement, always at full density, so low graphics keeps every tree
 * you can hit). foliageDensity 0 = no decoration.
 */
export function placeScenery(
  track: PlacementTrack,
  map: MapDefinition,
  graphics: GraphicsConfig,
  terrainHeight?: (x: number, z: number) => number,
): PlacementResult {
  return runSync(placeSceneryGen(track, map, graphics, terrainHeight));
}

/** What placeScenery reads of the graphics config (the key of a cached placement). */
export function placementKey(
  map: MapDefinition,
  graphics: Pick<GraphicsConfig, "foliageDensity" | "grassDensity">,
): string {
  return `placement:${map.id}:${graphics.foliageDensity}:${graphics.grassDensity}`;
}

/** placeScenery as a resumable computation (see core/slicing.ts): the same result, with safe points between scatter cells. */
export function* placeSceneryGen(
  track: PlacementTrack,
  map: MapDefinition,
  graphics: GraphicsConfig,
  terrainHeight?: (x: number, z: number) => number,
): Sliced<PlacementResult> {
  const out: PlacementResult = new Map();
  const density = graphics.foliageDensity;
  if (density <= 0 && graphics.grassDensity <= 0) return out;
  const ground = terrainHeight ?? ((x: number, z: number) => track.heightAt(x, z));
  const D = map.boundary.distance;
  const rules = map.scenery;
  // the rules are the bulk; the solid placement (memoised per map, usually done by the Track) is the last 10%
  for (let ruleIdx = 0; ruleIdx < rules.length; ruleIdx++) {
    const rule = rules[ruleIdx]!;
    const d = GRASS_KINDS.has(rule.kind) ? graphics.grassDensity : density;
    if (d <= 0) continue;
    const decorative = !SOLID_KINDS.has(rule.kind) || rule.solid === false;
    const list = yield* scaled(
      scatter(track, map, rule, ruleIdx, d, rule.maxRoadDistance, ground, (inst, dr) =>
        decorative ? true : dr > D || !isSolid(rule.kind, inst.scale),
      ),
      (0.9 * ruleIdx) / rules.length,
      (0.9 * (ruleIdx + 1)) / rules.length,
    );
    // several rules may share a kind (biome layers): append (a loop: spreading 80k items would overflow the stack)
    const prev = out.get(rule.kind);
    if (prev) for (const inst of list) prev.push(inst);
    else out.set(rule.kind, list);
  }
  const solid = yield* scaled(solidPlacementSliced(track, map, terrainHeight), 0.9, 1);
  solid.instances.forEach((inst, i) => {
    const kind = solid.kinds[i]!;
    const list = out.get(kind) ?? [];
    list.push(inst);
    out.set(kind, list);
  });
  return out;
}

/** What `cachedPlacement` needs of an AssetLibrary (a structural type: this module stays free of browser imports). */
export interface PlacementMemo {
  memo<T>(key: string, make: () => Promise<T>, group?: { name: string; max: number }): Promise<T>;
  forgetMemo(key: string, only?: Promise<unknown>): void;
}

/** Scenery placements kept per AssetLibrary (a map x density combination each, about 100 B per instance). */
const PLACEMENT_CACHE = { name: "placement", max: 4 };

/**
 * The seeded placement of a map's scenery, computed once per (map, foliage / grass density) and shared through the
 * AssetLibrary (the menu backdrop, the race and a restart reuse it). The result is read-only for every consumer. With
 * `pacing` the computation is time-sliced; a computation abandoned by its (cancelled) owner is dropped from the cache
 * and restarted by whoever else still waits for it.
 */
export async function cachedPlacement(
  assets: PlacementMemo,
  track: PlacementTrack,
  map: MapDefinition,
  graphics: GraphicsConfig,
  terrainHeight?: (x: number, z: number) => number,
  pacing?: BuildPacing,
): Promise<PlacementResult> {
  const key = placementKey(map, graphics);
  for (;;) {
    const gen = placeSceneryGen(track, map, graphics, terrainHeight);
    const p = assets.memo(
      key,
      () =>
        pacing
          ? runSliced(gen, pacing.slicer, { onProgress: pacing.onProgress, isCancelled: pacing.isCancelled })
          : Promise.resolve(runSync(gen)),
      PLACEMENT_CACHE,
    );
    try {
      return await p;
    } catch (e) {
      assets.forgetMemo(key, p);
      if (e instanceof SliceCancelled && !pacing?.isCancelled?.()) continue; // another build's cancelled run: redo it
      throw e;
    }
  }
}
