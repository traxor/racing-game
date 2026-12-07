// The one binding table: Input.poll(), the Controls screen and the HUD button prompts all read it.
// Pure and DOM-free. Pad inputs use the standard gamepad mapping.

export type Action =
  "throttle" | "brake" | "steerLeft" | "steerRight" | "drift" | "primary" | "secondary" | "lookBack" | "reset";

export const ACTIONS: readonly Action[] = [
  "throttle",
  "brake",
  "steerLeft",
  "steerRight",
  "drift",
  "primary",
  "secondary",
  "lookBack",
  "reset",
];

/** A face / shoulder button, an analogue trigger (read by value) or a stick axis in one direction. */
export type PadInput = { button: number } | { trigger: number } | { axis: number; dir: -1 | 1 };

export type PadLabelStyle = "xbox" | "playstation" | "generic";

/** KeyboardEvent.code values; the first entry is the one shown in prompts. */
export const KEY_BINDINGS: Record<Action, readonly string[]> = {
  throttle: ["KeyW", "ArrowUp"],
  brake: ["KeyS", "ArrowDown"],
  steerLeft: ["KeyA", "ArrowLeft"],
  steerRight: ["KeyD", "ArrowRight"],
  drift: ["Space", "ShiftLeft", "ShiftRight"],
  primary: ["KeyE", "KeyF", "ControlLeft", "ControlRight"],
  secondary: ["KeyQ"],
  lookBack: ["KeyC"],
  reset: ["KeyR"],
};

/** RT throttle, LT brake, left stick steer, A drift, X primary, B or LB secondary, RB look back, Y reset. */
export const PAD_BINDINGS: Record<Action, readonly PadInput[]> = {
  throttle: [{ trigger: 7 }],
  brake: [{ trigger: 6 }],
  steerLeft: [{ axis: 0, dir: -1 }],
  steerRight: [{ axis: 0, dir: 1 }],
  drift: [{ button: 0 }],
  primary: [{ button: 2 }],
  secondary: [{ button: 1 }, { button: 4 }],
  lookBack: [{ button: 5 }],
  reset: [{ button: 3 }],
};

const KEY_NAMES: Record<string, string> = {
  Space: "SPACE",
  ShiftLeft: "SHIFT",
  ShiftRight: "SHIFT",
  ControlLeft: "CTRL",
  ControlRight: "CTRL",
  AltLeft: "ALT",
  AltRight: "ALT",
  Enter: "ENTER",
  Escape: "ESC",
  Tab: "TAB",
  Backspace: "BACKSPACE",
  ArrowUp: "UP",
  ArrowDown: "DOWN",
  ArrowLeft: "LEFT",
  ArrowRight: "RIGHT",
};

/** Short label for a KeyboardEvent.code: "KeyE" -> "E", "ControlLeft" -> "CTRL", "Digit1" -> "1". */
export function keyLabel(code: string): string {
  const named = KEY_NAMES[code];
  if (named) return named;
  const m = /^(?:Key|Digit)(.)$/.exec(code);
  if (m) return m[1]!;
  return code.toUpperCase();
}

const PAD_BUTTON_LABELS: Record<PadLabelStyle, Record<number, string>> = {
  xbox: { 0: "A", 1: "B", 2: "X", 3: "Y", 4: "LB", 5: "RB", 6: "LT", 7: "RT" },
  playstation: { 0: "CROSS", 1: "CIRCLE", 2: "SQUARE", 3: "TRIANGLE", 4: "L1", 5: "R1", 6: "L2", 7: "R2" },
  generic: { 0: "A", 1: "B", 2: "X", 3: "Y", 4: "LB", 5: "RB", 6: "LT", 7: "RT" },
};

/** Label for a pad input: symbolic names (the HUD draws shapes for the PlayStation ones). */
export function padLabel(input: PadInput, style: PadLabelStyle): string {
  if ("axis" in input) return input.axis === 0 || input.axis === 1 ? "LEFT STICK" : "RIGHT STICK";
  const n = "button" in input ? input.button : input.trigger;
  return PAD_BUTTON_LABELS[style][n] ?? `B${n}`;
}
