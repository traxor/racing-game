// The "Show FPS" setting (UserSettings.showFps) as a tiny shared store, like minimapMode.ts: the Hud polls `fpsVisible()`,
// the settings view calls `setShowFps`. Debug mode forces the readout on (`setFpsForced`, called once by main.ts).
import { loadSettings } from "../../app/Settings";

let current: boolean | null = null;
let forced = false;

/** The user's setting (read once from the stored settings, then kept in step by `setShowFps`). */
export function showFps(): boolean {
  if (current === null) current = loadSettings().showFps;
  return current;
}

export function setShowFps(v: boolean): void {
  current = v;
}

/** Debug mode always shows the FPS. */
export function setFpsForced(v: boolean): void {
  forced = v;
}

/** Whether the HUD readout is shown (setting or debug). */
export function fpsVisible(): boolean {
  return forced || showFps();
}
