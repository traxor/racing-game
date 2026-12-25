// Which settings follow a player's account and which stay on the device (docs/PLAN-v42-accounts.md). Pure.
import type { UserSettings } from "./AppState";

/** Where each setting lives. A new `UserSettings` field does not compile until it is listed here. */
export const SETTING_SCOPE: Record<keyof UserSettings, "synced" | "device" | "profile" | "derived"> = {
  version: "derived",
  graphicsPreset: "device",
  graphicsOverrides: "device",
  renderer: "device",
  audio: "synced",
  lastMapId: "synced",
  lastLaps: "synced",
  carClass: "synced",
  carColor: "derived", // mirrors carLooks, like carLook
  carLook: "derived",
  carLooks: "synced",
  botCount: "synced",
  botDifficulty: "synced",
  upgrades: "synced",
  touch: "device",
  frameCap: "device",
  steadyFrames: "device",
  minimap: "synced",
  trackSort: "synced",
  trackSortDesc: "synced",
  showFps: "synced",
  nametags: "synced",
  avatar: "profile",
  resetConfirm: "synced",
  keyBindings: "synced",
  vibration: "synced",
  damageNumbers: "synced",
  tutorialDone: "synced",
  tutorialSeenVersion: "synced",
  gpuWorkarounds: "device",
};

export type SettingScope = (typeof SETTING_SCOPE)[keyof UserSettings];

export const settingKeys = (scope: SettingScope): (keyof UserSettings)[] =>
  (Object.keys(SETTING_SCOPE) as (keyof UserSettings)[]).filter((k) => SETTING_SCOPE[k] === scope);

/** The device-only fields of `s`: signing in never changes the graphics or the touch controls. */
export function deviceSettings(s: UserSettings): Partial<UserSettings> {
  return Object.fromEntries(settingKeys("device").map((k) => [k, s[k]]));
}
