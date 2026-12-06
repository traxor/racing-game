// Pure expansion of map placement shorthands into plain TrackPlacements (no Babylon, unit-checked).
import type { ItemRow, TrackPlacement } from "../maps/types";

/** The boxes of the item rows as single placements: rows in list order, boxes left to right (- lateral first). */
export function expandItemRows(rows: readonly ItemRow[], defaultSpacing: number): TrackPlacement[] {
  const out: TrackPlacement[] = [];
  for (const r of rows) {
    const n = Math.max(1, Math.floor(r.count));
    const gap = r.spacing ?? defaultSpacing;
    const c = r.lateral ?? 0;
    for (let k = 0; k < n; k++) out.push({ distance: r.distance, lateral: c + (k - (n - 1) / 2) * gap });
  }
  return out;
}

/** Every item box of a map in pickupSpots order: single pickups, then the rows' boxes. Ramp air boxes (WP3) will
 *  follow the rows. */
export function allPickupPlacements(
  map: { pickups: readonly TrackPlacement[]; itemRows?: readonly ItemRow[] },
  defaultSpacing: number,
): TrackPlacement[] {
  return [...map.pickups, ...expandItemRows(map.itemRows ?? [], defaultSpacing)];
}
