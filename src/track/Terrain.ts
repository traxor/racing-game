// Terrain: square heightmap terrain around the track (mesh + Havok heightfield collider + water).
//
// Height = seeded fractal value noise hills, pulled towards the road's surface height near the road:
//   - within roadHalfWidth + flatMargin of a road: the road surface (about 6 cm below it, so the road
//     ribbon never z-fights with the ground), blended to the noise over blendWidth;
//   - far from the road the hills follow the large-scale trend of the road elevation (roads are built
//     along hillsides, so slopes beside the road stay believable);
//   - optional canyon walls rise beyond wallRiseStart from the road edge;
//   - under bridge decks the terrain is cut away (follows the lower road / ground, >= 6 m below the deck).
// Deterministic (no Math.random). Pure data in, heights out; Babylon objects only for mesh/collider.
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { PhysicsBody } from "@babylonjs/core/Physics/v2/physicsBody";
import { PhysicsMotionType } from "@babylonjs/core/Physics/v2/IPhysicsEnginePlugin";
import { PhysicsShapeHeightField } from "@babylonjs/core/Physics/v2/physicsShape";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import type { Scene } from "@babylonjs/core/scene";
import { runSync } from "../core/slicing";
import type { Sliced } from "../core/slicing";
import { arrayGrid, clearRoadGen } from "./clearRoad";
import { markPavedAreas } from "./RoadSurface";
import { TUNING } from "../config/tuning";
import type { TerrainCut, TerrainMound, TerrainSpec, TunnelSpec } from "../maps/types";
import { CollisionGroup } from "../types";
import { roadSurfaceHeight } from "./TrackSpline";
import type { RoadHit, TrackSpline } from "./TrackSpline";
import type { RoadNet } from "./RoadNet";
import { corridorHalfWidth, tunnelDims, tunnelZone } from "./Tunnel";
import { lodRoadHeights, skirtDepthFor, tileMeshData, tiledHeightsGen } from "./TerrainTiles";
import type { Tile, TiledHeights } from "./TerrainTiles";

export interface BridgeRange {
  from: number;
  to: number;
}

export interface TerrainOptions {
  /** Headless: build the heights and the collider only (no render mesh / water). */
  lite?: boolean;
  /** false: no Havok heightfield (menu backdrop). Default true. */
  colliders?: boolean;
  /** City maps: parks, left unpaved (holes in the paved terrain square, RoadSurface.markPavedAreas). */
  parks?: { minX: number; maxX: number; minZ: number; maxZ: number }[];
  /** Heights already computed by `terrainHeightsGen` for this spec / spline / seed (a pure function of them): skips
   *  the generation. Read-only: it may be shared between Terrains (a cached result). */
  heights?: Float32Array;
  /** The map's tunnels (MapDefinition.tunnels), for the heights this Terrain generates itself (ignored with `heights`). */
  tunnels?: readonly TunnelSpec[];
  /** Tiled terrain (TerrainSpec.tiles): the tiles' heights, already computed by `tiledHeightsGen` (read-only, shareable). */
  tiled?: TiledHeights;
  /** Tiled terrain: the finest render LOD built (a phone's reduced profile skips LOD 0). Default 0. */
  minLod?: number;
  /** Every road (the main spline first, then the route branches): the coarse render LODs stay under them. Default: `spline`. */
  roads?: readonly TrackSpline[];
}

/** Terrain height at (x, z) from a heights grid (resolution N, side `size`, `half` = size / 2, `cell` = size / (N - 1)):
 *  the same triangulation as the mesh and the Havok heightfield. Clamped at the map edge. */
export function sampleTerrainHeights(
  h: Float32Array,
  N: number,
  half: number,
  cell: number,
  x: number,
  z: number,
): number {
  let gx = (x + half) / cell;
  let gz = (z + half) / cell;
  gx = gx < 0 ? 0 : gx > N - 1 ? N - 1 : gx;
  gz = gz < 0 ? 0 : gz > N - 1 ? N - 1 : gz;
  const ix = Math.min(N - 2, Math.floor(gx));
  const iz = Math.min(N - 2, Math.floor(gz));
  const fx = gx - ix;
  const fz = gz - iz;
  const ha = h[iz * N + ix]!;
  const hb = h[iz * N + ix + 1]!;
  const hc = h[(iz + 1) * N + ix]!;
  const hd = h[(iz + 1) * N + ix + 1]!;
  // triangles (a, b, c) and (b, d, c): the b-c diagonal, matching the Havok heightfield and the mesh
  return fx + fz <= 1 ? ha + (hb - ha) * fx + (hc - ha) * fz : hd + (hc - hd) * (1 - fx) + (hb - hd) * (1 - fz);
}

/** A `terrainHeight(x, z)` function over a heights grid of `spec` (what `Terrain.terrainHeight` returns), without a Terrain. */
export function terrainSampler(spec: TerrainSpec, heights: Float32Array): (x: number, z: number) => number {
  const N = Math.max(2, Math.round(spec.resolution));
  const half = spec.size / 2;
  const cell = spec.size / (N - 1);
  return (x, z) => sampleTerrainHeights(heights, N, half, cell, x, z);
}

/** Water mesh grid spacing, metres (vertex waves need a few vertices per wavelength). */
const WATER_STEP = 2.5;

/** Terrain sits this far below the road surface so the two never z-fight. */
export const TERRAIN_BELOW_ROAD = 0.06;
/** ... and between its grid points never closer than this (`clearRoadGen`). */
export const ROAD_CLEARANCE = 0.03;

const smoothstep = (t: number): number => {
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return t * t * (3 - 2 * t);
};

