// Input: keyboard + gamepad mapping to throttle, brake, steer, drift, primary/secondary fire, look back.
import { TUNING } from "../config/tuning";
import type { InputState } from "../types";
import { PAD_BINDINGS } from "./bindings";
import { isGameKey, keysFor } from "./keymap";
import type { Action, PadInput } from "./bindings";
import { sharedInputDevice } from "./InputDevice";
import { sharedPadGate } from "./padGate";
import { sharedResetConfirm } from "./resetConfirm";
import { sharedTouchControls } from "./TouchControls";

// Bindings live in ./bindings.ts (standard gamepad mapping). The steering stick is axis 0 with the deadzone below.

function padValue(pad: Gamepad, i: PadInput): number {
  if ("axis" in i) return 0; // stick axes are handled by the steer logic
  return pad.buttons["button" in i ? i.button : i.trigger]?.value ?? 0;
}

function padPressed(pad: Gamepad, i: PadInput): boolean {
  if ("axis" in i) return false;
  return !!pad.buttons["button" in i ? i.button : i.trigger]?.pressed;
}

/** The largest analog value among the bindings (0 without any): no array, no closure. */
function padAnalog(pad: Gamepad, bindings: readonly PadInput[]): number {
  let v = 0;
  for (let k = 0; k < bindings.length; k++) v = Math.max(v, padValue(pad, bindings[k]!));
  return v;
}

function padHeld(pad: Gamepad, bindings: readonly PadInput[]): boolean {
  for (let k = 0; k < bindings.length; k++) if (padPressed(pad, bindings[k]!)) return true;
  return false;
}

function isTextTarget(t: EventTarget | null): boolean {
  if (typeof HTMLElement === "undefined" || !(t instanceof HTMLElement)) return false;
  return (
    t.isContentEditable || t instanceof HTMLTextAreaElement || (t instanceof HTMLInputElement && t.type === "text")
  );
}

export class Input {
  private readonly keys = new Set<string>();
  private readonly onDown = (e: KeyboardEvent): void => {
    this.keys.add(e.code);
    // a bound key must not scroll, move focus or open the browser's quick find (a text field keeps its keys)
    if ((/^(Arrow|Space)/.test(e.code) || isGameKey(e.code)) && !isTextTarget(e.target)) e.preventDefault();
  };
  private readonly onUp = (e: KeyboardEvent): void => {
    this.keys.delete(e.code);
  };
  private readonly onBlur = (): void => {
    this.keys.clear();
  };

  constructor() {
    if (typeof window !== "undefined") {
      window.addEventListener("keydown", this.onDown);
      window.addEventListener("keyup", this.onUp);
      window.addEventListener("blur", this.onBlur);
    }
  }

  private down(codes: readonly string[]): boolean {
    for (let i = 0; i < codes.length; i++) if (this.keys.has(codes[i]!)) return true;
    return false;
  }

  poll(): InputState {
    // the player's keys (keymap.ts; Settings > Controls changes them live)
    const key = (a: Action): boolean => this.down(keysFor(a));
    let throttle = key("throttle") ? 1 : 0;
    let brake = key("brake") ? 1 : 0;
    let steer = (key("steerRight") ? 1 : 0) - (key("steerLeft") ? 1 : 0);
    let drift = key("drift");
    let useItem = key("primary");
    let useSecondary = key("secondary");
    let useFront = key("front");
    let lookBack = key("lookBack");
    let reset = key("reset");

    if (typeof navigator !== "undefined" && typeof navigator.getGamepads === "function") {
      const tracker = sharedInputDevice();
      const gate = sharedPadGate();
      const pads = navigator.getGamepads();
      for (let pi = 0; pi < pads.length; pi++) {
        const pad = pads[pi];
        // a wheel, pedals or another HID device would be read as a standard pad and steer by itself (padGate.ts)
        if (!pad || !gate.usable(pad)) continue;
        tracker.notePad(pad);
        throttle = Math.max(throttle, padAnalog(pad, PAD_BINDINGS.throttle));
        brake = Math.max(brake, padAnalog(pad, PAD_BINDINGS.brake));
        const x = gate.axis(pad, 0);
        const dz = TUNING.input.gamepadDeadzone;
        if (Math.abs(x) > dz) {
          const gs = (Math.sign(x) * (Math.abs(x) - dz)) / (1 - dz);
          if (Math.abs(gs) > Math.abs(steer)) steer = gs;
        }
        drift = drift || padHeld(pad, PAD_BINDINGS.drift);
        useItem = useItem || padHeld(pad, PAD_BINDINGS.primary);
        useSecondary = useSecondary || padHeld(pad, PAD_BINDINGS.secondary);
        useFront = useFront || padHeld(pad, PAD_BINDINGS.front);
        lookBack = lookBack || padHeld(pad, PAD_BINDINGS.lookBack);
        reset = reset || padHeld(pad, PAD_BINDINGS.reset);
      }
    }
    const touch = sharedTouchControls()?.sample();
    if (touch) {
      throttle = Math.max(throttle, touch.throttle ?? 0);
      brake = Math.max(brake, touch.brake ?? 0);
      const ts = touch.steer ?? 0;
      if (Math.abs(ts) > Math.abs(steer)) steer = ts;
      drift = drift || !!touch.drift;
      useItem = useItem || !!touch.useItem;
      useSecondary = useSecondary || !!touch.useSecondary;
      useFront = useFront || !!touch.useFront;
      lookBack = lookBack || !!touch.lookBack;
      reset = reset || !!touch.reset;
    }
    // reset needs a confirming second press (local player's path only; real time)
    reset = sharedResetConfirm().filter(reset, performance.now() / 1000);
    return {
      throttle,
      brake,
      steer: Math.max(-1, Math.min(1, steer)),
      drift,
      useItem,
      useSecondary,
      useFront,
      lookBack,
      reset,
    };
  }

  dispose(): void {
    if (typeof window !== "undefined") {
      window.removeEventListener("keydown", this.onDown);
      window.removeEventListener("keyup", this.onUp);
      window.removeEventListener("blur", this.onBlur);
    }
    this.keys.clear();
  }
}
