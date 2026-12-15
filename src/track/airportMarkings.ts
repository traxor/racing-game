// Airport paint (MapDefinition.airport): runway markings (edge lines, dashed centreline, threshold bars, numbers, aiming point,
// touchdown marks, the closed-runway crosses), taxiway centrelines and the holding lines at the aircraft crossings, as flat
// coloured rectangles in world space. Pure and deterministic (no Babylon, no DOM); src/scenery/AirportRender.ts merges them
// into one decal mesh just over the road.
import type { AirportCrossing, AirportRunway, AirportSpec, AirportTaxiway } from "../maps/types";

/** An oriented flat rectangle: centre, heading (0 = +Z, the rectangle's long side usually along it), half sizes
 *  across (`hu`) and along (`hv`) the heading, colour. */
export interface PaintRect {
  x: number;
  z: number;
  heading: number;
  hu: number;
  hv: number;
  color: readonly [number, number, number];
}

export const WHITE = [0.9, 0.9, 0.88] as const;
export const YELLOW = [0.92, 0.72, 0.12] as const;
const RED = [0.7, 0.1, 0.08] as const;

/** Marking dimensions (metres), after the usual runway standard scaled to a 46 m runway. */
export const PAINT = {
  edgeInset: 1.6,
  edgeWidth: 0.45,
  dashLength: 30,
  dashGap: 20,
  dashWidth: 0.9,
  dashFromEnd: 60,
  thresholdBars: 6,
  thresholdBarLength: 30,
  thresholdBarWidth: 1.8,
  thresholdBarPitch: 3.6,
  numberFromEnd: 48,
  numberHeight: 12,
  numberWidth: 5.4,
  numberStroke: 1.1,
  aimingFromEnd: 300,
  touchdownAt: [150, 450, 600, 750],
  taxiLineWidth: 0.35,
  crossLinePitch: 1.6,
} as const;

const rect = (
  out: PaintRect[],
  x: number,
  z: number,
  heading: number,
  hu: number,
  hv: number,
  color: readonly [number, number, number],
): void => {
  out.push({ x, z, heading, hu, hv, color });
};

/** Point `along` metres along heading from (x, z) and `across` to its right. */
function at(x: number, z: number, heading: number, along: number, across: number): [number, number] {
  const fx = Math.sin(heading);
  const fz = Math.cos(heading);
  return [x + fx * along + fz * across, z + fz * along - fx * across];
}

/** Seven-segment glyphs (a, b, c, d, e, f, g) of the runway digits and letters. */
const GLYPHS: Record<string, string> = {
  "0": "abcdef",
  "1": "bc",
  "2": "abged",
  "3": "abgcd",
  "4": "fgbc",
  "5": "afgcd",
  "6": "afgedc",
  "7": "abc",
  "8": "abcdefg",
  "9": "abcdfg",
  L: "fed",
  R: "abfeg",
};

/** The strokes of one glyph as rectangles; the glyph stands on the ground reading along `heading` (its top towards the
 *  heading's direction), centred at (cx, cz). */
export function glyphRects(
  out: PaintRect[],
  ch: string,
  cx: number,
  cz: number,
  heading: number,
  height: number,
  width: number,
  stroke: number,
  color: readonly [number, number, number],
): void {
  const segs = GLYPHS[ch];
  if (!segs) return;
  const h2 = height / 2;
  const w2 = width / 2;
  const s2 = stroke / 2;
  // segment centres (across, along) and half sizes (hu across, hv along)
  const def: Record<string, [number, number, number, number]> = {
    a: [0, h2 - s2, w2, s2],
    d: [0, -h2 + s2, w2, s2],
    g: [0, 0, w2, s2],
    f: [-w2 + s2, h2 / 2, s2, h2 / 2],
    b: [w2 - s2, h2 / 2, s2, h2 / 2],
    e: [-w2 + s2, -h2 / 2, s2, h2 / 2],
    c: [w2 - s2, -h2 / 2, s2, h2 / 2],
  };
  for (const k of segs) {
    const [u, v, hu, hv] = def[k]!;
    const [x, z] = at(cx, cz, heading, v, u);
    rect(out, x, z, heading, hu, hv, color);
  }
}

/** A big X across a runway (the closed-runway cross), two diagonal bars. */
function crossRects(
  out: PaintRect[],
  x: number,
  z: number,
  heading: number,
  size: number,
  color: readonly [number, number, number],
): void {
  const a = Math.atan2(size, size);
  rect(out, x, z, heading + a, 0.9, size * 0.72, color);
  rect(out, x, z, heading - a, 0.9, size * 0.72, color);
}

