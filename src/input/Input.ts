// Input: keyboard + gamepad mapping to throttle, brake, steer, drift, primary/secondary fire, look back.
import { TUNING } from "../config/tuning";
import type { InputState } from "../types";

// Standard gamepad mapping: RT throttle, LT brake, left stick steer, A drift, X primary fire, B or LB secondary fire,
// RB look back, Y reset.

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
    let throttle = this.down("KeyW", "ArrowUp") ? 1 : 0;
    let brake = this.down("KeyS", "ArrowDown") ? 1 : 0;
    let steer = (this.down("KeyD", "ArrowRight") ? 1 : 0) - (this.down("KeyA", "ArrowLeft") ? 1 : 0);
    let drift = this.down("Space", "ShiftLeft", "ShiftRight");
    let useItem = this.down("KeyE", "KeyF", "ControlLeft", "ControlRight");
    let useSecondary = this.down("KeyQ");
    let lookBack = this.down("KeyC");
    let reset = this.down("KeyR");

    if (typeof navigator !== "undefined" && typeof navigator.getGamepads === "function") {
      for (const pad of navigator.getGamepads()) {
        if (!pad || !pad.connected) continue;
        const b = pad.buttons;
        throttle = Math.max(throttle, b[7]?.value ?? 0);
        brake = Math.max(brake, b[6]?.value ?? 0);
        const x = pad.axes[0] ?? 0;
        const dz = TUNING.input.gamepadDeadzone;
        if (Math.abs(x) > dz) {
          const gs = (Math.sign(x) * (Math.abs(x) - dz)) / (1 - dz);
          if (Math.abs(gs) > Math.abs(steer)) steer = gs;
        }
        drift = drift || !!b[0]?.pressed;
        useItem = useItem || !!b[2]?.pressed;
        useSecondary = useSecondary || !!b[1]?.pressed || !!b[4]?.pressed;
        lookBack = lookBack || !!b[5]?.pressed;
        reset = reset || !!b[3]?.pressed;
      }
    }
    return {
      throttle,
      brake,
      steer: Math.max(-1, Math.min(1, steer)),
      drift,
      useItem,
      useSecondary,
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
