// The parked-car pool of a tutorial race (pure, DOM-free). The Training Grounds lap has 27 parked dummies spread over
// 10.9 km; keeping every one of them alive cost most of a frame (draw calls in the shadow, probe and motion passes,
// a physics body each). Only the ones near the player matter, so a tutorial race builds POOL_SIZE cars and a sliding
// window over the spots (sorted by lap distance) says which spot each car stands on: moving the window by one spot
// moves exactly one car. The assignment depends only on the window position, so driving backward gives the same
// answer as arriving forward.

/** Cars in the pool (the playground's ten parked cars are the most any window has to cover). */
export const PARKED_POOL_SIZE = 10;
/** Spots farther than this behind the player (metres of lap distance) are released (the look-back dummies lie 190 m behind). */
export const PARKED_BEHIND_M = 260;

export class ParkedPool {
  /** Pool cars (min(size, spots)). */
  readonly size: number;
  /** Spot indices sorted by lap distance (ties by index). */
  readonly order: Int32Array;
  /** Lap distance of each sorted spot. */
  private readonly sortedS: Float64Array;
  /** The spot (index into the spots list) each pool car stands on now. */
  readonly spotOf: Int32Array;

  constructor(
    spotDistances: ArrayLike<number>,
    size = PARKED_POOL_SIZE,
    private readonly behindM = PARKED_BEHIND_M,
  ) {
    const n = spotDistances.length;
    this.size = Math.min(size, n);
    const idx = Array.from({ length: n }, (_, i) => i).sort((a, b) => spotDistances[a]! - spotDistances[b]! || a - b);
    this.order = Int32Array.from(idx);
    this.sortedS = Float64Array.from(idx, (i) => spotDistances[i]!);
    this.spotOf = new Int32Array(this.size);
    this.applyFirst(0, null);
  }

  /** First window index for a player lap distance: spots behind s - behindM are left out, clamped so the window fits. */
  firstFor(s: number): number {
    const n = this.order.length;
    if (n <= this.size) return 0;
    const lim = s - this.behindM;
    let lo = 0;
    let hi = n;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.sortedS[mid]! < lim) lo = mid + 1;
      else hi = mid;
    }
    return Math.min(lo, n - this.size);
  }

  /** The pool car that serves the sorted spot k. */
  static carOf(k: number, size: number): number {
    return k % size;
  }

  /**
   * Moves the window to the player's lap distance `s`; `move(car, spot)` is called for each car that changes spot
   * (moving the window by one spot calls it once). Returns how many moved. No allocation.
   */
  update(s: number, move: ((car: number, spot: number) => void) | null): number {
    return this.applyFirst(this.firstFor(s), move);
  }

  /** Forces every car onto its spot for window position `s` (a restart or a teleport): `move` is called for each car. */
  place(s: number, move: (car: number, spot: number) => void): void {
    const f = this.firstFor(s);
    this.applyFirst(f, null);
    for (let c = 0; c < this.size; c++) move(c, this.spotOf[c]!);
  }

  /** The spot (index) a pool car stands on. */
  spotFor(car: number): number {
    return this.spotOf[car]!;
  }

  private applyFirst(f: number, move: ((car: number, spot: number) => void) | null): number {
    let moved = 0;
    for (let k = f; k < f + this.size; k++) {
      const car = k % this.size;
      const spot = this.order[k]!;
      if (this.spotOf[car] !== spot) {
        this.spotOf[car] = spot;
        moved++;
        move?.(car, spot);
      }
    }
    return moved;
  }
}

/** Parked cars farther than this from the camera draw nothing (metres). */
export const PARKED_HIDE_M = 320;
/** A hidden parked car is shown again closer than this (hysteresis). */
export const PARKED_SHOW_M = 300;

/** Pure: should a parked car at squared distance `d2` from the camera be drawn, given whether it is now? */
export function parkedShown(shownNow: boolean, d2: number): boolean {
  return shownNow ? d2 <= PARKED_HIDE_M * PARKED_HIDE_M : d2 < PARKED_SHOW_M * PARKED_SHOW_M;
}
