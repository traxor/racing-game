// The Tab scoreboard's full-map overview on grand maps (plan v31 WP7): the whole lap polyline fitted into a box, and every
// racer as a dot at its position. Pure: points in, normalised coordinates out (0..1 on both axes, y down, aspect kept).
import { TUNING } from "../../config/tuning";

export interface OverviewFit {
  /** The lap polyline, normalised to 0..1 in a box of aspect `aspect` (x / y); flat [x0, y0, x1, y1, ...]. */
  line: Float32Array;
  aspect: number;
  /** World -> normalised mapping. */
  minX: number;
  minZ: number;
  scale: number;
  offX: number;
  offY: number;
}

/** Samples `points` (world x/z pairs along the lap) down to `TUNING.longMap.overview.points` and fits them into a unit box. */
export function fitOverview(xs: ArrayLike<number>, zs: ArrayLike<number>, margin = 0.05): OverviewFit {
  const n = xs.length;
  const want = Math.min(n, TUNING.longMap.overview.points);
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < n; i++) {
    minX = Math.min(minX, xs[i]!);
    maxX = Math.max(maxX, xs[i]!);
    minZ = Math.min(minZ, zs[i]!);
    maxZ = Math.max(maxZ, zs[i]!);
  }
  const w = Math.max(1e-6, maxX - minX);
  const h = Math.max(1e-6, maxZ - minZ);
  const span = Math.max(w, h);
  const scale = (1 - 2 * margin) / span;
  const offX = margin + ((1 - 2 * margin) - w * scale) / 2;
  const offY = margin + ((1 - 2 * margin) - h * scale) / 2;
  const line = new Float32Array(want * 2);
  for (let k = 0; k < want; k++) {
    const i = Math.floor((k * n) / want);
    line[k * 2] = (xs[i]! - minX) * scale + offX;
    line[k * 2 + 1] = (zs[i]! - minZ) * scale + offY;
  }
  return { line, aspect: 1, minX, minZ, scale, offX, offY };
}

export interface OverviewDot {
  x: number;
  y: number;
  color: string;
  you: boolean;
}

/** What the scoreboard draws: the fitted lap line and one dot per racer. */
export interface OverviewFrame {
  fit: OverviewFit;
  dots: readonly OverviewDot[];
}

/** Draws a frame into a square 2D canvas context of `size` pixels. */
export function drawOverview(c: CanvasRenderingContext2D, size: number, f: OverviewFrame): void {
  c.clearRect(0, 0, size, size);
  const L = f.fit.line;
  c.lineJoin = "round";
  c.strokeStyle = "rgba(255,255,255,0.55)";
  c.lineWidth = 3;
  c.beginPath();
  for (let i = 0; i < L.length; i += 2) {
    const x = L[i]! * size;
    const y = L[i + 1]! * size;
    if (i === 0) c.moveTo(x, y);
    else c.lineTo(x, y);
  }
  c.closePath();
  c.stroke();
  for (const d of f.dots) {
    c.fillStyle = d.color;
    c.strokeStyle = d.you ? "#fff" : "rgba(0,0,0,0.7)";
    c.lineWidth = d.you ? 3 : 1.5;
    c.beginPath();
    c.arc(d.x * size, d.y * size, d.you ? 7 : 5, 0, Math.PI * 2);
    c.fill();
    c.stroke();
  }
}

/** A world position in the fitted box. */
export function overviewPoint(fit: OverviewFit, x: number, z: number): { x: number; y: number } {
  return { x: (x - fit.minX) * fit.scale + fit.offX, y: (z - fit.minZ) * fit.scale + fit.offY };
}
