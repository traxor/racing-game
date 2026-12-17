// Which gamepads the game reads. Input.poll, App's pad polling and the menu's pad navigation all read the STANDARD layout
// (button 0 = A, axis 0 = left stick X, ...), so a pad that does not report mapping "standard" (a wheel, pedals, a HID device
// whose axis 0 is a pedal that rests at -1) would steer by itself in every menu and race. Pure and DOM-free: the one rule lives here.
//   * mapping "standard": usable at once.
//   * any other mapping: ignored until a button is pressed on it (a deliberate act: some browsers report "" for pads with a
//     standard layout, and their owners press a button as soon as the game asks), then usable.
//   * an axis of such a pad is read only after it has been seen near 0 (a pedal or a throttle rests at an end stop: its resting
//     value is not a stick position). A "standard" pad's axes are always read.

/** The part of a Gamepad this reads (the real one satisfies it; tests pass plain objects). */
export interface PadView {
  readonly id: string;
  readonly index: number;
  readonly connected: boolean;
  readonly mapping: string;
  readonly buttons: ArrayLike<{ readonly pressed: boolean; readonly value: number }>;
  readonly axes: ArrayLike<number>;
}

/** An axis this close to 0 has been "seen at rest". */
export const AXIS_CENTRED = 0.2;
const MAX_AXES = 8;
const MAX_PADS = 8;

interface PadRecord {
  id: string;
  /** A non-standard pad that had a button pressed. */
  accepted: boolean;
  /** Per axis: 1 once seen within AXIS_CENTRED of 0. */
  centred: Uint8Array;
}

export class PadGate {
  private readonly records: (PadRecord | undefined)[] = [];

  /** Reads one sample of `pad` (call once per poll for every pad, or let `usable` do it) and says whether the game may use it. No allocation after the first sample of a pad. */
  usable(pad: PadView | null | undefined): boolean {
    if (!pad) return false;
    const slot = pad.index >= 0 && pad.index < MAX_PADS ? pad.index : 0;
    if (!pad.connected) {
      this.records[slot] = undefined; // gone: a pad plugged in later starts over
      return false;
    }
    let rec = this.records[slot];
    if (!rec || rec.id !== pad.id) {
      rec = { id: pad.id, accepted: false, centred: new Uint8Array(MAX_AXES) };
      this.records[slot] = rec;
    }
    const n = Math.min(MAX_AXES, pad.axes.length);
    for (let i = 0; i < n; i++) if (Math.abs(pad.axes[i]!) <= AXIS_CENTRED) rec.centred[i] = 1;
    if (pad.mapping === "standard") return true;
    if (!rec.accepted) {
      for (let i = 0; i < pad.buttons.length; i++) {
        if (pad.buttons[i]!.pressed) {
          rec.accepted = true;
          break;
        }
      }
    }
    return rec.accepted;
  }

  /** Axis `i` of a usable `pad` (see `usable`): 0 while a non-standard pad's axis has not been seen near 0. */
  axis(pad: PadView, i: number): number {
    const v = pad.axes[i] ?? 0;
    if (pad.mapping === "standard") return v;
    const slot = pad.index >= 0 && pad.index < MAX_PADS ? pad.index : 0;
    const rec = this.records[slot];
    return rec && rec.id === pad.id && i < MAX_AXES && rec.centred[i] === 1 ? v : 0;
  }

  /** The first usable pad of `pads` (the browser's list: nulls for empty slots), or null. */
  first<P extends PadView>(pads: ArrayLike<P | null>): P | null {
    for (let i = 0; i < pads.length; i++) {
      const p = pads[i];
      if (p && this.usable(p)) return p;
    }
    return null;
  }

  reset(): void {
    this.records.length = 0;
  }
}

let shared: PadGate | null = null;

/** The one gate every reader of `navigator.getGamepads()` shares (a button pressed in a menu also accepts the pad for the race). */
export function sharedPadGate(): PadGate {
  if (!shared) shared = new PadGate();
  return shared;
}
