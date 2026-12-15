// Pure expansion of map placement shorthands into plain TrackPlacements (no Babylon, unit-checked).
import type { ItemRow, RampSpec, TrackPlacement } from "../maps/types";
import { airBoxPlacement } from "./rampFlight";

/** The boxes of the item rows as single placements: rows in list order, boxes left to right (- lateral first). */
export function expandItemRows(rows: readonly ItemRow[], defaultSpacing: number): TrackPlacement[] {
  const out: TrackPlacement[] = [];
  for (const r of rows) {
    const n = Math.max(1, Math.floor(r.count));
    const gap = r.spacing ?? defaultSpacing;
    const c = r.lateral ?? 0;
    for (let k = 0; k < n; k++) {
      const p: TrackPlacement = { distance: r.distance, lateral: c + (k - (n - 1) / 2) * gap };
      if (r.branch !== undefined) p.branch = r.branch;
      out.push(p);
    }
  }
  return out;
}

/** Every item box of a map in pickupSpots order: single pickups, then the rows' boxes, then one air box per ramp with
 *  `airBox: true` (map order) at its flight apex for TUNING.ramps.designSpeed (src/track/rampFlight.ts; `height` > 0).
 *  `downGradeAt(distance)`: the road's downhill grade at a lip (Track passes the spline's; default flat). */
export function allPickupPlacements(
  map: { pickups: readonly TrackPlacement[]; itemRows?: readonly ItemRow[]; ramps?: readonly RampSpec[] },
  defaultSpacing: number,
  downGradeAt?: (distance: number) => number,
): TrackPlacement[] {
  const air = (map.ramps ?? [])
    .filter((r) => r.airBox)
    .map((r) => {
      const p = airBoxPlacement(r, { downGrade: downGradeAt?.(r.distance) ?? 0 });
      return r.branch !== undefined ? { ...p, branch: r.branch } : p;
    });
  return [...map.pickups, ...expandItemRows(map.itemRows ?? [], defaultSpacing), ...air];
}
