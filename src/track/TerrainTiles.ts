// Tiled terrain heights (plan v31 WP7). Pure data: no Babylon, no DOM. A long map's terrain is a square of
// `tileSize` tiles. A tile within `corridor` metres of the road is "near": fine heights (the first LOD's spacing), a
// Havok heightfield and every render LOD. Every other tile is "far": the coarsest spacing, one coarse mesh, no collider
// (nobody can drive there: the boundary wall stands a few tens of metres from the road).
//
// The height of a vertex is the same function as `terrainHeightsGen`'s (seeded value-noise hills + the road trend +
// mounds, pulled to the road surface near the road, cut under bridges), so a tiled terrain and a single grid of the
// same spacing hold the same numbers (unit check `unit: terrain tiles`). What it does not do (they need one global
// grid): wallRise, land masks, frozen lakes, channels, tunnels.
import { runSync } from "../core/slicing";
import type { Sliced } from "../core/slicing";
import { TUNING } from "../config/tuning";
import type { TerrainSpec, TerrainTilesSpec, TunnelSpec } from "../maps/types";
import { clearRoadGen } from "./clearRoad";
import type { GroundGrid } from "./clearRoad";
import { moundHeight, ROAD_CLEARANCE, sampleTerrainHeights, TERRAIN_BELOW_ROAD, terrainNoise } from "./Terrain";
import type { BridgeRange } from "./Terrain";
import type { RoadNet } from "./RoadNet";
import { corridorHalfWidth, tunnelDims, tunnelZone } from "./Tunnel";
import { roadSurfaceHeight } from "./TrackSpline";
import type { RoadHit, TrackSpline } from "./TrackSpline";

/** One tile's heights: `n` x `n` vertices at `cell` metres from the tile's minimum corner (x0, z0), row-major [iz * n + ix]. */
export interface Tile {
  tx: number;
  tz: number;
  x0: number;
  z0: number;
  cell: number;
  n: number;
  near: boolean;
  heights: Float32Array;
}

export interface TileLayout {
  tileSize: number;
  /** Tiles per side. */
  count: number;
  /** Terrain side, metres (= count * tileSize). */
  size: number;
  /** Vertex spacing per LOD, finest first. */
  lods: number[];
  corridor: number;
}

export function tileLayout(spec: TerrainSpec): TileLayout {
  const t = spec.tiles;
  if (!t) throw new Error("tileLayout: the terrain has no tiles spec");
  const problem = tilesSpecProblem(spec.size, t);
  if (problem) throw new Error(`TerrainSpec.tiles: ${problem}`);
  return {
    tileSize: t.tileSize,
    count: Math.round(spec.size / t.tileSize),
    size: spec.size,
    lods: t.lods.slice(),
    corridor: t.corridor ?? TUNING.longMap.terrain.corridor,
  };
}

/** What is wrong with a tiles spec (null: fine): the size is whole tiles, every LOD spacing divides the tile and is a
 *  multiple of the one before. */
export function tilesSpecProblem(size: number, t: TerrainTilesSpec): string | null {
  if (!(t.tileSize > 0)) return "tileSize must be positive";
  if (t.lods.length < 1) return "lods needs at least one spacing";
  if (Math.abs(size / t.tileSize - Math.round(size / t.tileSize)) > 1e-9)
    return `size ${size} is not a whole number of tiles`;
  for (let i = 0; i < t.lods.length; i++) {
    const c = t.lods[i]!;
    if (!(c > 0) || Math.abs(t.tileSize / c - Math.round(t.tileSize / c)) > 1e-9)
      return `lod spacing ${c} does not divide the tile`;
    if (i > 0) {
      const r = c / t.lods[i - 1]!;
      if (Math.abs(r - Math.round(r)) > 1e-9 || r < 1) return `lod spacing ${c} is not a multiple of ${t.lods[i - 1]}`;
    }
  }
  return null;
}