/** Seeded 2D value noise, ~[-1, 1]. */
class ValueNoise {
  constructor(private readonly seed: number) {}
  private hash(ix: number, iz: number): number {
    let h = (Math.imul(ix, 374761393) + Math.imul(iz, 668265263) + Math.imul(this.seed, 2147483647)) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h ^= h >>> 16;
    return ((h >>> 0) / 4294967296) * 2 - 1;
  }
  sample(x: number, z: number): number {
    const ix = Math.floor(x);
    const iz = Math.floor(z);
    const fx = x - ix;
    const fz = z - iz;
    const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
    const uz = fz * fz * fz * (fz * (fz * 6 - 15) + 10);
    const a = this.hash(ix, iz);
    const b = this.hash(ix + 1, iz);
    const c = this.hash(ix, iz + 1);
    const d = this.hash(ix + 1, iz + 1);
    return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
  }
  /** Fractal sum, normalised to roughly [-1, 1]. */
  fbm(x: number, z: number, octaves = 4): number {
    let sum = 0;
    let amp = 1;
    let norm = 0;
    let f = 1;
    for (let o = 0; o < octaves; o++) {
      sum += amp * this.sample(x * f + o * 17.3, z * f - o * 9.1);
      norm += amp;
      amp *= 0.5;
      f *= 2;
    }
    return sum / norm;
  }
}

/** The terrain's fractal hill noise for `seed` as a function (what `terrainHeightsGen` samples; shared with the tiled path). */
export function terrainNoise(seed: number): (x: number, z: number) => number {
  const n = new ValueNoise(seed);
  return (x, z) => n.fbm(x, z);
}

export function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h | 0;
}

/** Height added by the map's mounds at (x, z): elliptic gaussians. */
export function moundHeight(mounds: readonly TerrainMound[], x: number, z: number): number {
  let h = 0;
  for (const m of mounds) {
    const dx = (x - m.x) / m.sigmaX;
    const dz = (z - m.z) / m.sigmaZ;
    const e = 0.5 * (dx * dx + dz * dz);
    if (e < 12) h += m.height * Math.exp(-e);
  }
  return h;
}

/** The ground's ceiling under the map's cuttings at (x, z) (TerrainSpec.cuts): Infinity away from every cutting. */
export function cutCeiling(cuts: readonly TerrainCut[], x: number, z: number): number {
  let cap = Infinity;
  for (const c of cuts) {
    const p = c.points;
    let d2 = Infinity;
    for (let i = 1; i < p.length; i++) {
      const ax = p[i - 1]![0];
      const az = p[i - 1]![1];
      const dx = p[i]![0] - ax;
      const dz = p[i]![1] - az;
      const l2 = dx * dx + dz * dz || 1;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2));
      const ex = x - (ax + dx * t);
      const ez = z - (az + dz * t);
      d2 = Math.min(d2, ex * ex + ez * ez);
    }
    const y = c.floor + Math.max(0, Math.sqrt(d2) - c.halfWidth) * c.slope;
    if (y < cap) cap = y;
  }
  return cap;
}

/** Frozen maps: outside the lake outline the ground stays at least this far above the water level. */
export const LAKE_DRY_MARGIN = 0.3;

/** Point (x, z) inside a closed polygon (even-odd). */
export function pointInPolygon(poly: readonly (readonly [number, number])[], x: number, z: number): boolean {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i]!;
    const [xj, zj] = poly[j]!;
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) c = !c;
  }
  return c;
}

/** Distance from (x, z) to the polygon's outline. */
export function polygonEdgeDistance(poly: readonly (readonly [number, number])[], x: number, z: number): number {
  let d = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [ax, az] = poly[j]!;
    const [bx, bz] = poly[i]!;
    const sx = bx - ax;
    const sz = bz - az;
    const l2 = sx * sx + sz * sz;
    let t = l2 > 1e-12 ? ((x - ax) * sx + (z - az) * sz) / l2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    d = Math.min(d, Math.hypot(x - (ax + sx * t), z - (az + sz * t)));
  }
  return d;
}

/** How far into a frozen lake (x, z) is: 0 outside the outline, easing to 1 at `shore` metres inside it. */
export function lakeDepthFactor(
  poly: readonly (readonly [number, number])[],
  shore: number,
  x: number,
  z: number,
): number {
  if (!pointInPolygon(poly, x, z)) return 0;
  return smoothstep(polygonEdgeDistance(poly, x, z) / Math.max(0.01, shore));
}

/** Half the plan width of a quay edge (TerrainSpec.land): the land factor eases over [-QUAY_HALF, +QUAY_HALF] m of signed distance. */
export const QUAY_HALF = 1;
/** TerrainSpec.land: the ground within this many metres of a road edge (off the bridges) is always land, a quayside sidewalk. */
export const QUAY_SETBACK = 5;

/**
 * The land factor of a grid (row-major, 1 = land, 0 = water) for coastline polygons (TerrainSpec.land): per polygon a
 * scanline fill (rows x edges) decides inside / outside, and the exact distance to the edges is evaluated only for the
 * grid points within QUAY_HALF of an edge (each edge visits the points of its bounding box). The factor of a polygon is
 * smoothstep of the signed distance over +-QUAY_HALF, the land is the union (max) of the polygons. A generator (a safe
 * point per few rows); pure and deterministic.
 */
