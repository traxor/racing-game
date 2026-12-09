// The "Nametags" setting (UserSettings.nametags) as a tiny shared store, like fpsMode.ts: the Hud polls `nametagsVisible()`,
// the settings view calls `setNametags`. `?off=nametags` (debug builds) forces them off (`setNametagsForcedOff`, main.ts).
import { loadSettings } from "../../app/Settings";

let current: boolean | null = null;
let forcedOff = false;

/** The user's setting (read once from the stored settings, then kept in step by `setNametags`). */
export function nametagsSetting(): boolean {
  if (current === null) current = loadSettings().nametags;
  return current;
}

export function setNametags(v: boolean): void {
  current = v;
}

export function setNametagsForcedOff(v: boolean): void {
  forcedOff = v;
}

/** Whether the HUD shows nametags (setting on and not forced off). */
export function nametagsVisible(): boolean {
  return !forcedOff && nametagsSetting();
}