/** Heights of a tiled terrain, with the same query as `sampleTerrainHeights` per tile. */
export class TiledHeights {
  readonly half: number;
  /** Vertex spacing of a near tile (the finest LOD): what `Terrain.cell` reports. */
  readonly nearCell: number;
  private readonly tiles: Tile[];
  constructor(
    readonly layout: TileLayout,
    tiles: Tile[],
    /** A map with tunnels: the ground without the road pull and the tunnel trench (hills + trend + mounds), which the tunnel cap
     *  copies (`tunnelGround` of the single grid). Null otherwise. */
    readonly uncarved: ((x: number, z: number) => number) | null = null,
  ) {
    this.tiles = tiles;
    this.half = layout.size / 2;
    this.nearCell = layout.lods[0]!;
  }

  tileAt(tx: number, tz: number): Tile {
    return this.tiles[tz * this.layout.count + tx]!;
  }

  all(): readonly Tile[] {
    return this.tiles;
  }

  /** The near tiles as one grid at `stride` fine cells per point (roads only cross near tiles, so nothing else is asked for). A
   *  point on a tile border is stored in every tile that has it: `set` writes them all. With `out` the heights of a render
   *  LOD are written there instead (key = iz * n + ix), the tiles keep theirs. */
  grid(stride: number, out?: Map<number, number>): GroundGrid {
    const L = this.layout;
    const cell = this.nearCell * stride;
    const per = Math.round(L.tileSize / cell); // cells per tile
    const n = per * L.count + 1;
    const tileOf = (i: number): number => Math.min(L.count - 1, Math.floor(i / per));
    const get = (ix: number, iz: number): number => {
      const own = out?.get(iz * n + ix);
      if (own !== undefined) return own;
      const t = this.tileAt(tileOf(ix), tileOf(iz));
      if (!t.near) return this.sample(-this.half + ix * cell, -this.half + iz * cell);
      return t.heights[(iz - t.tz * per) * stride * t.n + (ix - t.tx * per) * stride]!;
    };
    const set = (ix: number, iz: number, h: number): void => {
      if (out) {
        out.set(iz * n + ix, h);
        return;
      }
      for (const tz of iz % per === 0 ? [iz / per - 1, iz / per] : [Math.floor(iz / per)])
        for (const tx of ix % per === 0 ? [ix / per - 1, ix / per] : [Math.floor(ix / per)]) {
          if (tx < 0 || tz < 0 || tx >= L.count || tz >= L.count) continue;
          const t = this.tileAt(tx, tz);
          if (t.near) t.heights[(iz - tz * per) * stride * t.n + (ix - tx * per) * stride] = h;
        }
    };
    return { x0: -this.half, z0: -this.half, cell, n, get, set };
  }

  /** Terrain height at (x, z), the same triangulation as each tile's mesh and heightfield. Clamped at the map edge. */
  sample(x: number, z: number): number {
    const L = this.layout;
    let tx = Math.floor((x + this.half) / L.tileSize);
    let tz = Math.floor((z + this.half) / L.tileSize);
    tx = tx < 0 ? 0 : tx >= L.count ? L.count - 1 : tx;
    tz = tz < 0 ? 0 : tz >= L.count ? L.count - 1 : tz;
    const t = this.tiles[tz * L.count + tx]!;
    // sampleTerrainHeights works on a square centred on the origin: shift the point into the tile's own frame
    return sampleTerrainHeights(
      t.heights,
      t.n,
      L.tileSize / 2,
      t.cell,
      x - (t.x0 + L.tileSize / 2),
      z - (t.z0 + L.tileSize / 2),
    );
  }
}

const smoothstep = (t: number): number => {
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return t * t * (3 - 2 * t);
};

/** Marks the tiles within `layout.corridor` metres of the road centre line (a square test per spline frame). */
export function nearTiles(layout: TileLayout, splines: TrackSpline | readonly TrackSpline[]): Uint8Array {
  const near = new Uint8Array(layout.count * layout.count);
  const half = layout.size / 2;
  const clamp = (v: number): number => (v < 0 ? 0 : v >= layout.count ? layout.count - 1 : v);
  for (const spline of Array.isArray(splines) ? (splines as readonly TrackSpline[]) : [splines as TrackSpline]) {
    const r = layout.corridor + spline.maxHalfWidth;
    for (let k = 0; k < spline.count; k++) {
      const x0 = clamp(Math.floor((spline.px[k]! - r + half) / layout.tileSize));
      const x1 = clamp(Math.floor((spline.px[k]! + r + half) / layout.tileSize));
      const z0 = clamp(Math.floor((spline.pz[k]! - r + half) / layout.tileSize));
      const z1 = clamp(Math.floor((spline.pz[k]! + r + half) / layout.tileSize));
      for (let tz = z0; tz <= z1; tz++) for (let tx = x0; tx <= x1; tx++) near[tz * layout.count + tx] = 1;
    }
  }
  return near;
}

