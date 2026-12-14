// Input: keyboard + gamepad mapping to throttle, brake, steer, drift, primary/secondary fire, look back.
import { TUNING } from "../config/tuning";
import type { InputState } from "../types";
import { KEY_BINDINGS, PAD_BINDINGS } from "./bindings";
import type { Action, PadInput } from "./bindings";
import { sharedInputDevice } from "./InputDevice";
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

export class Input {
  private readonly keys = new Set<string>();
  private readonly onDown = (e: KeyboardEvent): void => {
    this.keys.add(e.code);
    if (/^(Arrow|Space)/.test(e.code)) e.preventDefault();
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

  private down(...codes: string[]): boolean {
    return codes.some((c) => this.keys.has(c));
  }

  poll(): InputState {
    const key = (a: Action): boolean => this.down(...KEY_BINDINGS[a]);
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
      for (const pad of navigator.getGamepads()) {
        if (!pad || !pad.connected) continue;
        tracker.notePadSample({ id: pad.id, buttons: pad.buttons.map((b) => b.value), axes: pad.axes });
        const analog = (a: Action): number => Math.max(0, ...PAD_BINDINGS[a].map((i) => padValue(pad, i)));
        const held = (a: Action): boolean => PAD_BINDINGS[a].some((i) => padPressed(pad, i));
        throttle = Math.max(throttle, analog("throttle"));
        brake = Math.max(brake, analog("brake"));
        const x = pad.axes[0] ?? 0;
        const dz = TUNING.input.gamepadDeadzone;
        if (Math.abs(x) > dz) {
          const gs = (Math.sign(x) * (Math.abs(x) - dz)) / (1 - dz);
          if (Math.abs(gs) > Math.abs(steer)) steer = gs;
        }
        drift = drift || held("drift");
        useItem = useItem || held("primary");
        useSecondary = useSecondary || held("secondary");
        useFront = useFront || held("front");
        lookBack = lookBack || held("lookBack");
        reset = reset || held("reset");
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
