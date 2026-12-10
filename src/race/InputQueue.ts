// InputQueue: one racer's inputs keyed by sim tick number (pure, DOM-free). The future network path pushes
// inputs ahead of time; the sim takes the input for the tick it is about to run. A tick without an input
// repeats the last one received (neutral before the first), as a server does for a late packet.
import { NEUTRAL_INPUT } from "../types";
import type { InputState } from "../types";

export class InputQueue {
  private readonly pending = new Map<number, InputState>();
  private last: InputState = { ...NEUTRAL_INPUT };
  private lastTick = -1;
  private wasFresh = false;

  /** Whether the input the last `take` returned was newly received for that call (a queued tick), not the last input
   *  repeated for a tick with nothing queued (a late packet, a silent client). The server's idle rule counts only fresh
   *  input (src/race/activity.ts). */
  get fresh(): boolean {
    return this.wasFresh;
  }

  /** Queues `input` (merged over NEUTRAL_INPUT) for `tick`. Inputs for ticks already taken are dropped. */
  push(tick: number, input: Partial<InputState>): void {
    if (tick <= this.lastTick) return;
    this.pending.set(tick, { ...NEUTRAL_INPUT, ...input });
  }

  /** The input to run at `tick`: the newest queued input up to that tick (older ones are dropped, future ones
   *  stay queued), else the last one received (then `fresh` is false). */
  take(tick: number): InputState {
    let best = -1;
    for (const k of this.pending.keys()) if (k <= tick && k > best) best = k;
    this.wasFresh = best >= 0;
    if (best >= 0) {
      this.last = this.pending.get(best)!;
      for (const k of [...this.pending.keys()]) if (k <= tick) this.pending.delete(k);
    }
    if (tick > this.lastTick) this.lastTick = tick;
    return this.last;
  }

  clear(): void {
    this.pending.clear();
    this.last = { ...NEUTRAL_INPUT };
    this.lastTick = -1;
    this.wasFresh = false;
  }
}