/** The road-elevation trend grid of `terrainHeightsGen` (hills follow the road's rise and fall), splatted from the
 *  spline instead of looped per cell: the same sums in the same order, so the numbers are identical. */
function trendGrid(
  spec: TerrainSpec,
  splines: readonly TrackSpline[],
  base: number,
): { n: number; cell: number; data: Float32Array } {
  const T = TUNING.track.build;
  const half = spec.size / 2;
  const n = Math.max(2, Math.min(TUNING.longMap.terrain.trendMaxN, Math.round(spec.size / 40)));
  const cell = spec.size / (n - 1);
  const data = new Float32Array(n * n);
  if (!(spec.hillAmplitude > 0 && T.trendStrength > 0)) return { n, cell, data };
  const sigma = T.trendSigma;
  const inv = 1 / (2 * sigma * sigma);
  const cut = 3.2 * sigma;
  const step = 4;
  const eps = 0.05 * ((sigma * 2.5) / step);
  const sw = new Float64Array(n * n);
  const swy = new Float64Array(n * n);
  for (const spline of splines)
    for (let k = 0; k < spline.count; k += step) {
      const px = spline.px[k]!;
      const pz = spline.pz[k]!;
      const gx0 = Math.max(0, Math.floor((px - cut + half) / cell));
      const gx1 = Math.min(n - 1, Math.ceil((px + cut + half) / cell));
      const gz0 = Math.max(0, Math.floor((pz - cut + half) / cell));
      const gz1 = Math.min(n - 1, Math.ceil((pz + cut + half) / cell));
      for (let gz = gz0; gz <= gz1; gz++) {
        const z = -half + gz * cell;
        for (let gx = gx0; gx <= gx1; gx++) {
          const x = -half + gx * cell;
          const dx = px - x;
          const dz = pz - z;
          const d2 = dx * dx + dz * dz;
          if (d2 > cut * cut) continue;
          const w = Math.exp(-d2 * inv);
          sw[gz * n + gx]! += w;
          swy[gz * n + gx]! += w * (spline.py[k]! - base);
        }
      }
    }
  for (let i = 0; i < n * n; i++) data[i] = (T.trendStrength * swy[i]!) / (sw[i]! + eps);
  return { n, cell, data };
}

/**
 * Computes every tile's heights (resumable, core/slicing.ts). Near tiles at the finest spacing, far tiles at the
 * coarsest. Deterministic: a pure function of (spec, spline, bridges, seed).
 */
