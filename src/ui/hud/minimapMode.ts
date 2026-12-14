// The minimap style setting (UserSettings.minimap) as a tiny shared store, so a running Hud follows the settings menu live
// without the race session holding the settings. The Hud polls `minimapSetting()`; the settings view calls `setMinimapSetting`.
import { loadSettings } from "../../app/Settings";
import { TUNING } from "../../config/tuning";
import type { MinimapSetting } from "../../app/AppState";
import type { MinimapMode } from "./Minimap";

let current: MinimapSetting | null = null;

/** The current setting (read once from the stored settings, then kept in step by `setMinimapSetting`). */
export function minimapSetting(): MinimapSetting {
  if (current === null) current = loadSettings().minimap;
  return current;
}

export function setMinimapSetting(v: MinimapSetting): void {
  current = v;
}

/** Grand maps (plan v31 WP7): `auto` is the rotating radar on every device, the full map is too small to read at 15 km. */
export function effectiveMinimapModeFor(setting: MinimapSetting, touchLayout: boolean, grand: boolean): MinimapMode {
  if (setting === "auto" && grand) return "rotating";
  return effectiveMinimapMode(setting, touchLayout);
}

/** The radar's visible radius (m) for a speed (m/s): wider when fast (`TUNING.longMap.radar`). */
export function radarRadiusFor(speedMs: number): number {
  const R = TUNING.longMap.radar;
  const t = Math.min(1, Math.max(0, speedMs / R.fullSpeed));
  return R.radiusSlow + (R.radiusFast - R.radiusSlow) * t;
}

/** One smoothing step of the shown radius toward the target (exponential, `rate` per second). */
export function stepRadarRadius(current: number, target: number, dt: number): number {
  return current + (target - current) * (1 - Math.exp(-TUNING.longMap.radar.rate * dt));
}

/** auto = the rotating radar on touch, the full north-up map on desktop. */
export function effectiveMinimapMode(setting: MinimapSetting, touchLayout: boolean): MinimapMode {
  if (setting === "auto") return touchLayout ? "rotating" : "fixed";
  return setting;
}
