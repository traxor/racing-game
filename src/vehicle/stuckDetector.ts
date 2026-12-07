// Stuck detector (pure, no Babylon, no DOM): tells the HUD when a car has been undrivable and going nowhere for
// a while (wedged on its side, beached with wheels in the air), so it can hint at the manual reset. It never resets
// anything itself. Numbers: TUNING.car.stuck (spec.stuck).
import type { StuckState } from "./CarState";

export interface StuckTuning {
  /** s not drivable and not moving before the hint shows. */
  seconds: number;
  /** m the car may travel from where it got stuck before it counts as moving (and the timer restarts). */
  moveM: number;
  /** Up vector y below this: on the side / roof, not drivable. */
  upY: number;
  /** Fewer wheels grounded than this: not drivable. */
  minWheels: number;
  /** s drivable in a row before the timer clears (a bounce onto the wheels does not). */
  recoveredHold: number;
}

export interface StuckSample {
  x: number;
  z: number;
  upY: number;
  wheelsGrounded: number;
}

export class StuckDetector {
  private time = 0;
  private drivable = 0;
  private ax = 0;
  private az = 0;

  constructor(private readonly tuning: StuckTuning) {}

  /** Seconds the car has been undrivable without moving away. */
  get stuckTime(): number {
    return this.time;
  }

  get showHint(): boolean {
    return this.time >= this.tuning.seconds;
  }

  update(dt: number, s: StuckSample): void {
    const T = this.tuning;
    const notDrivable = s.upY < T.upY || s.wheelsGrounded < T.minWheels;
    if (notDrivable) {
      this.drivable = 0;
      if (this.time === 0) {
        this.ax = s.x;
        this.az = s.z;
      } else if (Math.hypot(s.x - this.ax, s.z - this.az) > T.moveM) {
        // moving (sliding down a slope, shoved along): not stuck, measure again from here
        this.time = 0;
        this.ax = s.x;
        this.az = s.z;
      }
      this.time += dt;
    } else if (this.time > 0) {
      this.drivable += dt;
      if (this.drivable >= T.recoveredHold) {
        this.time = 0;
        this.drivable = 0;
      }
    }
  }

  /** Fresh state (spawn, teleport, respawn). */
  reset(): void {
    this.time = 0;
    this.drivable = 0;
    this.ax = 0;
    this.az = 0;
  }

  snapshot(): StuckState {
    return { time: this.time, drivable: this.drivable, ax: this.ax, az: this.az };
  }

  restore(s: StuckState | undefined): void {
    if (!s) this.reset();
    else {
      this.time = s.time;
      this.drivable = s.drivable;
      this.ax = s.ax;
      this.az = s.az;
    }
  }
}