export function* tiledHeightsGen(
  spec: TerrainSpec,
  spline: TrackSpline,
  bridges: readonly BridgeRange[],
  seed: number,
  /** Tunnels (the trench along the road and the uncarved ground for the cap) and route branches (their roads pull the
   *  terrain like the main road). Both optional: a map with neither gets the same heights as before. */
  opts: { tunnels?: readonly TunnelSpec[]; net?: RoadNet } = {},
): Sliced<TiledHeights> {
  const tunnels = opts.tunnels ?? [];
  const net = opts.net;
  const roads: {
    roadHits(x: number, z: number, maxDist: number, out: RoadHit[]): number;
    readonly maxHalfWidth: number;
  } = net ?? spline;
  const roadSplines = net ? net.splines : [spline];
  const tunnelDimsList = tunnels.map(tunnelDims);
  const layout = tileLayout(spec);
  const half = layout.size / 2;
  const T = TUNING.track.build;
  const base = spec.baseHeight ?? 0;
  const amp = spec.hillAmplitude;
  const wavelength = Math.max(1, spec.hillWavelength);
  const flat = spec.flatMargin;
  const blend = Math.max(0.01, spec.blendWidth);
  const reach = roads.maxHalfWidth + flat + blend;
  const mounds = spec.mounds ?? [];
  const bridgeFloor = spec.bridgeFloor ?? -Infinity;
  const fbm = terrainNoise(seed);
  const trend = trendGrid(spec, roadSplines, base);
  yield 0.1;
  const trendAt = (x: number, z: number): number => {
    let gx = (x + half) / trend.cell;
    let gz = (z + half) / trend.cell;
    gx = Math.max(0, Math.min(trend.n - 1.0001, gx));
    gz = Math.max(0, Math.min(trend.n - 1.0001, gz));
    const ix = Math.floor(gx);
    const iz = Math.floor(gz);
    const fx = gx - ix;
    const fz = gz - iz;
    const a = trend.data[iz * trend.n + ix]!;
    const b = trend.data[iz * trend.n + ix + 1]!;
    const c = trend.data[(iz + 1) * trend.n + ix]!;
    const d = trend.data[(iz + 1) * trend.n + ix + 1]!;
    return a + (b - a) * fx + (c - a) * fz + (a - b - c + d) * fx * fz;
  };
  const bridgeAt = (s: number): BridgeRange | null => {
    for (const b of bridges) if (s >= b.from && s <= b.to) return b;
    return null;
  };
  const hits: RoadHit[] = [];
  const carve: { b: number; cap: number }[] = [];
  const heightAt = (x: number, z: number): number => {
    let h = base;
    if (amp > 0) h += amp * fbm(x / wavelength, z / wavelength) + trendAt(x, z);
    h += moundHeight(mounds, x, z);
    const uncarved = h;
    const n = roads.roadHits(x, z, reach, hits);
    if (n === 0) return h;
    let wSum = 0;
    let wTarget = 0;
    let wMax = 0;
    carve.length = 0;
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
    if (tunnels.length > 0) {
      // tunnel trench (as terrainHeightsGen): the pass deepest in a tunnel zone decides; inside its corridor the ground is the
      // road surface, rising within one cell to the uncarved ground
      let zw = 0;
      let zq = -1;
      let zi = 0;
      for (let q = 0; q < n; q++) {
        const zone = tunnelZone(tunnels, hits[q]!.lap, spline.length);
        if (zone.w > zw) {
          zw = zone.w;
          zq = q;
          zi = zone.index;
        }
      }
      if (zq >= 0) {
        const hit = hits[zq]!;
        const lat = Math.abs(hit.lateral);
        const road = roadSurfaceHeight(hit, Math.max(-hit.hw, Math.min(hit.hw, hit.lateral))) - TERRAIN_BELOW_ROAD;
        const k = smoothstep((lat - corridorHalfWidth(hit.hw, tunnelDimsList[zi]!)) / layout.lods[0]!);
        h += (road + (uncarved - road) * k - h) * zw;
      }
    }
    return h;
  };
  const groundOf = (x: number, z: number): number => {
    let h = base;
    if (amp > 0) h += amp * fbm(x / wavelength, z / wavelength) + trendAt(x, z);
    return h + moundHeight(mounds, x, z);
  };

  const near = nearTiles(layout, roadSplines);
  const farCell = layout.lods[layout.lods.length - 1]!;
  const tiles: Tile[] = [];
  for (let tz = 0; tz < layout.count; tz++) {
    yield 0.1 + (0.9 * tz) / layout.count;
    for (let tx = 0; tx < layout.count; tx++) {
      const isNear = near[tz * layout.count + tx] === 1;
      const cell = isNear ? layout.lods[0]! : farCell;
      const n = Math.round(layout.tileSize / cell) + 1;
      const x0 = -half + tx * layout.tileSize;
      const z0 = -half + tz * layout.tileSize;
      const heights = new Float32Array(n * n);
      for (let iz = 0; iz < n; iz++) {
        const z = z0 + iz * cell;
        for (let ix = 0; ix < n; ix++) heights[iz * n + ix] = heightAt(x0 + ix * cell, z);
      }
      tiles.push({ tx, tz, x0, z0, cell, n, near: isNear, heights });
    }
  }
  const tiled = new TiledHeights(layout, tiles, tunnels.length > 0 ? groundOf : null);
  yield* clearRoadGen(tiled.grid(1), roadSplines, ROAD_CLEARANCE);
  return tiled;
}

