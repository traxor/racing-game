// The pack races' jam metric (pure, DOM-free): at least `minCars` racers below the jam speed continuously for `maxS` seconds.
// Momentary bunching after combat is not a jam: the caller passes how many of the slow cars were not just hit, and the time
// since any weapon hit; a stretch only runs while that time is above `hitGraceS` and restarts after every hit. A bot that
// stays stuck keeps the stretch running. (The old check, "most cars below 20 km/h in one sample <= 2", flipped with every
// change of the item stream.)
export interface JamConfig {
  minCars: number;
  /** A stretch this long (s) is a jam. */
  maxS: number;
  /** Seconds after a weapon hit during which nothing counts (and the stretch restarts). */
  hitGraceS: number;
}

export class JamTracker {
  /** Length (s) of the stretch running now. */
  runS = 0;
  /** Longest stretch seen (s). */
  longestS = 0;
  /** Stretches that reached `maxS` (each counted once). */
  jams = 0;
  private counted = false;

  constructor(private readonly cfg: JamConfig) {}

  /** One sample of `dt` s: `slowCars` = racers below the jam speed that were not hit lately, `sinceHitS` = time since any weapon hit. */
  step(slowCars: number, sinceHitS: number, dt: number): void {
    if (slowCars >= this.cfg.minCars && sinceHitS > this.cfg.hitGraceS) {
      this.runS += dt;
      this.longestS = Math.max(this.longestS, this.runS);
      if (this.runS >= this.cfg.maxS && !this.counted) {
        this.jams++;
        this.counted = true;
      }
    } else {
      this.runS = 0;
      this.counted = false;
    }
  }
}
