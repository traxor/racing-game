// The default binding tables. The keyboard keys a player rebinds (Settings > Controls) live in ./keymap.ts, which
// Input.poll(), the App's UI keys, the HUD prompts and the tutorial read; the pad tables here are used as they are.
// Pure and DOM-free. Pad inputs use the standard gamepad mapping.

export type Action =
  | "throttle"
  | "brake"
  | "steerLeft"
  | "steerRight"
  | "drift"
  | "primary"
  | "secondary"
  | "front"
  | "lookBack"
  | "reset";

export const ACTIONS: readonly Action[] = [
  "throttle",
  "brake",
  "steerLeft",
  "steerRight",
  "drift",
  "primary",
  "secondary",
  "front",
  "lookBack",
  "reset",
];

/** A face / shoulder button, an analogue trigger (read by value) or a stick axis in one direction. */
export type PadInput = { button: number } | { trigger: number } | { axis: number; dir: -1 | 1 };

export type PadLabelStyle = "xbox" | "playstation" | "generic";

/** Default KeyboardEvent.code values; the first entry is the one shown in prompts (the active keys: keymap.ts `keysFor`). */
export const KEY_BINDINGS: Record<Action, readonly string[]> = {
  throttle: ["KeyW", "ArrowUp"],
  brake: ["KeyS", "ArrowDown"],
  steerLeft: ["KeyA", "ArrowLeft"],
  steerRight: ["KeyD", "ArrowRight"],
  drift: ["Space", "ShiftLeft", "ShiftRight"],
  primary: ["KeyE", "ControlLeft", "ControlRight"],
  secondary: ["KeyQ"],
  front: ["KeyF"],
  lookBack: ["KeyC"],
  reset: ["KeyR"],
};

/** RT throttle, LT brake, left stick steer, A drift, X primary, B secondary, LB front, RB look back, Y reset. */
export const PAD_BINDINGS: Record<Action, readonly PadInput[]> = {
  throttle: [{ trigger: 7 }],
  brake: [{ trigger: 6 }],
  steerLeft: [{ axis: 0, dir: -1 }],
  steerRight: [{ axis: 0, dir: 1 }],
  drift: [{ button: 0 }],
  primary: [{ button: 2 }],
  secondary: [{ button: 1 }],
  front: [{ button: 4 }],
  lookBack: [{ button: 5 }],
  reset: [{ button: 3 }],
};

/**
 * UI actions: things the player presses during a race that are NOT driving input. They are read by the App (like Escape /
 * pause), never by `Input.poll()`, never put into `InputState` and never sent to the server or the sim.
 * `scoreboard`: hold to show the Tab scoreboard (touch: a button that toggles).
 * `spectateNext` / `spectatePrev`: watch the next / previous car still racing (spectator mode, race/spectate.ts; touch:
 * two arrow buttons in place of the item buttons). They share keys with the fire and steer actions on purpose: they act
 * only while spectating, when the own car is done and the input sent is neutral.
 * `endRace` (v0.48): end the race once only bots are left (Enter, pad A; touch: the END RACE button).
 */
export type UiAction = "scoreboard" | "spectateNext" | "spectatePrev" | "endRace";
export const UI_ACTIONS: readonly UiAction[] = ["scoreboard", "spectateNext", "spectatePrev", "endRace"];
export const UI_KEY_BINDINGS: Record<UiAction, readonly string[]> = {
  scoreboard: ["Tab"],
  spectateNext: ["KeyE", "ArrowRight"],
  spectatePrev: ["KeyQ", "ArrowLeft"],
  endRace: ["Enter", "NumpadEnter"],
};
/** View / Back (standard mapping button 8); RB / LB (5 / 4) cycle the spectated car. */
export const UI_PAD_BINDINGS: Record<UiAction, readonly PadInput[]> = {
  scoreboard: [{ button: 8 }],
  spectateNext: [{ button: 5 }],
  spectatePrev: [{ button: 4 }],
  endRace: [{ button: 0 }],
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
  NumpadEnter: "ENTER",
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  IntlBackslash: "\\",
  Semicolon: ";",
  Quote: "'",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Backquote: "`",
  PageUp: "PG UP",
  PageDown: "PG DN",
  Insert: "INS",
  Delete: "DEL",
  NumpadAdd: "NUM +",
  NumpadSubtract: "NUM -",
  NumpadMultiply: "NUM *",
  NumpadDivide: "NUM /",
  NumpadDecimal: "NUM .",
};

/** Short label for a KeyboardEvent.code: "KeyE" -> "E", "ControlLeft" -> "CTRL", "Digit1" -> "1". */
export function keyLabel(code: string): string {
  const named = KEY_NAMES[code];
  if (named) return named;
  const m = /^(?:Key|Digit)(.)$/.exec(code);
  if (m) return m[1]!;
  const num = /^Numpad(\d)$/.exec(code);
  if (num) return `NUM ${num[1]!}`;
  return code.toUpperCase();
}

const PAD_BUTTON_LABELS: Record<PadLabelStyle, Record<number, string>> = {
  xbox: { 0: "A", 1: "B", 2: "X", 3: "Y", 4: "LB", 5: "RB", 6: "LT", 7: "RT", 8: "VIEW" },
  playstation: { 0: "CROSS", 1: "CIRCLE", 2: "SQUARE", 3: "TRIANGLE", 4: "L1", 5: "R1", 6: "L2", 7: "R2", 8: "SHARE" },
  generic: { 0: "A", 1: "B", 2: "X", 3: "Y", 4: "LB", 5: "RB", 6: "LT", 7: "RT", 8: "BACK" },
};

/** Label for a pad input: symbolic names (the HUD draws shapes for the PlayStation ones). */
export function padLabel(input: PadInput, style: PadLabelStyle): string {
  if ("axis" in input) return input.axis === 0 || input.axis === 1 ? "LEFT STICK" : "RIGHT STICK";
  const n = "button" in input ? input.button : input.trigger;
  return PAD_BUTTON_LABELS[style][n] ?? `B${n}`;
}
