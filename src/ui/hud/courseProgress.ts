// The race progress drawn round the minimap: a line round the radar's rim (or, on a one-lap grand map, along the square
// map's border) from 12 o'clock clockwise back to 12 o'clock, the view car as a dot on it and the kilometres left.
// Pure: RaceSession feeds the race progress, the Minimap draws it.

/** Every round minimap (the radar) gets the progress line; the square map only on a grand map raced over one lap. */
export function showsCourseProgress(grand: boolean, totalLaps: number, round: boolean): boolean {
  return round || (grand && totalLaps === 1);
}

/** Race fractions of the lines across the progress line: the lap lines of a race over several laps, else the lap's sector
 *  starts (lap fractions, ascending; none on a map without sectors). */
export function courseTickFractions(totalLaps: number, sectorStarts: readonly number[]): number[] {
  if (totalLaps > 1) return Array.from({ length: totalLaps - 1 }, (_, i) => (i + 1) / totalLaps);
  return sectorStarts.filter((t) => t > 0 && t < 1);
}

/** Share of the race driven (0..1) from the race progress in laps (completed laps + fraction; slightly negative on the grid). */
export function courseFraction(progressLaps: number, totalLaps: number): number {
  if (!(totalLaps > 0) || !Number.isFinite(progressLaps)) return 0;
  return Math.min(1, Math.max(0, progressLaps / totalLaps));
}

/** Metres left to the finish for a race fraction over a race of `raceLengthM`. */
export function courseLeftM(fraction: number, raceLengthM: number): number {
  return Math.max(0, (1 - fraction) * raceLengthM);
}

/** "12.4 KM LEFT": rounded up to the next 100 m, so it reads 0.1 until the line; "FINISH" once there. */
export function courseLeftText(leftM: number): string {
  if (!(leftM > 0)) return "FINISH";
  const km = Math.ceil(leftM / 100 - 1e-9) / 10;
  return `${km.toFixed(1)} KM LEFT`;
}

/** A point on the progress line round the minimap and the direction of travel there (canvas radians: 0 = right, y down). */
export interface CoursePt {
  x: number;
  y: number;
  dir: number;
}

/** The round radar: the course runs clockwise round a circle from 12 o'clock (start and finish). */
export function ringPoint(fraction: number, cx: number, cy: number, r: number, out: CoursePt): CoursePt {
  const a = -Math.PI / 2 + 2 * Math.PI * fraction;
  out.x = cx + r * Math.cos(a);
  out.y = cy + r * Math.sin(a);
  out.dir = a + Math.PI / 2;
  return out;
}

/** Length of a rounded rectangle's outline (w x h, corner radius r). */
export function roundRectLength(w: number, h: number, r: number): number {
  return 2 * (w - 2 * r) + 2 * (h - 2 * r) + 2 * Math.PI * r;
}

/** The square map: the course runs clockwise along the rounded border (x0, y0, w, h, corner r) from the top centre. */
export function roundRectPoint(
  fraction: number,
  x0: number,
  y0: number,
  w: number,
  h: number,
  r: number,
  out: CoursePt,
): CoursePt {
  const sw = w - 2 * r;
  const sh = h - 2 * r;
  const q = (Math.PI * r) / 2;
  let d = Math.min(1, Math.max(0, fraction)) * roundRectLength(w, h, r);
  // the outline from the top centre, clockwise: a straight (length, start x, start y, direction), then the corner round
  // centres[i] (90 degrees); the last half straight ends at the start
  const runs: readonly (readonly [number, number, number, number])[] = [
    [sw / 2, x0 + w / 2, y0, 0],
    [sh, x0 + w, y0 + r, Math.PI / 2],
    [sw, x0 + w - r, y0 + h, Math.PI],
    [sh, x0, y0 + h - r, -Math.PI / 2],
    [sw / 2, x0 + r, y0, 0],
  ];
  const centres: readonly (readonly [number, number])[] = [
    [x0 + w - r, y0 + r],
    [x0 + w - r, y0 + h - r],
    [x0 + r, y0 + h - r],
    [x0 + r, y0 + r],
  ];
  for (let i = 0; i < runs.length; i++) {
    const [len, sx, sy, dir] = runs[i]!;
    if (d <= len || i === runs.length - 1) {
      const t = Math.min(d, len);
      out.x = sx + Math.cos(dir) * t;
      out.y = sy + Math.sin(dir) * t;
      out.dir = dir;
      return out;
    }
    d -= len;
    if (d <= q) {
      const a = dir - Math.PI / 2 + d / r; // from the corner centre: the arc starts square to the straight
      const [cx, cy] = centres[i]!;
      out.x = cx + r * Math.cos(a);
      out.y = cy + r * Math.sin(a);
      out.dir = a + Math.PI / 2;
      return out;
    }
    d -= q;
  }
  return out;
}

/** One piece of the square map's driven part, drawn from the top centre on: a straight to (x, y), or a clockwise arc. */
export type CoursePiece =
  { kind: "line"; x: number; y: number } | { kind: "arc"; cx: number; cy: number; r: number; a0: number; a1: number };

/** The driven part of the rounded border (the course from the top centre, clockwise, up to `fraction`) as explicit pieces:
 *  the Minimap draws exactly this path instead of dashing the whole outline (a dash pattern a browser ignores strokes all
 *  of it). Start the path at (x0 + w / 2, y0). */
export function roundRectPieces(
  fraction: number,
  x0: number,
  y0: number,
  w: number,
  h: number,
  r: number,
): CoursePiece[] {
  const sw = w - 2 * r;
  const sh = h - 2 * r;
  const q = (Math.PI * r) / 2;
  let d = Math.min(1, Math.max(0, fraction)) * roundRectLength(w, h, r);
  const runs: readonly (readonly [number, number, number, number])[] = [
    [sw / 2, x0 + w / 2, y0, 0],
    [sh, x0 + w, y0 + r, Math.PI / 2],
    [sw, x0 + w - r, y0 + h, Math.PI],
    [sh, x0, y0 + h - r, -Math.PI / 2],
    [sw / 2, x0 + r, y0, 0],
  ];
  const centres: readonly (readonly [number, number])[] = [
    [x0 + w - r, y0 + r],
    [x0 + w - r, y0 + h - r],
    [x0 + r, y0 + h - r],
    [x0 + r, y0 + r],
  ];
  const out: CoursePiece[] = [];
  for (let i = 0; i < runs.length && d > 0; i++) {
    const [len, sx, sy, dir] = runs[i]!;
    const t = Math.min(d, len);
    out.push({ kind: "line", x: sx + Math.cos(dir) * t, y: sy + Math.sin(dir) * t });
    d -= t;
    if (d <= 0 || i === runs.length - 1) break;
    const arc = Math.min(d, q);
    const a0 = dir - Math.PI / 2;
    const [cx, cy] = centres[i]!;
    out.push({ kind: "arc", cx, cy, r, a0, a1: a0 + arc / r });
    d -= arc;
  }
  return out;
}
