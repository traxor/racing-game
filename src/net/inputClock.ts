// The online client's input clock (v21 WP1). DOM-free, pure.
//
// The predicted own car is stepped one input tick at a time. v20 derived how many ticks to run per frame from the network clock
// (`Date.now()`: whole ms, not vsync-snapped) and made the input lead a whole number of ticks, so the car's pace carried the clock's
// noise and every change of the lead was a jump of several ticks in one frame. v21 runs the input ticks off a fixed-step accumulator
// fed by the frame dt (the same dt the camera and everything else use, as `SimLoop` does offline) and holds the lead by time
// dilation: the accumulator runs a little faster or slower than real time until the car's input position is where the lead says.
//
// Positions are in input ticks. The input key `next - 1` is the newest sampled one; `acc` (0 <= acc < 1) is how far the drawn car is
// between it and the next, so the drawn position is `next - 1 + acc`. The position the lead asks for is `serverTick + lead`.
import { TUNING } from "../config/tuning";
import { TICK_RATE } from "./protocol";

export interface InputClockTuning {
  /** Largest speed-up / slow-down of the input clock (a fraction: 0.04 = 4%). */
  readonly maxDilation: number;
  /** Dilation per tick of error (reaches maxDilation at maxDilation / gain ticks). */
  readonly gain: number;
  /** An error beyond this many ticks (or a frame longer than it) is a stall, a hidden tab or the first frame: jump, do not dilate. */
  readonly jumpTicks: number;
  /** An error this far AHEAD of the lead holds the clock (being ahead only makes inputs early: slow down instead, hold only near the server's future window). */
  readonly holdTicks: number;
  /** Time constant (s) of the low-pass on the error: the server-tick estimate is noisy (whole-ms clock, jitter, slew), and the rate must not carry that noise into the car's pace. Well below 1 / (60 * gain), the loop's own time constant. */
  readonly errorTauS: number;
  /** Ticks added to the fractional lead: the v20 lead rounded RTT/2 up (half a tick more on average). */
  readonly leadSlack: number;
}

export type ClockMode = "run" | "catchUp" | "hold";

/** Where the drawn car is on the input timeline. */
export function inputPosition(next: number, acc: number): number {
  return next - 1 + acc;
}

/**
 * How far the drawn car will be behind where the lead asks for it once this frame's `dtTicks` have run at the nominal rate
 * (positive: behind). At the steady state this is 0: the position after the frame equals `serverTick + lead`, which is what the
 * v20 sampler drew too (`floor(st + lead) + frac(st)` with a whole lead).
 */
export function clockError(desired: number, next: number, acc: number, dtTicks = 0): number {
  return desired - inputPosition(next, acc) - dtTicks;
}

/** The speed of the input clock for an error: 1 plus the error times the gain, clamped to +-maxDilation. */
export function clockRate(error: number, t: InputClockTuning = TUNING.net.prediction.clock): number {
  const d = error * t.gain;
  return 1 + (d > t.maxDilation ? t.maxDilation : d < -t.maxDilation ? -t.maxDilation : d);
}

/**
 * What a frame of `dtTicks` does about an `error`: "run" (advance by dtTicks * rate), "catchUp" (far behind, or the frame itself is a
 * stall: sample every due key at once, as v20 did) or "hold" (far ahead: sample nothing until the server's time has caught up).
 */
export function clockMode(error: number, dtTicks: number, t: InputClockTuning = TUNING.net.prediction.clock): ClockMode {
  if (error > t.jumpTicks || dtTicks > t.jumpTicks) return "catchUp";
  if (error < -t.holdTicks) return "hold";
  return "run";
}

/** The input clock's state for tests and the pure simulation below (NetClient keeps the same two numbers). */
export interface InputClockState {
  next: number;
  acc: number;
  /** The low-passed error the rate is taken from (absent = 0). */
  errS?: number;
}

/** The low-passed error after a frame of `dtS` seconds with the raw error `err` (exponential, time constant `errorTauS`). */
export function smoothClockError(prev: number, err: number, dtS: number, t: InputClockTuning = TUNING.net.prediction.clock): number {
  if (!(t.errorTauS > 0)) return err;
  return prev + (err - prev) * (1 - Math.exp(-dtS / t.errorTauS));
}

/**
 * One frame of the running mode on `s`: advances the accumulator by `dtTicks * rate(low-passed error)` and returns the whole ticks to sample
 * (keys `s.next` .. `s.next + n - 1`; `s.next` is moved past them). The caller has checked `clockMode` is "run".
 */
export function advanceInputClock(s: InputClockState, dtTicks: number, desired: number, t: InputClockTuning = TUNING.net.prediction.clock): number {
  s.errS = smoothClockError(s.errS ?? 0, clockError(desired, s.next, s.acc, dtTicks), dtTicks / TICK_RATE, t);
  s.acc += dtTicks * clockRate(s.errS, t);
  let n = 0;
  while (s.acc >= 1) {
    s.acc -= 1;
    s.next++;
    n++;
  }
  return n;
}
