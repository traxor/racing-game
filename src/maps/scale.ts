// Map size classes (plan v31 WP7): sprint / circuit / grand. Pure; the lap length is the spline length of the map's
// control points (a map may also name its scale).
import { TUNING } from "../config/tuning";
import type { ControlPoint, MapDefinition, MapScale } from "./types";

export interface ScaleDefaults {
  laps: number;
  minimap: "fixed" | "rotating";
  sectors: number;
}

/** Closed polyline length of the control points (an estimate of the lap length, a little short on curves). */
export function controlPolylineLength(points: readonly ControlPoint[]): number {
  let len = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i]!;
    const b = points[(i + 1) % points.length]!;
    len += Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
  }
  return len;
}

/** The scale class of a lap length in metres. */
export function scaleOfLength(lengthM: number): MapScale {
  const s = TUNING.longMap.scale;
  return lengthM < s.sprintMaxM ? "sprint" : lengthM < s.circuitMaxM ? "circuit" : "grand";
}

/** The map's scale: its own `scale`, else derived from the control polyline's length. */
export function mapScale(map: Pick<MapDefinition, "scale" | "controlPoints">): MapScale {
  return map.scale ?? scaleOfLength(controlPolylineLength(map.controlPoints));
}

export function scaleDefaults(scale: MapScale): ScaleDefaults {
  return TUNING.longMap.scaleDefaults[scale];
}

/** Sectors per lap of a map (0 = the HUD shows no sector times). */
export function sectorCount(map: Pick<MapDefinition, "scale" | "controlPoints"> & { sectorBounds?: number[] }): number {
  if (map.sectorBounds && map.sectorBounds.length > 0) return map.sectorBounds.length + 1;
  return scaleDefaults(mapScale(map)).sectors;
}

export function isGrand(map: Pick<MapDefinition, "scale" | "controlPoints">): boolean {
  return mapScale(map) === "grand";
}

/** The lap fractions where sectors 2..n start, ascending: the map's `sectorBounds` (lap distances, region starts) over the lap
 *  length, or null for equal sectors. */
export function sectorFractions(map: Pick<MapDefinition, "sectorBounds">, lapLength: number): number[] | null {
  const b = map.sectorBounds;
  return b && b.length > 0 ? b.map((d) => d / lapLength) : null;
}
