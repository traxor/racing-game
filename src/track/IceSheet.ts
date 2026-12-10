// IceSheet: the heights of a frozen lake's ice sheet (docs/PLAN-v8-snow.md WP2). Pure (no Babylon, no DOM).
//
// The sheet is flat at the water level over the lake outline, with low snow berms (`FrozenLakeSpec.berm`) just outside
// both edges of the ploughed ice lane wherever it crosses the lake. It is a square grid of heights over the outline's
// bounding box (a Havok heightfield and the render mesh read the same numbers; Track.heightAt reads it bilinearly).
// The terrain around the lake stays above the water level + LAKE_DRY_MARGIN, so outside the outline the terrain is the
// higher surface and the sheet (kept flat at the water level there) is buried.
import type { FrozenLakeSpec } from "../maps/types";
import { pointInPolygon } from "./Terrain";

/** A frame of the ice lane (horizontal position, tangent, right vector, road height, half-width). */
export interface IceLaneFrame {
  x: number;
  y: number;
  z: number;
  tx: number;
  tz: number;
  rx: number;
  rz: number;
  hw: number;
}

export interface IceSheetGrid {
  /** World x / z of sample (0, 0). */
  minX: number;
  minZ: number;
  /** Side of the square the grid covers, metres. */
  size: number;
  /** Samples per side (n x n); cell = size / (n - 1). */
  n: number;
  cell: number;
  waterLevel: number;
  /** heights[iz * n + ix], absolute y of the sheet's top. */
  heights: Float32Array;
  /** Lake outline (the sheet exists inside it). */
  lake: readonly (readonly [number, number])[];
}

export interface IceSheetNumbers {
  /** Grid cell, metres. */
  cell: number;
  /** Berm width beside the lane edge, metres, and where its peak lies. */
  bermWidth: number;
  bermPeak: number;
}

const smooth = (t: number): number => {
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return t * t * (3 - 2 * t);
};

/**
 * Berm height above the water level at `t` metres beyond the lane edge: from the lane's own height `edge` (so there is
 * no step at the edge) up to `peak` at `peakAt`, then down to 0 at `width`. 0 beyond. Smooth (ridge, not a wall).
 */
export function bermHeight(t: number, edge: number, peak: number, peakAt: number, width: number): number {
  if (t < 0 || t >= width || peak <= 0) return 0;
  if (t <= peakAt) return edge + (peak - edge) * smooth(t / peakAt);
  return peak * (1 - smooth((t - peakAt) / (width - peakAt)));
}

/** Builds the grid for a frozen lake. `frames`: the lane's frames (any spacing `ds` <= ~2 m), only the part inside the lake gets berms. */
export function buildIceSheet(
  frozen: FrozenLakeSpec,
  waterLevel: number,
  frames: readonly IceLaneFrame[],
  ds: number,
  num: IceSheetNumbers,
): IceSheetGrid {
  let x0 = Infinity;
  let x1 = -Infinity;
  let z0 = Infinity;
  let z1 = -Infinity;
  for (const [x, z] of frozen.lake) {
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x);
    z0 = Math.min(z0, z);
    z1 = Math.max(z1, z);
  }
  const margin = 4;
  const size = Math.max(x1 - x0, z1 - z0) + 2 * margin;
  const n = Math.max(2, Math.ceil(size / num.cell) + 1);
  const cell = size / (n - 1);
  const minX = (x0 + x1) / 2 - size / 2;
  const minZ = (z0 + z1) / 2 - size / 2;
  const heights = new Float32Array(n * n).fill(waterLevel);
  const grid: IceSheetGrid = { minX, minZ, size, n, cell, waterLevel, heights, lake: frozen.lake };

  if (frozen.berm > 0) {
    const W = num.bermWidth;
    for (const f of frames) {
      const hl = Math.hypot(f.tx, f.tz) || 1;
      const hr = Math.hypot(f.rx, f.rz) || 1;
      const tx = f.tx / hl;
      const tz = f.tz / hl;
      const rx = f.rx / hr;
      const rz = f.rz / hr;
      const E = f.hw + W;
      const L = ds * 0.6;
      const edge = Math.max(0, f.y - waterLevel);
      // the oriented rectangle's bounding box in grid indices
      const ex = Math.abs(rx) * E + Math.abs(tx) * L;
      const ez = Math.abs(rz) * E + Math.abs(tz) * L;
      const ia = Math.max(0, Math.floor((f.x - ex - minX) / cell));
      const ib = Math.min(n - 1, Math.ceil((f.x + ex - minX) / cell));
      const ja = Math.max(0, Math.floor((f.z - ez - minZ) / cell));
      const jb = Math.min(n - 1, Math.ceil((f.z + ez - minZ) / cell));
      for (let iz = ja; iz <= jb; iz++) {
        for (let ix = ia; ix <= ib; ix++) {
          const wx = minX + ix * cell;
          const wz = minZ + iz * cell;
          const dx = wx - f.x;
          const dz = wz - f.z;
          if (Math.abs(dx * tx + dz * tz) > L) continue;
          const t = Math.abs(dx * rx + dz * rz) - f.hw;
          if (t < 0 || t >= W) continue;
          const h = waterLevel + bermHeight(t, edge, frozen.berm, num.bermPeak, W);
          const k = iz * n + ix;
          if (h > heights[k]! && pointInPolygon(frozen.lake, wx, wz)) heights[k] = h;
        }
      }
    }
  }
  return grid;
}

/** The sheet's top at (x, z): bilinear over the grid; -Infinity outside the grid's square. Flat at the water level
 *  anywhere there is no berm (including outside the outline, where the terrain is the higher surface: use max). */
export function iceSheetHeight(g: IceSheetGrid, x: number, z: number): number {
  const fx = (x - g.minX) / g.cell;
  const fz = (z - g.minZ) / g.cell;
  if (fx < 0 || fz < 0 || fx > g.n - 1 || fz > g.n - 1) return -Infinity;
  const ix = Math.min(g.n - 2, Math.floor(fx));
  const iz = Math.min(g.n - 2, Math.floor(fz));
  const tx = fx - ix;
  const tz = fz - iz;
  const H = g.heights;
  const k = iz * g.n + ix;
  const a = H[k]! + (H[k + 1]! - H[k]!) * tx;
  const b = H[k + g.n]! + (H[k + g.n + 1]! - H[k + g.n]!) * tx;
  return a + (b - a) * tz;
}

/** (x, z) is on the ice sheet: inside the lake outline. */
export function iceSheetCovers(g: IceSheetGrid, x: number, z: number): boolean {
  return pointInPolygon(g.lake, x, z);
}

/** Where the marker poles stand (decorative, not solid): every `spacing` metres along the lane on both sides, on the
 *  berm's crest, only where the pole is on the ice sheet. Frames `ds` metres apart. */
export function iceMarkerSpots(
  g: IceSheetGrid,
  frames: readonly IceLaneFrame[],
  ds: number,
  spacing: number,
  offset: number,
): { x: number; y: number; z: number }[] {
  const out: { x: number; y: number; z: number }[] = [];
  const every = Math.max(1, Math.round(spacing / ds));
  for (let i = 0; i < frames.length; i += every) {
    const f = frames[i]!;
    const hr = Math.hypot(f.rx, f.rz) || 1;
    for (const side of [-1, 1]) {
      const x = f.x + (f.rx / hr) * side * (f.hw + offset);
      const z = f.z + (f.rz / hr) * side * (f.hw + offset);
      if (!pointInPolygon(g.lake, x, z)) continue;
      out.push({ x, y: iceSheetHeight(g, x, z), z });
    }
  }
  return out;
}
