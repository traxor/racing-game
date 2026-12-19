// Which button prompt each item slot shows (pure; the HUD draws it). Reads the player's keys (input/keymap.ts), the pad
// table and the item's button.
import { PAD_BINDINGS, UI_PAD_BINDINGS, keyLabel, padLabel } from "../../input/bindings";
import { promptKey } from "../../input/keymap";
import type { Action, UiAction } from "../../input/bindings";
import type { InputDevice, PadStyle } from "../../input/InputDevice";
import { itemMeta } from "../../weapons/loadout";
import type { MountedItem } from "../../weapons/loadout";

export type Mount = "roof" | "front" | "rear";

export interface Prompt {
  kind: "key" | "pad" | "passive";
  /** keyLabel or padLabel; "" for passive. */
  label: string;
  padStyle?: PadStyle;
  hold: boolean;
  dim: boolean;
}

/** The keycap of the player's key; "—" for an action they left without a key. */
function keyLabelOrNone(code: string): string {
  return code === "" ? "\u2014" : keyLabel(code);
}

const PASSIVE: Prompt = { kind: "passive", label: "", hold: false, dim: false };

export function actionPrompt(
  action: Action,
  device: InputDevice,
  padStyle: PadStyle,
  hold: boolean,
  dim: boolean,
): Prompt {
  // touch has no keycaps: the overlay buttons are the prompts (WP2 lays them out); a passive prompt draws nothing useful
  if (device === "touch") return { ...PASSIVE, dim };
  if (device === "kbm") return { kind: "key", label: keyLabelOrNone(promptKey(action)), hold, dim };
  return { kind: "pad", label: padLabel(PAD_BINDINGS[action][0]!, padStyle), padStyle, hold, dim };
}

export function promptFor(
  mount: Mount,
  item: MountedItem | null,
  device: InputDevice,
  padStyle: PadStyle,
): Prompt | null {
  if (device === "touch") return null;
  if (item === null) {
    if (mount === "front") return { ...PASSIVE, dim: true };
    return actionPrompt(mount === "roof" ? "primary" : "secondary", device, padStyle, false, true);
  }
  const button = itemMeta(item.id).button;
  if (button === "none") return { ...PASSIVE };
  return actionPrompt(button, device, padStyle, item.id === "gatling" || item.id === "boost", false);
}

export function aimBackPrompt(
  item: MountedItem | null,
  device: InputDevice,
  padStyle: PadStyle,
): { prompt: Prompt; text: "AIM BACK" | "LOOK BACK" } {
  return {
    prompt: actionPrompt("lookBack", device, padStyle, false, item === null),
    text: item?.id === "tailgunner" ? "LOOK BACK" : "AIM BACK",
  };
}

/** The reset-to-checkpoint prompt for the stuck hint. */
export function resetPrompt(device: InputDevice, padStyle: PadStyle): Prompt {
  return actionPrompt("reset", device, padStyle, false, false);
}

/** The prompt of a UI action (first binding of the device: keycap or pad glyph); null on touch (the overlay buttons are the prompts). */
export function uiActionPrompt(action: UiAction, device: InputDevice, padStyle: PadStyle): Prompt | null {
  if (device === "touch") return null;
  if (device === "kbm") return { kind: "key", label: keyLabelOrNone(promptKey(action)), hold: false, dim: false };
  return { kind: "pad", label: padLabel(UI_PAD_BINDINGS[action][0]!, padStyle), padStyle, hold: false, dim: false };
}

/** A keycap for a KeyboardEvent.code that is not a game action (ENTER for the tutorial's confirm cards). */
export function keyPrompt(code: string, hold = false, dim = false): Prompt {
  return { kind: "key", label: keyLabel(code), hold, dim };
}
