// RaceManager: lap counting, lap times, finish detection and race positions from track progress.
import type { TrackLayout } from "../track/TrackLayout";
import type { Car } from "../vehicle/Car";

/** A per-tick progress jump larger than this (fraction of a lap) is a teleport: resync only. */
const TELEPORT_JUMP = 0.1;

interface CarState {
  last: number; // last progress 0..1
  lap: number;
  /** Set by a forward crossing of the half-way point, cleared by a backward crossing/teleport. */
  farSeen: boolean;
  p: number;
  lapTimes: number[];
  lapStart: number;
  finishTime: number | null;
  finishPosition: number;
}

export class RaceManager {
  private readonly states = new Map<Car, CarState>();
  private elapsed = 0;

  /** `totalLaps`: laps to complete to finish (default: never finishes). */
  constructor(
    private readonly track: TrackLayout,
    private readonly cars: readonly Car[],
    private totalLaps = Infinity,
  ) {
    this.reset();
  }

  /** Changes the lap count of the race; call reset() afterwards. */
  setTotalLaps(laps: number): void {
    this.totalLaps = laps;
  }

  reset(): void {
    this.states.clear();
    this.elapsed = 0;
    for (const car of this.cars) {
      const p = this.track.nearest(car.position).progress;
      this.states.set(car, {
        last: p,
        lap: 0,
        farSeen: false,
        p,
        lapTimes: [],
        lapStart: 0,
        finishTime: null,
        finishPosition: 0,
      });
    }
  }

  update(dt: number): void {
    this.elapsed += dt;
    const justFinished: CarState[] = [];
    for (const car of this.cars) {
      const s = this.states.get(car)!;
      const lapBefore = s.lap;
      const p = this.track.nearest(car.position).progress;
      let d = p - s.last;
      if (d > 0.5) d -= 1;
      else if (d < -0.5) d += 1;
      if (Math.abs(d) > TELEPORT_JUMP) {
        s.farSeen = false; // teleport: resync, count nothing
      } else {
        const wrappedForward = p - s.last < -0.5;
        const wrappedBack = p - s.last > 0.5;
        if (wrappedForward) {
          if (s.farSeen) s.lap++;
          s.farSeen = false;
        } else if (wrappedBack) {
          s.farSeen = false;
        } else if (s.last < 0.5 && p >= 0.5) {
          s.farSeen = true;
        } else if (s.last >= 0.5 && p < 0.5) {
          s.farSeen = false;
        }
      }
      s.last = p;
      s.p = p;
      if (s.lap > lapBefore) {
        s.lapTimes.push(this.elapsed - s.lapStart);
        s.lapStart = this.elapsed;
        if (s.lap >= this.totalLaps && s.finishTime === null) {
          s.finishTime = this.elapsed;
          justFinished.push(s);
        }
      }
    }
    // Positions are taken once every car's progress is up to date for this tick.
    for (const car of this.cars) {
      const s = this.states.get(car)!;
      if (justFinished.includes(s)) s.finishPosition = this.position(car);
    }
  }

  /** Lap times (seconds, sim time) of the laps this car has completed so far. */
  lapTimes(car: Car): readonly number[] {
    return this.states.get(car)?.lapTimes ?? [];
  }

  /** Race time at which the car started its current lap (the last lap completion, or 0). */
  lapStart(car: Car): number {
    return this.states.get(car)?.lapStart ?? 0;
  }

  finished(car: Car): boolean {
    return (this.states.get(car)?.finishTime ?? null) !== null;
  }

  /** Total race time at the moment the car completed its last lap, or null while racing. */
  finishTime(car: Car): number | null {
    return this.states.get(car)?.finishTime ?? null;
  }

  /** 1-based position the car held when it finished (0 while racing). */
  finishPosition(car: Car): number {
    return this.states.get(car)?.finishPosition ?? 0;
  }

  lap(car: Car): number {
    return this.states.get(car)?.lap ?? 0;
  }

  /** Race progress in laps (completed laps + fraction). Slightly negative just behind the start line. */
  progress(car: Car): number {
    const s = this.states.get(car);
    if (!s) return 0;
    return s.lap + s.p - (s.p > 0.5 && !s.farSeen ? 1 : 0);
  }

  /** 1-based; ties keep the order of the cars array. */
  position(car: Car): number {
    const mine = this.progress(car);
    let pos = 1;
    for (const other of this.cars) {
      if (other === car) continue;
      const o = this.progress(other);
      if (o > mine || (o === mine && this.cars.indexOf(other) < this.cars.indexOf(car))) pos++;
    }
    return pos;
  }
}
