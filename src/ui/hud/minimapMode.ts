// The minimap style setting (UserSettings.minimap) as a tiny shared store, so a running Hud follows the settings menu live
// without the race session holding the settings. The Hud polls `minimapSetting()`; the settings view calls `setMinimapSetting`.
import { loadSettings } from "../../app/Settings";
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

/** auto = the rotating radar on touch, the full north-up map on desktop. */
export function effectiveMinimapMode(setting: MinimapSetting, touchLayout: boolean): MinimapMode {
  if (setting === "auto") return touchLayout ? "rotating" : "fixed";
  return setting;
}