export function* landMaskGen(
  polygons: readonly (readonly (readonly [number, number])[])[],
  N: number,
  half: number,
  cell: number,
): Sliced<Float32Array> {
  const land = new Float32Array(N * N);
  const inside = new Uint8Array(N * N);
  const dmin = new Float32Array(N * N);
  const xs: number[] = [];
  for (let pi = 0; pi < polygons.length; pi++) {
    const poly = polygons[pi]!;
    const n = poly.length;
    if (n < 3) continue;
    inside.fill(0);
    dmin.fill(Infinity);
    for (let iz = 0; iz < N; iz++) {
      if (iz % 32 === 0) yield (pi + iz / N) / polygons.length;
      const z = -half + iz * cell;
      xs.length = 0;
      for (let i = 0, j = n - 1; i < n; j = i++) {
        const [xi, zi] = poly[i]!;
        const [xj, zj] = poly[j]!;
        if (zi > z !== zj > z) xs.push(((xj - xi) * (z - zi)) / (zj - zi) + xi);
      }
      xs.sort((a, b) => a - b);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        // grid x with xs[k] <= x < xs[k + 1] (the even-odd rule of pointInPolygon)
        const i0 = Math.max(0, Math.ceil((xs[k]! + half) / cell));
        const i1 = Math.min(N - 1, Math.ceil((xs[k + 1]! + half) / cell) - 1);
        for (let ix = i0; ix <= i1; ix++) inside[iz * N + ix] = 1;
      }
    }
    // exact edge distance near each edge
    const r = QUAY_HALF;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      if (i % 16 === 0) yield undefined;
      const [ax, az] = poly[j]!;
      const [bx, bz] = poly[i]!;
      const sx = bx - ax;
      const sz = bz - az;
      const l2 = sx * sx + sz * sz;
      const ix0 = Math.max(0, Math.floor((Math.min(ax, bx) - r + half) / cell));
      const ix1 = Math.min(N - 1, Math.ceil((Math.max(ax, bx) + r + half) / cell));
      const iz0 = Math.max(0, Math.floor((Math.min(az, bz) - r + half) / cell));
      const iz1 = Math.min(N - 1, Math.ceil((Math.max(az, bz) + r + half) / cell));
      for (let iz = iz0; iz <= iz1; iz++) {
        const z = -half + iz * cell;
        for (let ix = ix0; ix <= ix1; ix++) {
          const x = -half + ix * cell;
          let t = l2 > 1e-12 ? ((x - ax) * sx + (z - az) * sz) / l2 : 0;
          t = t < 0 ? 0 : t > 1 ? 1 : t;
          const d = Math.hypot(x - (ax + sx * t), z - (az + sz * t));
          if (d < dmin[iz * N + ix]!) dmin[iz * N + ix] = d;
        }
      }
    }
    for (let i = 0; i < N * N; i++) {
      const d = dmin[i]!;
      const f = d < r ? smoothstep(((inside[i] ? d : -d) + r) / (2 * r)) : inside[i]!;
      if (f > land[i]!) land[i] = f;
    }
  }
  return land;
}

/**
 * The terrain heights (row-major, heights[iz * N + ix]) of a map: a pure function of the spec, the road spline, the
 * bridges and the seed. A generator: it yields after each trend row, terrain row and distance-transform row, so a
 * browser build can time-slice it (core/slicing.ts); `runSync` gives the same Float32Array.
 *
 * Tunnels (docs/PLAN-v8-snow.md WP3): inside a tunnel's range (and over a cutting length outside each portal, easing
 * out) the road pull is replaced by a trench: the ground within `corridorHalfWidth` of the centre line is the road
 * surface (just below it), rising within one cell to the uncarved ground (noise + trend + mounds, no road pull). For a
 * map with tunnels the array is twice as long: the second N*N floats are that uncarved ground (`tunnelGround`), which
 * the cap mesh copies. Maps without tunnels get the plain N*N array, bit for bit as before.
 */
