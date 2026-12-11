// The Rookie's driver (pure, DOM-free, deterministic): pure pursuit of a breadcrumb trail of the player's recent
// positions, at the player's speed minus a few km/h, so the Rookie drives over whatever the player dropped on the road.
import type { InputState } from "../types";
import { TUTORIAL_TUNING } from "./script";

const SPACING_M = 1.5;
const CAPACITY = 1200;
const LOOKAHEAD_MIN_M = 6;
const LOOKAHEAD_MAX_M = 22;
const STEER_GAIN = 1.6;

export class Trail {
  xs: number[] = [];
  zs: number[] = [];
  /** Cumulative arc length at each crumb. */
  arc: number[] = [];

  clear(): void {
    this.xs.length = 0;
    this.zs.length = 0;
    this.arc.length = 0;
  }
  get length(): number {
    return this.xs.length;
  }
  /** Adds a crumb when it is at least SPACING_M from the last one. */
  push(x: number, z: number): void {
    const n = this.xs.length;
    if (n > 0) {
      const d = Math.hypot(x - this.xs[n - 1]!, z - this.zs[n - 1]!);
      if (d < SPACING_M) return;
      this.arc.push(this.arc[n - 1]! + d);
    } else this.arc.push(0);
    this.xs.push(x);
    this.zs.push(z);
    if (n + 1 > CAPACITY) {
      const cut = n + 1 - CAPACITY + 200; // drop in blocks: the shift cost stays rare
      this.xs.splice(0, cut);
      this.zs.splice(0, cut);
      this.arc.splice(0, cut);
    }
  }
}

export interface RookiePose {
  x: number;
  z: number;
  heading: number;
  speedKmh: number;
}

const wrap = (a: number): number => {
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a < -Math.PI) a += 2 * Math.PI;
  return a;
};

export class RookieDriver {
  /** Index of the crumb nearest the Rookie (searched around the last one). */
  private idx = 0;
  /** Metres of trail between the Rookie and the player's newest crumb (for the HUD-less gap control / tests). */
  gapM = 0;
  /** Wedged against something (a barrier it ran into): seconds stuck, then seconds of reversing left. */
  private stuckT = 0;
  private backT = 0;

  reset(): void {
    this.idx = 0;
    this.gapM = 0;
    this.stuckT = 0;
    this.backT = 0;
  }

  /** Fills `out` with the Rookie's input for this tick. */
  update(pose: RookiePose, trail: Trail, playerKmh: number, out: InputState, dt = 1 / 60): void {
    const n = trail.length;
    out.useItem = false;
    out.useSecondary = false;
    out.useFront = false;
    out.lookBack = false;
    out.reset = false;
    out.drift = false;
    if (n < 2) {
      out.throttle = 0;
      out.brake = 1;
      out.steer = 0;
      return;
    }
    // nearest crumb: a window around the last answer, the whole trail when the Rookie is far from it (respawn, spin)
    let best = -1;
    let bestD = Infinity;
    const lo = Math.max(0, Math.min(this.idx - 10, n - 1));
    const hi = Math.min(n - 1, lo + 60);
    for (let i = lo; i <= hi; i++) {
      const d = (trail.xs[i]! - pose.x) ** 2 + (trail.zs[i]! - pose.z) ** 2;
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    if (best < 0 || bestD > 25 * 25) {
      for (let i = 0; i < n; i++) {
        const d = (trail.xs[i]! - pose.x) ** 2 + (trail.zs[i]! - pose.z) ** 2;
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      }
    }
    this.idx = best;
    this.gapM = trail.arc[n - 1]! - trail.arc[best]!;

    // pure pursuit: the crumb `look` metres further along the trail
    const speed = Math.max(0, pose.speedKmh);
    const look = Math.min(LOOKAHEAD_MAX_M, Math.max(LOOKAHEAD_MIN_M, (speed / 3.6) * 0.5));
    let t = best;
    while (t < n - 1 && trail.arc[t]! - trail.arc[best]! < look) t++;
    const desired = Math.atan2(trail.xs[t]! - pose.x, trail.zs[t]! - pose.z);
    out.steer = Math.max(-1, Math.min(1, wrap(desired - pose.heading) * STEER_GAIN));

    // speed: the player's minus a few km/h, nudged so the gap stays near the intended one
    const gapErr = this.gapM - TUTORIAL_TUNING.rookieGapM;
    const vt = Math.max(0, playerKmh - TUTORIAL_TUNING.rookieSlowerKmh + Math.max(-20, Math.min(15, gapErr * 0.6)));
    const err = vt - speed;
    if (err >= 0) {
      out.throttle = Math.min(1, 0.25 + err / 12);
      out.brake = 0;
    } else {
      out.throttle = 0;
      out.brake = err < -3 ? Math.min(1, -err / 15) : 0;
    }
    // wedged (full throttle, not moving, far from the player): back up for a moment, then try again
    if (this.backT > 0) {
      this.backT -= dt;
      out.throttle = 0;
      out.brake = 1; // brake alone reverses once the car is at rest
      out.steer = -out.steer;
    } else if (speed < 4 && out.throttle > 0.3 && this.gapM > 12) {
      this.stuckT += dt;
      if (this.stuckT > 1.2) {
        this.stuckT = 0;
        this.backT = 1.4;
      }
    } else this.stuckT = 0;
  }
}