// ---------------------------------------------------------------------------------------------------- mesh data

/** Render mesh data of one tile at `stride` data cells per vertex (LOD spacing = cell * stride), skirt included. */
export interface TileMeshData {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  indices: Uint32Array;
  /** Triangles in `indices` (surface + skirt). */
  triangles: number;
}

/** The points of a coarse render LOD that must sit lower than the data so the road stays visible (its larger triangles cut off the
 *  dips the fine ground has): render only. The tunnel cap mesh covers what is lowered over a tunnel. */
export function lodRoadHeights(
  tiled: TiledHeights,
  splines: readonly TrackSpline[],
  stride: number,
): Map<number, number> {
  const out = new Map<number, number>();
  runSync(clearRoadGen(tiled.grid(stride, out), splines, ROAD_CLEARANCE));
  return out;
}

/** Vertices per side of the surface grid of a tile of `n` data vertices at `stride`. */
export const lodVerts = (n: number, stride: number): number => Math.floor((n - 1) / stride) + 1;

/** Triangles of a tile LOD: the surface grid plus a two-sided skirt around its edge. */
export function lodTriangles(n: number, stride: number): number {
  const m = lodVerts(n, stride);
  return (m - 1) * (m - 1) * 2 + 4 * (m - 1) * 4;
}

/**
 * The mesh of one tile at one LOD: the tile's own vertices at `stride` (so every LOD is the data's subsampling), the
 * same b-c diagonal as the collider, normals from the neighbouring terrain (seamless across tiles) and a skirt (a
 * wall hanging `skirtDepth` below the edge, drawn from both sides) that hides the cracks where neighbouring LODs differ.
 */