export function* terrainHeightsGen(
  spec: TerrainSpec,
  spline: TrackSpline,
  bridges: readonly BridgeRange[],
  seed: number,
  tunnels: readonly TunnelSpec[] = [],
  /** Route branches (v31 WP4b): their roads flatten and pull the terrain like the main road. */
  net?: RoadNet,
): Sliced<Float32Array> {
  const roads: {
    roadHits(x: number, z: number, maxDist: number, out: RoadHit[]): number;
    readonly maxHalfWidth: number;
  } = net ?? spline;
  const roadSplines = net ? net.splines : [spline];
  const N = Math.max(2, Math.round(spec.resolution));
  const half = spec.size / 2;
  const cell = spec.size / (N - 1);
  const tunnelDimsList = tunnels.map(tunnelDims);
  const heights = new Float32Array(tunnels.length > 0 ? 2 * N * N : N * N);
  const noise = new ValueNoise(seed);

  const base = spec.baseHeight ?? 0;
  const amp = spec.hillAmplitude;
  const wavelength = Math.max(1, spec.hillWavelength);
  const flat = spec.flatMargin;
  const blend = Math.max(0.01, spec.blendWidth);
  const reach = roads.maxHalfWidth + flat + blend;
  const capReach = spec.roadCap === false ? 0 : roads.maxHalfWidth + cell; // TerrainSpec.roadCap: on unless the map opts out
  const capHits: RoadHit[] = [];
  const wallRise = spec.wallRise ?? 0;
  const wallStart = spec.wallRiseStart ?? 0;
  const wallRamp = Math.max(8, wallRise * 1.1);
  const T = TUNING.track.build;
  const channels = spec.channels ?? [];
  const bridgeFloor = spec.bridgeFloor ?? -Infinity;
  const mounds = spec.mounds ?? [];
  const cuts = spec.cuts ?? [];
  const frozen = spec.frozen;
  const waterLevel = spec.waterLevel ?? 0;
  // coastline polygons (Stockholm): the land factor per vertex, the water bed below
  const landMask = spec.land ? yield* landMaskGen(spec.land.polygons, N, half, cell) : null;
  const landBed = waterLevel - (spec.land?.bedDepth ?? 0);

  // large-scale road elevation trend on a coarse grid (hills follow the road's rise and fall)
  const trendN = Math.max(2, Math.min(96, Math.round(spec.size / 40)));
  const trendCell = spec.size / (trendN - 1);
  const trend = new Float32Array(trendN * trendN);
  if (amp > 0 && T.trendStrength > 0) {
    const sigma = T.trendSigma;
    const inv = 1 / (2 * sigma * sigma);
    const cut = 3.2 * sigma;
    const step = 4; // frames
    const eps = 0.05 * ((sigma * 2.5) / step); // fades the trend out far from any road
    for (let gz = 0; gz < trendN; gz++) {
      yield (0.2 * gz) / trendN;
      const z = -half + gz * trendCell;
      for (let gx = 0; gx < trendN; gx++) {
        const x = -half + gx * trendCell;
        let sw = 0;
        let swy = 0;
        for (const sp of roadSplines) {
          for (let k = 0; k < sp.count; k += step) {
            const dx = sp.px[k]! - x;
            const dz = sp.pz[k]! - z;
            const d2 = dx * dx + dz * dz;
            if (d2 > cut * cut) continue;
            const w = Math.exp(-d2 * inv);
            sw += w;
            swy += w * (sp.py[k]! - base);
          }
        }
        trend[gz * trendN + gx] = (T.trendStrength * swy) / (sw + eps);
      }
    }
  }
  const trendAt = (x: number, z: number): number => {
    let gx = (x + half) / trendCell;
    let gz = (z + half) / trendCell;
    gx = Math.max(0, Math.min(trendN - 1.0001, gx));
    gz = Math.max(0, Math.min(trendN - 1.0001, gz));
    const ix = Math.floor(gx);
    const iz = Math.floor(gz);
    const fx = gx - ix;
    const fz = gz - iz;
    const a = trend[iz * trendN + ix]!;
    const b = trend[iz * trendN + ix + 1]!;
    const c = trend[(iz + 1) * trendN + ix]!;
    const d = trend[(iz + 1) * trendN + ix + 1]!;
    return a + (b - a) * fx + (c - a) * fz + (a - b - c + d) * fx * fz;
  };

  const edgeDist = new Float32Array(N * N).fill(Infinity);
  const exact = new Uint8Array(N * N);
  const hits: RoadHit[] = [];
  const landHits: RoadHit[] = [];
  const landReach = roads.maxHalfWidth + QUAY_SETBACK + 2 * QUAY_HALF;
  const bridgeAt = (s: number): BridgeRange | null => {
    for (const b of bridges) if (s >= b.from && s <= b.to) return b;
    return null;
  };

  for (let iz = 0; iz < N; iz++) {
    yield 0.2 + (0.7 * iz) / N;
    const z = -half + iz * cell;
    for (let ix = 0; ix < N; ix++) {
      const x = -half + ix * cell;
      let h = base;
      if (amp > 0) h += amp * noise.fbm(x / wavelength, z / wavelength) + trendAt(x, z);
      h += moundHeight(mounds, x, z);
      if (cuts.length > 0) h = Math.min(h, cutCeiling(cuts, x, z));
      const uncarved = h;
      if (tunnels.length > 0) heights[N * N + iz * N + ix] = h;

      const n = roads.roadHits(x, z, reach, hits);
      let nearestEdge = Infinity;
      // road pull
      let wSum = 0;
      let wTarget = 0;
      let wMax = 0;
      const carve: { b: number; cap: number }[] = [];
      // wall rise needs the edge distance of every pass (before the noise is modified)
      for (let q = 0; q < n; q++) {
        const hit = hits[q]!;
        nearestEdge = Math.min(nearestEdge, Math.max(0, Math.abs(hit.lateral) - hit.hw));
      }
      if (wallRise > 0) {
        // distance is exact within `reach`; further out the chamfer pass below extends it
        if (n > 0) {
          edgeDist[iz * N + ix] = nearestEdge;
          exact[iz * N + ix] = 1;
          h += wallRise * smoothstep((nearestEdge - wallStart) / wallRamp);
        }
      }
      for (let q = 0; q < n; q++) {
        const hit = hits[q]!;
        const d = Math.max(0, Math.abs(hit.lateral) - hit.hw);
        let b = 1 - smoothstep((d - flat) / blend);
        if (b <= 0) continue;
        const lat = Math.max(-hit.hw, Math.min(hit.hw, hit.lateral));
        const surface = roadSurfaceHeight(hit, lat);
        const target = surface - TERRAIN_BELOW_ROAD;
        const br = bridgeAt(hit.lap);
        if (br) {
          // bridge: the terrain meets the deck at the ends and is cut away underneath
          const e = Math.min(hit.lap - br.from, br.to - hit.lap);
          const ramp = smoothstep(e / T.bridgeRamp);
          carve.push({ b, cap: Math.max(bridgeFloor, surface - TERRAIN_BELOW_ROAD - T.bridgeClearance * ramp) });
          b *= 1 - ramp;
          if (b <= 0) continue;
        }
        wSum += b;
        wTarget += b * target;
        if (b > wMax) wMax = b;
      }
      if (wSum > 0) h += (wTarget / wSum - h) * wMax;
      for (const c of carve) if (h > c.cap) h -= c.b * (h - c.cap);
      if (capReach > reach) {
        // coarse grid (a city map at ~7 m cells, flatMargin 0): a vertex up to one cell outside a road edge spans the
        // road with its triangles, so it may not stand above that road's surface (it poked through the asphalt where the
        // road dips below the ground: Thames Reach, ~20 cm). Lowers only; bridges have their own carve
        const m = roads.roadHits(x, z, capReach, capHits);
        for (let q = 0; q < m; q++) {
          const hit = capHits[q]!;
          if (Math.abs(hit.lateral) - hit.hw >= cell || bridgeAt(hit.lap)) continue;
          const lat = Math.max(-hit.hw, Math.min(hit.hw, hit.lateral));
          const cap = roadSurfaceHeight(hit, lat) - TERRAIN_BELOW_ROAD;
          if (h > cap) h = cap;
        }
      }
      if (tunnels.length > 0) {
        // tunnel trench: the pass whose arc is deepest in a tunnel zone decides
        let zw = 0;
        let zq = -1;
        let zi = 0;
        for (let q = 0; q < n; q++) {
          const z = tunnelZone(tunnels, hits[q]!.lap, spline.length);
          if (z.w > zw) {
            zw = z.w;
            zq = q;
            zi = z.index;
          }
        }
        if (zq >= 0) {
          const hit = hits[zq]!;
          const lat = Math.abs(hit.lateral);
          const road = roadSurfaceHeight(hit, Math.max(-hit.hw, Math.min(hit.hw, hit.lateral))) - TERRAIN_BELOW_ROAD;
          const k = smoothstep((lat - corridorHalfWidth(hit.hw, tunnelDimsList[zi]!)) / cell);
          h += (road + (uncarved - road) * k - h) * zw;
        }
      }
      if (frozen) {
        // frozen lake: the bed inside the outline (under the road too: the ice lane sits on the ice sheet), and no
        // open water anywhere else (the road-pulled ground at the shore keeps its height)
        const inside = lakeDepthFactor(frozen.lake, frozen.shore, x, z);
        if (inside > 0) {
          const bed = waterLevel - frozen.bedDepth;
          if (bed < h) h += (bed - h) * inside;
        } else {
          const floor = waterLevel + LAKE_DRY_MARGIN;
          if (h < floor) h += (floor - h) * (1 - wMax);
        }
      }
      // canals: a flat bed `depth` below the ground inside the half-width, a steep bank about one cell wide
      for (const ch of channels) {
        let d = Infinity;
        for (let k = 0; k + 1 < ch.points.length; k++) {
          const a = ch.points[k]!;
          const b = ch.points[k + 1]!;
          const sx = b[0] - a[0];
          const sz = b[1] - a[1];
          const l2 = sx * sx + sz * sz;
          let t = l2 > 1e-12 ? ((x - a[0]) * sx + (z - a[1]) * sz) / l2 : 0;
          t = t < 0 ? 0 : t > 1 ? 1 : t;
          d = Math.min(d, Math.hypot(x - (a[0] + sx * t), z - (a[1] + sz * t)));
        }
        const w = 1 - smoothstep((d - ch.halfWidth) / cell);
        if (w > 0) h = Math.min(h, h - ch.depth * w);
      }
      if (landMask) {
        let lf = landMask[iz * N + ix]!;
        if (lf < 1) {
          // a quayside sidewalk: never water within QUAY_SETBACK of a road edge off the bridges (the shore, and the
          // walled-water boundary, stay clear of the asphalt)
          let edge = Infinity;
          const nl = roads.roadHits(x, z, landReach, landHits);
          for (let q = 0; q < nl; q++) {
            const hit = landHits[q]!;
            if (!bridgeAt(hit.lap)) edge = Math.min(edge, Math.max(0, Math.abs(hit.lateral) - hit.hw));
          }
          if (edge < Infinity) lf = Math.max(lf, 1 - smoothstep((edge - QUAY_SETBACK) / (2 * QUAY_HALF)));
          h = landBed + (h - landBed) * lf;
        }
      }
      heights[iz * N + ix] = h;
    }
  }

  // canyon walls beyond the exact search radius: distance transform seeded with the exact distances
  if (wallRise > 0) {
    const c1 = cell;
    const c2 = cell * Math.SQRT2;
    const at = (ix: number, iz: number): number => edgeDist[iz * N + ix]!;
    const relax = (ix: number, iz: number, dx: number, dz: number, cost: number): void => {
      const jx = ix + dx;
      const jz = iz + dz;
      if (jx < 0 || jz < 0 || jx >= N || jz >= N) return;
      const v = at(jx, jz) + cost;
      if (v < at(ix, iz)) edgeDist[iz * N + ix] = v;
    };
    for (let iz = 0; iz < N; iz++) {
      yield 0.9 + (0.04 * iz) / N;
      for (let ix = 0; ix < N; ix++) {
        relax(ix, iz, -1, 0, c1);
        relax(ix, iz, 0, -1, c1);
        relax(ix, iz, -1, -1, c2);
        relax(ix, iz, 1, -1, c2);
      }
    }
    for (let iz = N - 1; iz >= 0; iz--) {
      yield 0.94 + (0.05 * (N - iz)) / N;
      for (let ix = N - 1; ix >= 0; ix--) {
        relax(ix, iz, 1, 0, c1);
        relax(ix, iz, 0, 1, c1);
        relax(ix, iz, 1, 1, c2);
        relax(ix, iz, -1, 1, c2);
      }
    }
    // add the rise for the vertices that had no exact distance (beyond `reach`)
    for (let i = 0; i < N * N; i++) {
      if (exact[i]) continue;
      const d = edgeDist[i]!;
      if (Number.isFinite(d)) heights[i]! += wallRise * smoothstep((d - wallStart) / wallRamp);
    }
  }
  yield* clearRoadGen(arrayGrid(heights, N, -half, -half, cell), roadSplines, ROAD_CLEARANCE);
  return heights;
}

