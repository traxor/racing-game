// The "Kill cam" setting (UserSettings.killCam) as a tiny shared store, like ui/hud/nametagMode.ts: the session polls
// `killCamOn()`, the settings view calls `setKillCam`. "auto" = on for desktop and tablets, off on phones (until measured).
// `?off=killCam` (debug builds) forces it off.
import type { KillCamSetting } from "../app/AppState";
import { loadSettings } from "../app/Settings";
import { getDeviceFormFactor } from "../app/mobilePerf";

let current: KillCamSetting | null = null;
let forcedOff = false;

export function killCamSetting(): KillCamSetting {
  if (current === null) current = loadSettings().killCam;
  return current;
}
export function setKillCam(v: KillCamSetting): void {
  current = v;
}
export function setKillCamForcedOff(v: boolean): void {
  forcedOff = v;
}
/** Pure: is the kill cam on for a setting and a device? */
export function killCamEnabled(setting: KillCamSetting, formFactor: string, forced = false): boolean {
  if (forced) return false;
  return setting === "on" || (setting === "auto" && formFactor !== "phone");
}
export function killCamOn(): boolean {
  return killCamEnabled(killCamSetting(), getDeviceFormFactor(), forcedOff);
}
