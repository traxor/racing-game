// The "Damage numbers" setting (UserSettings.damageNumbers) as a tiny shared store, like nametagMode.ts: the Hud polls
// `damageNumbersMode()`, the settings view calls `setDamageNumbers`. `?off=damageNumbers` (debug builds) forces it off
// (`setDamageNumbersForcedOff`, main.ts).
import type { DamageNumbersSetting } from "../../app/AppState";
import { loadSettings } from "../../app/Settings";

let current: DamageNumbersSetting | null = null;
let forcedOff = false;

/** The user's setting (read once from the stored settings, then kept in step by `setDamageNumbers`). */
export function damageNumbersSetting(): DamageNumbersSetting {
  if (current === null) current = loadSettings().damageNumbers;
  return current;
}

export function setDamageNumbers(v: DamageNumbersSetting): void {
  current = v;
}

export function setDamageNumbersForcedOff(v: boolean): void {
  forcedOff = v;
}

/** What the HUD shows: the setting, or "off" when forced off. */
export function damageNumbersMode(): DamageNumbersSetting {
  return forcedOff ? "off" : damageNumbersSetting();
}
