// Which device the player used last (keyboard + mouse or gamepad), for the HUD button prompts. The tracker is a pure
// core; sharedInputDevice() is the one instance every Input feeds (input devices are physical and global).

export type InputDevice = "kbm" | "pad" | "touch";
export type PadStyle = "xbox" | "playstation" | "generic";

export function padStyleFromId(id: string): PadStyle {
  const s = id.toLowerCase();
  // Xbox first: "Xbox Wireless Controller" also contains "wireless controller".
  if (["xbox", "045e", "xinput"].some((k) => s.includes(k))) return "xbox";
  if (["054c", "dualsense", "dualshock", "wireless controller", "playstation"].some((k) => s.includes(k))) {
    return "playstation";
  }
  return "generic";
}

export interface PadSample {
  id: string;
  buttons: readonly number[];
  axes: readonly number[];
}

const BUTTON_THRESHOLD = 0.5;
const TRIGGER_THRESHOLD = 0.3;
const STICK_THRESHOLD = 0.5;
/** A mousedown this soon after a touch is the browser's synthetic one. */
export const TOUCH_MOUSE_IGNORE_MS = 800;

export class InputDeviceTracker {
  private dev: InputDevice = "kbm";
  private style: PadStyle = "generic";
  private forcedDevice: InputDevice | null = null;
  private forcedStyle: PadStyle | null = null;
  private lastTouchAt = -Infinity;

  get device(): InputDevice {
    return this.forcedDevice ?? this.dev;
  }

  get padStyle(): PadStyle {
    return this.forcedStyle ?? this.style;
  }

  /** A keydown or mousedown (not mouse moves). */
  noteKey(): void {
    this.dev = "kbm";
  }

  /** A mouse press: browsers emit a synthetic mousedown after a touch, which must not flip back to kbm. */
  noteMouse(now: number = performance.now()): void {
    if (now - this.lastTouchAt < TOUCH_MOUSE_IGNORE_MS) return;
    this.dev = "kbm";
  }

  /** A touch pointer went down. */
  noteTouch(now: number = performance.now()): void {
    this.lastTouchAt = now;
    this.dev = "touch";
  }

  /** The same as `notePadSample` straight from a Gamepad: no arrays are copied (one call per pad per poll). */
  notePad(pad: {
    readonly id: string;
    readonly buttons: ArrayLike<{ readonly value: number }>;
    readonly axes: ArrayLike<number>;
  }): void {
    let active = false;
    for (let i = 0; i < pad.buttons.length; i++) {
      if (pad.buttons[i]!.value > (i === 6 || i === 7 ? TRIGGER_THRESHOLD : BUTTON_THRESHOLD)) {
        active = true;
        break;
      }
    }
    if (!active) for (let i = 0; i < pad.axes.length; i++) if (Math.abs(pad.axes[i]!) > STICK_THRESHOLD) active = true;
    if (!active) return;
    this.dev = "pad";
    this.style = padStyleFromId(pad.id);
  }

  /** One gamepad sample per poll; switches to the pad only on a real action (stick drift and light touches don't). */
  notePadSample(sample: PadSample): void {
    let active = false;
    sample.buttons.forEach((v, i) => {
      if (v > (i === 6 || i === 7 ? TRIGGER_THRESHOLD : BUTTON_THRESHOLD)) active = true;
    });
    if (!active) active = sample.axes.some((v) => Math.abs(v) > STICK_THRESHOLD);
    if (!active) return;
    this.dev = "pad";
    this.style = padStyleFromId(sample.id);
  }

  /** Debug override: force a device (and optionally a pad style); null clears it. */
  force(device: InputDevice | null, style?: PadStyle): void {
    this.forcedDevice = device;
    this.forcedStyle = device === null ? null : (style ?? null);
  }
}

let shared: InputDeviceTracker | null = null;

export function sharedInputDevice(): InputDeviceTracker {
  if (!shared) {
    shared = new InputDeviceTracker();
    if (typeof window !== "undefined") {
      const t = shared;
      window.addEventListener("keydown", () => t.noteKey());
      window.addEventListener("mousedown", () => t.noteMouse());
    }
  }
  return shared;
}