export function tileMeshData(
  tiled: TiledHeights,
  tile: Tile,
  stride: number,
  skirtDepth: number,
  /** Heights of this LOD that differ from the data (`lodRoadHeights`), keyed as `TiledHeights.grid(stride)`. */
  lowered?: ReadonlyMap<number, number>,
): TileMeshData {
  const m = lodVerts(tile.n, stride);
  const step = tile.cell * stride;
  const surfaceVerts = m * m;
  const skirtVerts = 4 * m;
  const total = surfaceVerts + skirtVerts;
  const positions = new Float32Array(total * 3);
  const normals = new Float32Array(total * 3);
  const uvs = new Float32Array(total * 2);
  const gn = (m - 1) * tiled.layout.count + 1;
  for (let iz = 0; iz < m; iz++) {
    for (let ix = 0; ix < m; ix++) {
      const i = iz * m + ix;
      const key = (tile.tz * (m - 1) + iz) * gn + tile.tx * (m - 1) + ix;
      const x = tile.x0 + ix * step;
      const z = tile.z0 + iz * step;
      positions[i * 3] = x;
      positions[i * 3 + 1] = lowered?.get(key) ?? tile.heights[iz * stride * tile.n + ix * stride]!;
      positions[i * 3 + 2] = z;
      uvs[i * 2] = x / 20;
      uvs[i * 2 + 1] = z / 20;
      const hl = tiled.sample(x - step, z);
      const hr = tiled.sample(x + step, z);
      const hd = tiled.sample(x, z - step);
      const hu = tiled.sample(x, z + step);
      const nx = (hl - hr) / (2 * step);
      const nz = (hd - hu) / (2 * step);
      const l = Math.hypot(nx, 1, nz);
      normals[i * 3] = nx / l;
      normals[i * 3 + 1] = 1 / l;
      normals[i * 3 + 2] = nz / l;
    }
  }
  const surfaceTris = (m - 1) * (m - 1) * 2;
  const indices = new Uint32Array((surfaceTris + 4 * (m - 1) * 4) * 3);
  let k = 0;
  for (let iz = 0; iz < m - 1; iz++) {
    for (let ix = 0; ix < m - 1; ix++) {
      const a = iz * m + ix;
      const b = a + 1;
      const c = a + m;
      const d = c + 1;
      indices[k++] = a;
      indices[k++] = b;
      indices[k++] = c;
      indices[k++] = b;
      indices[k++] = d;
      indices[k++] = c;
    }
  }
  // skirt: for each of the four edges a lowered copy of the edge vertices (same x / z / normal / uv), joined to the edge by
  // quads in both windings
  const edges: number[][] = [[], [], [], []];
  for (let q = 0; q < m; q++) {
    edges[0]!.push(q); // z = z0 row
    edges[1]!.push((m - 1) * m + q); // z = z1 row
    edges[2]!.push(q * m); // x = x0 column
    edges[3]!.push(q * m + (m - 1)); // x = x1 column
  }
  let v = surfaceVerts;
  for (const edge of edges) {
    const first = v;
    for (const src of edge) {
      positions[v * 3] = positions[src * 3]!;
      positions[v * 3 + 1] = positions[src * 3 + 1]! - skirtDepth;
      positions[v * 3 + 2] = positions[src * 3 + 2]!;
      normals[v * 3] = normals[src * 3]!;
      normals[v * 3 + 1] = normals[src * 3 + 1]!;
      normals[v * 3 + 2] = normals[src * 3 + 2]!;
      uvs[v * 2] = uvs[src * 2]!;
      uvs[v * 2 + 1] = uvs[src * 2 + 1]!;
      v++;
    }
    for (let q = 0; q < m - 1; q++) {
      const t0 = edge[q]!;
      const t1 = edge[q + 1]!;
      const b0 = first + q;
      const b1 = first + q + 1;
      indices[k++] = t0;
      indices[k++] = t1;
      indices[k++] = b0;
      indices[k++] = t1;
      indices[k++] = b1;
      indices[k++] = b0;
      indices[k++] = t0;
      indices[k++] = b0;
      indices[k++] = t1;
      indices[k++] = t1;
      indices[k++] = b0;
      indices[k++] = b1;
    }
  }
  return { positions, normals, uvs, indices, triangles: k / 3 };
}

/** Skirt depth (m) for a LOD with the given vertex spacing. */
export function skirtDepthFor(spacing: number): number {
  const t = TUNING.longMap.terrain;
  return t.skirtBase + t.skirtPerCell * spacing;
}

// ---------------------------------------------------------------------------------------------------- LOD choice

/** Index of the render LOD for a camera at (cx, cz): the tile centre's distance against `distances` (LOD 1 from
 *  distances[0], LOD 2 from distances[1], ...). Mirrors what Babylon's addLODLevel does in the browser. */
export function lodForDistance(distance: number, distances: readonly number[]): number {
  let lod = 0;
  for (let i = 0; i < distances.length; i++) if (distance >= distances[i]!) lod = i + 1;
  return lod;
}

/** Render triangles in view from (cx, cz), at the camera's draw distance scale: every tile within `range` metres drawn
 *  at its LOD (a tile far tile only has its coarsest mesh). A budget estimate (no frustum test). */
export function visibleTileTriangles(
  tiled: TiledHeights,
  spec: TerrainTilesSpec,
  cx: number,
  cz: number,
  range: number,
): number {
  const L = tiled.layout;
  const dists = spec.lodDistances ?? TUNING.longMap.terrain.lodDistances;
  let tris = 0;
  for (const t of tiled.all()) {
    const mx = t.x0 + L.tileSize / 2;
    const mz = t.z0 + L.tileSize / 2;
    const d = Math.hypot(mx - cx, mz - cz);
    if (d >= range) continue; // Terrain culls a tile by its centre (addLODLevel(cull, null))
    const lodStrideOf = (lod: number): number => Math.round(L.lods[Math.min(lod, L.lods.length - 1)]! / t.cell);
    const want = lodForDistance(d, dists);
    // a far tile's data is already the coarsest: stride 1
    const stride = t.near ? lodStrideOf(want) : 1;
    tris += lodTriangles(t.n, Math.max(1, stride));
  }
  return tris;
}