/** The uncarved ground of a map with tunnels (the tail of its heights array, see `terrainHeightsGen`) as a
 *  `(x, z) => height` over the same grid and triangulation as the terrain mesh; null for a map without tunnels. */
export function tunnelGround(spec: TerrainSpec, heights: Float32Array): ((x: number, z: number) => number) | null {
  const N = Math.max(2, Math.round(spec.resolution));
  if (heights.length < 2 * N * N) return null;
  const tail = heights.subarray(N * N, 2 * N * N);
  const half = spec.size / 2;
  const cell = spec.size / (N - 1);
  return (x, z) => sampleTerrainHeights(tail, N, half, cell, x, z);
}

export class Terrain {
  readonly spec: TerrainSpec;
  readonly size: number;
  readonly resolution: number;
  readonly cell: number;
  /** Row-major heights: heights[iz * resolution + ix], x = -size/2 + ix * cell, z likewise. */
  readonly heights: Float32Array;
  mesh: Mesh | null = null;
  /** Tiled terrain: every tile's render meshes (the LOD levels of a tile are linked with addLODLevel, only the master of
   *  each tile is in the active list), else empty. */
  readonly meshes: Mesh[] = [];
  /** Tiled terrain: the heights, else null. */
  readonly tiled: TiledHeights | null = null;
  water: Mesh | null = null;

