// RaceManager: lap counting and race positions from track progress.
import type { Track } from "../track/Track";
import type { Car } from "../vehicle/Car";

/** A per-tick progress jump larger than this (fraction of a lap) is a teleport: resync only. */
const TELEPORT_JUMP = 0.1;

interface CarState {
  last: number; // last progress 0..1
  lap: number;
  /** Set by a forward crossing of the half-way point, cleared by a backward crossing/teleport. */
  farSeen: boolean;
  p: number;
}

export class RaceManager {
  private readonly states = new Map<Car, CarState>();

  constructor(
    private readonly track: Track,
    private readonly cars: readonly Car[],
  ) {
    this.reset();
  }

  reset(): void {
    this.states.clear();
    for (const car of this.cars) {
      const p = this.track.nearest(car.position).progress;
      this.states.set(car, { last: p, lap: 0, farSeen: false, p });
    }
  }

  update(_dt: number): void {
    for (const car of this.cars) {
      const s = this.states.get(car)!;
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
    }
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
