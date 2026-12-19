// Control reference shown in Settings > Controls, built from src/input/bindings.ts plus the app-level pause binding
// from src/app/App.ts.
import { KEY_BINDINGS, PAD_BINDINGS, UI_KEY_BINDINGS, UI_PAD_BINDINGS, keyLabel, padLabel } from "../../input/bindings";
import type { Action } from "../../input/bindings";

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

function keys(...actions: Action[]): string {
  const out: string[] = [];
  for (const a of actions) for (const c of KEY_BINDINGS[a]) if (!out.includes(keyLabel(c))) out.push(keyLabel(c));
  return out.join(" / ");
}

/** Left/right pairs by alternative: "A D / LEFT RIGHT". */
function steerKeys(): string {
  const n = Math.max(KEY_BINDINGS.steerLeft.length, KEY_BINDINGS.steerRight.length);
  const groups: string[] = [];
  for (let i = 0; i < n; i++) {
    const pair = [KEY_BINDINGS.steerLeft[i], KEY_BINDINGS.steerRight[i]].filter((c): c is string => c !== undefined);
    groups.push(pair.map(keyLabel).join(" "));
  }
  return groups.join(" / ");
}

function pads(...actions: Action[]): string {
  const out: string[] = [];
  for (const a of actions) {
    for (const i of PAD_BINDINGS[a]) {
      const l = padLabel(i, "xbox");
      out.push(PAD_NAMES[l] ?? (l === "LEFT STICK" ? "Left stick" : l));
    }
  }
  return out.join(" / ");
}

export const CONTROLS: readonly ControlRow[] = [
  { action: "Accelerate", keyboard: keys("throttle"), gamepad: pads("throttle") },
  { action: "Brake / reverse", keyboard: keys("brake"), gamepad: pads("brake") },
  { action: "Steer", keyboard: steerKeys(), gamepad: pads("steerLeft") },
  { action: "Drift", keyboard: keys("drift"), gamepad: pads("drift") },
  { action: "Primary fire (roof weapon)", keyboard: keys("primary"), gamepad: pads("primary") },
  { action: "Secondary fire (rear item)", keyboard: keys("secondary"), gamepad: pads("secondary") },
  { action: "Front fire (front item)", keyboard: keys("front"), gamepad: pads("front") },
  {
    action: "Look back (rear camera, aim backward)",
    keyboard: `${keys("lookBack")} (hold)`,
    gamepad: `${pads("lookBack")} (hold)`,
  },
  { action: "Reset to track", keyboard: keys("reset"), gamepad: pads("reset") },
  {
    action: "Scoreboard (damage and ping)",
    keyboard: `${UI_KEY_BINDINGS.scoreboard.map(keyLabel).join(" / ")} (hold)`,
    gamepad: `${UI_PAD_BINDINGS.scoreboard.map((i) => PAD_NAMES[padLabel(i, "xbox")] ?? padLabel(i, "xbox")).join(" / ")} (hold)`,
  },
  {
    action: "Spectate: next / previous car (after your finish)",
    keyboard: `${UI_KEY_BINDINGS.spectateNext.map(keyLabel).join(" / ")}  ·  ${UI_KEY_BINDINGS.spectatePrev.map(keyLabel).join(" / ")}`,
    gamepad: [...UI_PAD_BINDINGS.spectateNext, ...UI_PAD_BINDINGS.spectatePrev]
      .map((i) => PAD_NAMES[padLabel(i, "xbox")] ?? padLabel(i, "xbox"))
      .join(" / "),
  },
  {
    action: "End the race (when only bots are left)",
    keyboard: UI_KEY_BINDINGS.endRace.slice(0, 1).map(keyLabel).join(" / "),
    gamepad: UI_PAD_BINDINGS.endRace.map((i) => PAD_NAMES[padLabel(i, "xbox")] ?? padLabel(i, "xbox")).join(" / "),
  },
  { action: "Pause", keyboard: "Esc", gamepad: "Start" },
];

export const MENU_CONTROLS: readonly ControlRow[] = [
  { action: "Move focus", keyboard: "Arrows / Tab", gamepad: "D-pad / left stick" },
  { action: "Select", keyboard: "Enter", gamepad: "A" },
  { action: "Back", keyboard: "Esc", gamepad: "B" },
];
