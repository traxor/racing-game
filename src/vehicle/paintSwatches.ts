// Player paint colours: linear albedos (what CarModel's paint material takes). Pure data, shared by the garage screen,
// the stored settings and the race. Original names; the first swatch is the default player colour.
export type LinearColor = readonly [number, number, number];

export interface PaintSwatch {
  id: string;
  name: string;
  /** Linear albedo, each channel 0..1. */
  color: LinearColor;
}

export const PAINT_SWATCHES: readonly PaintSwatch[] = [
  { id: "cobalt", name: "Cobalt", color: [0.012, 0.08, 0.55] },
  { id: "crimson", name: "Crimson", color: [0.5, 0.015, 0.02] },
  { id: "pearl", name: "Pearl", color: [0.7, 0.7, 0.68] },
  { id: "graphite", name: "Graphite", color: [0.04, 0.045, 0.05] },
  { id: "forest", name: "Forest", color: [0.02, 0.22, 0.07] },
  { id: "amber", name: "Amber", color: [0.8, 0.38, 0.01] },
];

export const DEFAULT_CAR_COLOR: LinearColor = PAINT_SWATCHES[0]!.color;

/** A stored colour: three finite numbers in 0..1, else null. */
export function parseLinearColor(v: unknown): [number, number, number] | null {
  if (!Array.isArray(v) || v.length !== 3) return null;
  if (!v.every((x) => typeof x === "number" && Number.isFinite(x) && x >= 0 && x <= 1)) return null;
  return [v[0] as number, v[1] as number, v[2] as number];
}

export function sameColor(a: LinearColor, b: LinearColor): boolean {
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
}