  private readonly half: number;
  private body: PhysicsBody | null = null;
  private shape: PhysicsShapeHeightField | null = null;
  private node: TransformNode | null = null;
  private readonly tileBodies: { body: PhysicsBody; shape: PhysicsShapeHeightField; node: TransformNode }[] = [];
  private readonly materials: StandardMaterial[] = [];
  private readonly parks: readonly { minX: number; maxX: number; minZ: number; maxZ: number }[];

  constructor(
    private readonly scene: Scene,
    spec: TerrainSpec,
    spline: TrackSpline,
    bridges: readonly BridgeRange[],
    seed: number,
    opts: TerrainOptions = {},
  ) {
    this.spec = spec;
    this.size = spec.size;
    this.half = spec.size / 2;
    this.parks = opts.parks ?? [];
    if (spec.tiles) {
      // tiled: one heightfield and a set of LOD meshes per tile (src/track/TerrainTiles.ts)
      const tiled = opts.tiled ?? runSync(tiledHeightsGen(spec, spline, bridges, seed, { tunnels: opts.tunnels }));
      this.tiled = tiled;
      this.resolution = 0;
      this.cell = tiled.nearCell;
      this.heights = new Float32Array(0);
      if (opts.colliders !== false) this.buildTileColliders(tiled);
      if (!opts.lite) {
        const minLod = Math.max(0, Math.min(spec.tiles.lods.length - 1, opts.minLod ?? 0));
        this.buildTileMeshes(tiled, minLod, opts.roads ?? [spline]);
        this.buildTileWater(tiled);
      }
      return;
    }
    this.resolution = Math.max(2, Math.round(spec.resolution));
    this.cell = spec.size / (this.resolution - 1);
    this.heights = opts.heights ?? runSync(terrainHeightsGen(spec, spline, bridges, seed, opts.tunnels));
    if (opts.colliders !== false) this.buildCollider();
    if (!opts.lite) {
      this.buildMesh();
      this.buildWater();
    }
  }

  /** Terrain height at (x, z): the same triangulation as the mesh. Clamped at the map edge. */
  terrainHeight(x: number, z: number): number {
    if (this.tiled) return this.tiled.sample(x, z);
    return sampleTerrainHeights(this.heights, this.resolution, this.half, this.cell, x, z);
  }

  // ------------------------------------------------------------------ mesh / collider

  private buildMesh(): void {
    const N = this.resolution;
    const positions = new Float32Array(N * N * 3);
    const normals = new Float32Array(N * N * 3);
    const uvs = new Float32Array(N * N * 2);
    const h = this.heights;
    for (let iz = 0; iz < N; iz++) {
      for (let ix = 0; ix < N; ix++) {
        const i = iz * N + ix;
        const x = -this.half + ix * this.cell;
        const z = -this.half + iz * this.cell;
        positions[i * 3] = x;
        positions[i * 3 + 1] = h[i]!;
        positions[i * 3 + 2] = z;
        uvs[i * 2] = x / 20;
        uvs[i * 2 + 1] = z / 20;
        const hl = h[iz * N + Math.max(0, ix - 1)]!;
        const hr = h[iz * N + Math.min(N - 1, ix + 1)]!;
        const hd = h[Math.max(0, iz - 1) * N + ix]!;
        const hu = h[Math.min(N - 1, iz + 1) * N + ix]!;
        const nx = (hl - hr) / (2 * this.cell);
        const nz = (hd - hu) / (2 * this.cell);
        const l = Math.hypot(nx, 1, nz);
        normals[i * 3] = nx / l;
        normals[i * 3 + 1] = 1 / l;
        normals[i * 3 + 2] = nz / l;
      }
    }
    const indices = new Uint32Array((N - 1) * (N - 1) * 6);
    let k = 0;
    for (let iz = 0; iz < N - 1; iz++) {
      for (let ix = 0; ix < N - 1; ix++) {
        const a = iz * N + ix;
        const b = a + 1;
        const c = a + N;
        const d = c + 1;
        // split along the b-c diagonal, like the Havok heightfield (and terrainHeight): otherwise the visible
        // ground and the collider differ by up to ~15 cm on uneven cells (wheels sink / float, skid marks buried)
        indices[k++] = a;
        indices[k++] = b;
        indices[k++] = c;
        indices[k++] = b;
        indices[k++] = d;
        indices[k++] = c;
      }
    }
    const mesh = new Mesh("terrain", this.scene);
    const vd = new VertexData();
    vd.positions = positions;
    vd.normals = normals;
    vd.uvs = uvs;
    vd.indices = indices;
    vd.applyToMesh(mesh);
    const mat = new StandardMaterial("terrainMat", this.scene);
    const palette = {
      forest: new Color3(0.18, 0.3, 0.14),
      canyon: new Color3(0.55, 0.32, 0.2),
      grassland: new Color3(0.2, 0.3, 0.17),
      city: new Color3(0.42, 0.41, 0.4),
      alpine: new Color3(0.85, 0.87, 0.9),
    };
    mat.diffuseColor = palette[this.spec.surface];
    mat.specularColor = new Color3(0.03, 0.03, 0.03);
    mesh.material = mat;
    mesh.receiveShadows = true;
    mesh.isPickable = false;
    this.materials.push(mat);
    this.mesh = mesh;
  }