export function runwayRects(r: AirportRunway): PaintRect[] {
  const out: PaintRect[] = [];
  const dx = r.x1 - r.x0;
  const dz = r.z1 - r.z0;
  const len = Math.hypot(dx, dz);
  const h = Math.atan2(dx, dz); // heading of the runway's start-to-end direction
  const cx = (r.x0 + r.x1) / 2;
  const cz = (r.z0 + r.z1) / 2;
  const half = r.width / 2;
  const P = PAINT;
  // edge lines
  for (const side of [-1, 1]) {
    const [x, z] = at(cx, cz, h, 0, side * (half - P.edgeInset));
    rect(out, x, z, h, P.edgeWidth / 2, len / 2, WHITE);
  }
  // dashed centreline
  const pitch = P.dashLength + P.dashGap;
  for (let s = P.dashFromEnd; s + P.dashLength <= len - P.dashFromEnd; s += pitch) {
    const [x, z] = at(r.x0, r.z0, h, s + P.dashLength / 2, 0);
    rect(out, x, z, h, P.dashWidth / 2, P.dashLength / 2, WHITE);
  }
  // each end: threshold bars, the number, aiming point and touchdown marks (seen from that end)
  for (const end of [0, 1] as const) {
    const base = end === 0 ? [r.x0, r.z0] : [r.x1, r.z1];
    const eh = end === 0 ? h : h + Math.PI; // heading of a car landing on this end
    const label = r.numbers[end];
    // threshold bars: two groups either side of the centre
    for (let k = 0; k < P.thresholdBars; k++) {
      for (const side of [-1, 1]) {
        const across = side * (3 + (k + 0.5) * P.thresholdBarPitch);
        const [x, z] = at(base[0]!, base[1]!, eh, 6 + P.thresholdBarLength / 2, across);
        rect(out, x, z, eh, P.thresholdBarWidth / 2, P.thresholdBarLength / 2, WHITE);
      }
    }
    // the number: digits side by side, readable from the approach (their tops point down the runway)
    const n = label.length;
    const gap = P.numberWidth + 1.8;
    for (let i = 0; i < n; i++) {
      const across = (i - (n - 1) / 2) * gap;
      const [x, z] = at(base[0]!, base[1]!, eh, 6 + P.thresholdBarLength + 6 + P.numberHeight / 2, across);
      glyphRects(out, label[i]!, x, z, eh + Math.PI, P.numberHeight, P.numberWidth, P.numberStroke, WHITE);
    }
    // aiming point: two wide bars
    for (const side of [-1, 1]) {
      const [x, z] = at(base[0]!, base[1]!, eh, P.aimingFromEnd + 15, side * 0.2 * r.width);
      rect(out, x, z, eh, 3, 15, WHITE);
    }
    // touchdown zone marks: pairs of short bars
    for (const d of P.touchdownAt) {
      for (const side of [-1, 1]) {
        for (const k of [0, 1]) {
          const [x, z] = at(base[0]!, base[1]!, eh, d + 11, side * (0.1 * r.width + 1.8 * k * 2));
          rect(out, x, z, eh, 0.85, 11, WHITE);
        }
      }
    }
    if (r.closed) {
      const [x, z] = at(base[0]!, base[1]!, eh, 6 + P.thresholdBarLength + 6 + P.numberHeight + 30, 0);
      crossRects(out, x, z, eh, 18, YELLOW);
    }
  }
  // mid-runway crosses of a closed runway: every 600 m
  if (r.closed) {
    for (let s = 600; s < len - 300; s += 600) {
      const [x, z] = at(r.x0, r.z0, h, s, 0);
      crossRects(out, x, z, h, 18, YELLOW);
    }
  }
  return out;
}

export function taxiwayRects(t: AirportTaxiway): PaintRect[] {
  const out: PaintRect[] = [];
  for (let i = 0; i + 1 < t.points.length; i++) {
    const a = t.points[i]!;
    const b = t.points[i + 1]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 0.1) continue;
    const h = Math.atan2(b[0] - a[0], b[1] - a[1]);
    rect(out, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2, h, PAINT.taxiLineWidth / 2, len / 2, YELLOW);
    // the taxiway's edge lines (a pair of thin yellow lines either side of the strip)
    for (const side of [-1, 1]) {
      const [x, z] = at((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, h, 0, side * (t.width / 2 - 1));
      rect(out, x, z, h, 0.15, len / 2, YELLOW);
    }
  }
  return out;
}

/** The holding lines at an aircraft crossing of the route: a yellow double bar across the road each side of the taxiway
 *  and the taxiway's centreline carried over the road (the aircraft's path). */
export function crossingRects(c: AirportCrossing, taxiHalfWidth: number): PaintRect[] {
  const out: PaintRect[] = [];
  // across the road, the road direction is perpendicular to the taxiway's heading
  for (const side of [-1, 1]) {
    const off = side * (taxiHalfWidth + 5);
    for (const k of [0, 1]) {
      const [x, z] = at(c.x, c.z, c.heading + Math.PI / 2, off + side * k * 1.1, 0);
      // a bar across the road (long side along the taxiway heading)
      rect(out, x, z, c.heading, 0.28, c.halfWidth + 1, YELLOW);
    }
    // the red stop bar (a flat red stripe under the lights)
    const [x, z] = at(c.x, c.z, c.heading + Math.PI / 2, side * (taxiHalfWidth + 8.5), 0);
    rect(out, x, z, c.heading, 0.4, c.halfWidth, RED);
  }
  return out;
}

/** Every painted rectangle of an airport. */
export function airportPaint(spec: AirportSpec): PaintRect[] {
  const out: PaintRect[] = [];
  for (const r of spec.runways) out.push(...runwayRects(r));
  for (const t of spec.taxiways) out.push(...taxiwayRects(t));
  for (const c of spec.crossings) out.push(...crossingRects(c, 15));
  // stand lead-in lines: each gate's yellow line from its nose to the apron edge
  for (const a of spec.aircraft) {
    const fx = Math.sin(a.heading);
    const fz = Math.cos(a.heading);
    const nose = 33 * (a.scale ?? 1);
    const len = 70;
    // from the stop point at the nose back under the aircraft and out behind its tail to the taxiway
    rect(out, a.x - fx * (len / 2), a.z - fz * (len / 2), a.heading, 0.2, nose + len / 2, YELLOW);
    rect(out, a.x + fx * (nose + 3), a.z + fz * (nose + 3), a.heading + Math.PI / 2, 0.25, 4, YELLOW); // the stop line
  }
  return out;
}
