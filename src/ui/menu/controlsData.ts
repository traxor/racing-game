// Control reference shown in Settings > Controls: the rebindable keyboard actions (input/keymap.ts, the player's keys)
// with their gamepad buttons from src/input/bindings.ts, plus the fixed rows (spectate, pause) and the menu controls.
import { PAD_BINDINGS, UI_PAD_BINDINGS, keyLabel, padLabel } from "../../input/bindings";
import type { PadInput } from "../../input/bindings";
import { activeKeyMap, spectateKeys } from "../../input/keymap";
import type { KeyAction } from "../../input/keymap";

export interface ControlRow {
  action: string;
  keyboard: string;
  gamepad: string;
}

const PAD_NAMES: Record<string, string> = {
  LB: "Left bumper",
  RB: "Right bumper",
  LT: "Left trigger",
  RT: "Right trigger",
  VIEW: "View / Back",
};

function padName(i: PadInput): string {
  const l = padLabel(i, "xbox");
  return PAD_NAMES[l] ?? (l === "LEFT STICK" ? "Left stick" : l);
}

/** One rebindable row of Settings > Controls. */
export interface KeyActionRow {
  action: KeyAction;
  label: string;
  /** Held, not pressed: "(hold)" after the gamepad button. */
  hold: boolean;
  gamepad: string;
}

const row = (action: KeyAction, label: string, hold = false): KeyActionRow => {
  const pads = action === "scoreboard" || action === "endRace" ? UI_PAD_BINDINGS[action] : PAD_BINDINGS[action];
  const gamepad = pads.map(padName).join(" / ");
  return { action, label, hold, gamepad: hold ? `${gamepad} (hold)` : gamepad };
};

export const KEY_ACTION_ROWS: readonly KeyActionRow[] = [
  row("throttle", "Accelerate"),
  row("brake", "Brake / reverse"),
  row("steerLeft", "Steer left"),
  row("steerRight", "Steer right"),
  row("drift", "Drift"),
  row("primary", "Primary fire (roof weapon)"),
  row("secondary", "Secondary fire (rear item)"),
  row("front", "Front fire (front item)"),
  row("lookBack", "Look back (rear camera, aim backward)", true),
  row("reset", "Reset to track"),
  row("scoreboard", "Scoreboard (damage and ping)", true),
  row("endRace", "End the race (when only bots are left)"),
];

/** The short name of a rebindable action ("Drift"), for the "moved from" note. */
export function keyActionName(a: KeyAction): string {
  const r = KEY_ACTION_ROWS.find((x) => x.action === a);
  return r ? r.label.replace(/ \(.*\)$/, "") : a;
}

/** Rows that follow other keys or are fixed (shown read-only under the rebindable ones). */
export function fixedControlRows(): ControlRow[] {
  const spec = spectateKeys(activeKeyMap());
  return [
    {
      action: "Spectate: next / previous car (after your finish)",
      keyboard: `${spec.next.map(keyLabel).join(" / ")}  ·  ${spec.prev.map(keyLabel).join(" / ")}`,
      gamepad: [...UI_PAD_BINDINGS.spectateNext, ...UI_PAD_BINDINGS.spectatePrev].map(padName).join(" / "),
    },
    { action: "Pause", keyboard: "Esc", gamepad: "Start" },
  ];
}

export const MENU_CONTROLS: readonly ControlRow[] = [
  { action: "Move focus", keyboard: "Arrows / Tab", gamepad: "D-pad / left stick" },
  { action: "Select", keyboard: "Enter", gamepad: "A" },
  { action: "Back", keyboard: "Esc", gamepad: "B" },
];