  /** Render-only water surface: a fine grid (WATER_STEP m) over the terrain cells that are near or below the
   *  water level, plus a margin, so the water shader can displace vertices without wasting triangles over
   *  the dry part of the map. World-space xz positions (the mesh sits at the origin, y = level). */
  private buildWater(): void {
    const level = this.spec.waterLevel;
    if (level === undefined) return;
    const N = this.resolution;
    const H = this.heights;
    const cells = N - 1;
    // cells with any corner below level + SHORE_MARGIN, dilated by DILATE cells
    const SHORE_MARGIN = 0.6;
    const DILATE = 1;
    const wet = new Uint8Array(cells * cells);
    for (let iz = 0; iz < cells; iz++) {
      for (let ix = 0; ix < cells; ix++) {
        const i = iz * N + ix;
        const lo = Math.min(H[i]!, H[i + 1]!, H[i + N]!, H[i + N + 1]!);
        if (lo >= level + SHORE_MARGIN) continue;
        for (let dz = -DILATE; dz <= DILATE; dz++) {
          for (let dx = -DILATE; dx <= DILATE; dx++) {
            const x = ix + dx;
            const z = iz + dz;
            if (x >= 0 && z >= 0 && x < cells && z < cells) wet[z * cells + x] = 1;
          }
        }
      }
    }
    // subdivide every wet cell into sub x sub quads (shared vertices through a lattice index map)
    const sub = Math.max(1, Math.round(this.cell / WATER_STEP));
    const lat = cells * sub + 1;
    const vertIndex = new Map<number, number>();
    const positions: number[] = [];
    const indices: number[] = [];
    const vertex = (gx: number, gz: number): number => {
      const key = gz * lat + gx;
      let id = vertIndex.get(key);
      if (id === undefined) {
        id = positions.length / 3;
        positions.push(-this.half + (gx / sub) * this.cell, 0, -this.half + (gz / sub) * this.cell);
        vertIndex.set(key, id);
      }
      return id;
    };
    for (let iz = 0; iz < cells; iz++) {
      for (let ix = 0; ix < cells; ix++) {
        if (!wet[iz * cells + ix]) continue;
        for (let sz = 0; sz < sub; sz++) {
          for (let sx = 0; sx < sub; sx++) {
            const gx = ix * sub + sx;
            const gz = iz * sub + sz;
            const a = vertex(gx, gz);
            const b = vertex(gx + 1, gz);
            const c = vertex(gx, gz + 1);
            const d = vertex(gx + 1, gz + 1);
            indices.push(a, b, c, b, d, c);
          }
        }
      }
    }
    if (indices.length === 0) return;
    const water = new Mesh("water", this.scene);
    const normals = new Array<number>(positions.length).fill(0);
    for (let i = 1; i < normals.length; i += 3) normals[i] = 1;
    const vd = new VertexData();
    vd.positions = positions;
    vd.normals = normals;
    vd.indices = indices;
    vd.applyToMesh(water);
    water.position.y = level;
    const mat = new StandardMaterial("waterMat", this.scene);
    mat.diffuseColor = new Color3(0.06, 0.18, 0.24);
    mat.specularColor = new Color3(0.8, 0.85, 0.9);
    mat.specularPower = 128;
    mat.alpha = 0.85;
    mat.backFaceCulling = false;
    water.material = mat;
    water.isPickable = false;
    this.materials.push(mat);
    this.water = water;
  }

  /** Render-only sea of a tiled map: the cells of every tile that are near or below the water level (plus a ring), at each
   *  tile's own vertex spacing (near tiles 6 m, far tiles 24 m: waves are shader displacement, so a coarse grid is enough). One
   *  mesh at the origin, y = level, like `buildWater`. */
  private buildTileWater(tiled: TiledHeights): void {
    const level = this.spec.waterLevel;
    if (level === undefined) return;
    const SHORE_MARGIN = 0.6;
    const positions: number[] = [];
    const indices: number[] = [];
    for (const t of tiled.all()) {
      const n = t.n;
      const cells = n - 1;
      let low = Infinity;
      for (let i = 0; i < t.heights.length; i++) low = Math.min(low, t.heights[i]!);
      if (low >= level + SHORE_MARGIN) continue;
      const wet = new Uint8Array(cells * cells);
      for (let iz = 0; iz < cells; iz++) {
        for (let ix = 0; ix < cells; ix++) {
          const i = iz * n + ix;
          const lo = Math.min(t.heights[i]!, t.heights[i + 1]!, t.heights[i + n]!, t.heights[i + n + 1]!);
          if (lo >= level + SHORE_MARGIN) continue;
          for (let dz = -1; dz <= 1; dz++)
            for (let dx = -1; dx <= 1; dx++) {
              const x = ix + dx;
              const z = iz + dz;
              if (x >= 0 && z >= 0 && x < cells && z < cells) wet[z * cells + x] = 1;
            }
        }
      }
      const vert = new Map<number, number>();
      const vertex = (gx: number, gz: number): number => {
        const key = gz * n + gx;
        let id = vert.get(key);
        if (id === undefined) {
          id = positions.length / 3;
          positions.push(t.x0 + gx * t.cell, 0, t.z0 + gz * t.cell);
          vert.set(key, id);
        }
        return id;
      };
      for (let iz = 0; iz < cells; iz++)
        for (let ix = 0; ix < cells; ix++) {
          if (!wet[iz * cells + ix]) continue;
          const a = vertex(ix, iz);
          const b = vertex(ix + 1, iz);
          const c = vertex(ix, iz + 1);
          const d = vertex(ix + 1, iz + 1);
          indices.push(a, b, c, b, d, c);
        }
    }
    if (indices.length === 0) return;
    const water = new Mesh("water", this.scene);
    const normals = new Array<number>(positions.length).fill(0);
    for (let i = 1; i < normals.length; i += 3) normals[i] = 1;
    const vd = new VertexData();
    vd.positions = positions;
    vd.normals = normals;
    vd.indices = indices;
    vd.applyToMesh(water);
    water.position.y = level;
    const mat = new StandardMaterial("waterMat", this.scene);
    mat.diffuseColor = new Color3(0.06, 0.18, 0.24);
    mat.specularColor = new Color3(0.8, 0.85, 0.9);
    mat.specularPower = 128;
    mat.alpha = 0.85;
    mat.backFaceCulling = false;
    water.material = mat;
    water.isPickable = false;
    this.materials.push(mat);
    this.water = water;
  }

