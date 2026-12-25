// Hands the settings that live in small shared stores of their own to those stores (the settings screen sets them one by one).
import { setKeyBindings } from "../input/keymap";
import { sharedResetConfirm } from "../input/resetConfirm";
import { setDamageNumbers } from "../ui/hud/damageNumberMode";
import { setShowFps } from "../ui/hud/fpsMode";
import { setMinimapSetting } from "../ui/hud/minimapMode";
import { setNametags } from "../ui/hud/nametagMode";
import type { UserSettings } from "./AppState";

export function applyLiveSettings(s: UserSettings): void {
  setKeyBindings(s.keyBindings);
  sharedResetConfirm().enabled = s.resetConfirm;
  setDamageNumbers(s.damageNumbers);
  setShowFps(s.showFps);
  setMinimapSetting(s.minimap);
  setNametags(s.nametags);
}
