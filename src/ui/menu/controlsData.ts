// Control reference shown in Settings > Controls. Mirrors src/input/Input.ts (keep in sync) plus
// the app-level pause binding from src/app/App.ts.
export interface ControlRow { action: string; keyboard: string; gamepad: string }

export const CONTROLS: readonly ControlRow[] = [
  { action: "Accelerate", keyboard: "W / Up", gamepad: "Right trigger" },
  { action: "Brake / reverse", keyboard: "S / Down", gamepad: "Left trigger" },
  { action: "Steer", keyboard: "A D / Left Right", gamepad: "Left stick" },
  { action: "Drift", keyboard: "Space / Shift", gamepad: "A" },
  { action: "Primary fire (roof weapon)", keyboard: "E / F / Ctrl", gamepad: "X" },
  { action: "Secondary fire (rear item)", keyboard: "Q", gamepad: "B / Left bumper" },
  { action: "Look back (rear camera, aim backward)", keyboard: "C (hold)", gamepad: "Right bumper (hold)" },
  { action: "Reset to track", keyboard: "R", gamepad: "Y" },
  { action: "Pause", keyboard: "Esc", gamepad: "Start" },
];

export const MENU_CONTROLS: readonly ControlRow[] = [
  { action: "Move focus", keyboard: "Arrows / Tab", gamepad: "D-pad / left stick" },
  { action: "Select", keyboard: "Enter", gamepad: "A" },
  { action: "Back", keyboard: "Esc", gamepad: "B" },
];