  private buildCollider(): void {
    const N = this.resolution;
    // Havok heightfield layout (verified with a ray probe, scripts/probes/hf-probe.ts): the samples are
    // centred on the body and sample (ix, iz) lives at data[(N - 1 - iz) * N + ix]
    const data = new Float32Array(N * N);
    for (let iz = 0; iz < N; iz++) {
      for (let ix = 0; ix < N; ix++) data[(N - 1 - iz) * N + ix] = this.heights[iz * N + ix]!;
    }
    const node = new TransformNode("terrainBody", this.scene);
    const body = new PhysicsBody(node, PhysicsMotionType.STATIC, false, this.scene);
    const shape = new PhysicsShapeHeightField(this.size, this.size, N, N, data, this.scene);
    shape.material = { friction: 0.8, restitution: 0 };
    shape.filterMembershipMask = CollisionGroup.GROUND;
    shape.filterCollideMask = CollisionGroup.CAR | CollisionGroup.PROJECTILE | CollisionGroup.PROP;
    body.shape = shape;
    if (this.spec.surface === "city") {
      // the whole terrain square is paved (sidewalks count as asphalt for the wheels), parks excepted
      const e = this.half + 1;
      markPavedAreas(body, [...(this.spec.paved ?? []), { minX: -e, maxX: e, minZ: -e, maxZ: e }], this.parks);
    } else if (this.spec.paved) markPavedAreas(body, this.spec.paved);
    this.node = node;
    this.body = body;
    this.shape = shape;
  }

  // ------------------------------------------------------------------ tiles

  /** One static Havok heightfield per near tile (far tiles are out of reach behind the boundary wall: no collider). */
  private buildTileColliders(tiled: TiledHeights): void {
    const size = tiled.layout.tileSize;
    for (const t of tiled.all()) {
      if (!t.near) continue;
      const n = t.n;
      const data = new Float32Array(n * n);
      for (let iz = 0; iz < n; iz++)
        for (let ix = 0; ix < n; ix++) data[(n - 1 - iz) * n + ix] = t.heights[iz * n + ix]!;
      const node = new TransformNode(`terrainBody${t.tx}_${t.tz}`, this.scene);
      node.position.set(t.x0 + size / 2, 0, t.z0 + size / 2);
      const body = new PhysicsBody(node, PhysicsMotionType.STATIC, false, this.scene);
      const shape = new PhysicsShapeHeightField(size, size, n, n, data, this.scene);
      shape.material = { friction: 0.8, restitution: 0 };
      shape.filterMembershipMask = CollisionGroup.GROUND;
      shape.filterCollideMask = CollisionGroup.CAR | CollisionGroup.PROJECTILE | CollisionGroup.PROP;
      body.shape = shape;
      this.tileBodies.push({ body, shape, node });
    }
  }

  /** The render meshes: per tile one mesh per LOD from `minLod` up (a far tile only has its coarsest), linked with
   *  addLODLevel (Babylon picks by the camera's distance to the tile, no per-frame code); all built here, none later. */
  private buildTileMeshes(tiled: TiledHeights, minLod: number, roads: readonly TrackSpline[]): void {
    const L = tiled.layout;
    const dists = this.spec.tiles!.lodDistances ?? TUNING.longMap.terrain.lodDistances;
    const cull = this.spec.tiles!.cullDistance ?? TUNING.longMap.terrain.cullDistance;
    const mat = new StandardMaterial("terrainMat", this.scene);
    const palette = {
      forest: new Color3(0.18, 0.3, 0.14),
      canyon: new Color3(0.55, 0.32, 0.2),
      grassland: new Color3(0.2, 0.3, 0.17),
      city: new Color3(0.42, 0.41, 0.4),
      alpine: new Color3(0.85, 0.87, 0.9),
    };
    mat.diffuseColor = palette[this.spec.surface];
    mat.specularColor = new Color3(0.03, 0.03, 0.03);
    this.materials.push(mat);
    // LOD 0 is the data itself, already clear of the road
    const lowered = L.lods.map((c, lod) =>
      lod === 0 || lod < minLod ? undefined : lodRoadHeights(tiled, roads, Math.round(c / tiled.nearCell)),
    );
    const build = (t: Tile, lod: number): Mesh => {
      const stride = Math.max(1, Math.round(L.lods[lod]! / t.cell));
      const data = tileMeshData(tiled, t, stride, skirtDepthFor(t.cell * stride), t.near ? lowered[lod] : undefined);
      const mesh = new Mesh(`terrain${t.tx}_${t.tz}_${lod}`, this.scene);
      const vd = new VertexData();
      vd.positions = data.positions;
      vd.normals = data.normals;
      vd.uvs = data.uvs;
      vd.indices = data.indices;
      vd.applyToMesh(mesh);
      mesh.material = mat;
      mesh.receiveShadows = true;
      mesh.isPickable = false;
      mesh.freezeWorldMatrix();
      this.meshes.push(mesh);
      return mesh;
    };
    for (const t of tiled.all()) {
      if (!t.near) {
        build(t, L.lods.length - 1).addLODLevel(cull, null); // far: the data is the coarsest spacing already
        continue;
      }
      let master: Mesh | null = null;
      for (let lod = minLod; lod < L.lods.length; lod++) {
        const m = build(t, lod);
        if (!master) master = m;
        else master.addLODLevel(dists[lod - 1] ?? dists[dists.length - 1]!, m);
      }
      master?.addLODLevel(cull, null);
    }
  }

  dispose(): void {
    for (const tb of this.tileBodies) {
      tb.body.dispose();
      tb.shape.dispose();
      tb.node.dispose();
    }
    this.tileBodies.length = 0;
    for (const m of this.meshes) m.dispose();
    this.meshes.length = 0;
    this.body?.dispose();
    this.shape?.dispose();
    this.node?.dispose();
    this.mesh?.dispose();
    this.water?.dispose();
    for (const m of this.materials) m.dispose();
    this.materials.length = 0;
    this.body = null;
    this.shape = null;
    this.node = null;
    this.mesh = null;
    this.water = null;
  }
}
