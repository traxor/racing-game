// RaceClock: the race phase machine (countdown -> racing -> finished) on sim time. Pure and DOM-free;
// RaceSession advances it once per fixed tick.
import type { RacePhase } from "../types";

const EPS = 1e-9;

export class RaceClock {
  phase: RacePhase = "racing";
  /** Seconds left in the countdown; 0 once racing. */
  countdownLeft = 0;
  /** Seconds since GO; frozen by finish(). */
  raceTime = 0;
  private finishElapsed = 0;

  /** `countdownSeconds` > 0 starts in the countdown, otherwise straight in racing. */
  reset(countdownSeconds: number): void {
    this.raceTime = 0;
    this.finishElapsed = 0;
    this.countdownLeft = Math.max(0, countdownSeconds);
    this.phase = this.countdownLeft > 0 ? "countdown" : "racing";
  }

  /** Replica: take the server's clock as is. */
  set(phase: RacePhase, countdownLeft: number, raceTime: number): void {
    this.phase = phase;
    this.countdownLeft = countdownLeft;
    this.raceTime = raceTime;
  }

  advance(dt: number): void {
    switch (this.phase) {
      case "countdown":
        this.countdownLeft -= dt;
        if (this.countdownLeft <= EPS) {
          this.countdownLeft = 0;
          this.phase = "racing";
        }
        break;
      case "racing":
        this.raceTime += dt;
        break;
      case "finished":
        this.finishElapsed += dt;
        break;
    }
  }

  /** The player crossed the line: freeze the race time at their finish time. */
  finish(finishTime: number): void {
    if (this.phase !== "racing") return;
    this.phase = "finished";
    this.raceTime = finishTime;
    this.finishElapsed = 0;
  }

  /** True once `delaySeconds` of sim time passed since finish(). */
  finishDelayElapsed(delaySeconds: number): boolean {
    return this.phase === "finished" && this.finishElapsed >= delaySeconds - EPS;
  }
}
