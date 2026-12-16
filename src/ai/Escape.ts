// Escape: the planned unstuck (v32 WP3). A bot pressed against something does not reverse blind for a fixed time: it looks at
// what is around it (the hazard grid: trees, rocks, buildings, the boundary; spots where it already got stuck) and plans a
// short reverse and the forward move out of it, then re-plans every few ticks from where it really is.
//   - the reverse: five steering choices (straight, full and half lock each side), stepped 0.5 m at a time with a kinematic
//     car (three discs: the nose, the middle and the tail). A step that would touch something ends that choice (it never
//     plans a reverse into a wall).
//   - the way out: from each reverse pose, three forward arcs toward the aim (straight at it, or a hard turn to one side for
//     the first metres, then at it) are checked the same way. The shortest reverse after which an arc is clear wins.
//   - blocker memory: the spot where the bot was pressed goes into a short list; the arcs keep clear of it, so the second
//     attempt reverses further and goes round the other side instead of into the same thing.
// Also the breadcrumb trail (where the bot drove) used to back out along a path that is known to be drivable.
// Pure and deterministic: no clock, no RNG, typed scratch arrays, nothing allocated per call.
import { TUNING } from "../config/tuning";
import type { HazardGrid } from "./Hazards";

/** Reverse steering choices tried (input steer, -1..1): straight first, then full lock, then half. */
export const REV_STEERS: readonly number[] = [0, 1, -1, 0.5, -0.5];
/** Forward arc policies: 0 = at the aim, +1 / -1 = a hard turn to that side for the first metres, then at the aim. */
export const FWD_SIDES: readonly number[] = [0, 1, -1];

const MEM_CAP = 6;
const TRAIL_CAP = 80;
/** Discs of standing cars the plan keeps clear of (3 per car). */
const CAR_DISCS = 24;

const clamp = (x: number, lo: number, hi: number): number => (x < lo ? lo : x > hi ? hi : x);

function wrapAngle(a: number): number {
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a < -Math.PI) a += 2 * Math.PI;
  return a;
}

/** The car as the planner sees it: three discs along its axis. */
export interface EscapeCar {
  /** Half length and half width (m). */
  halfL: number;
  halfW: number;
  /** Wheelbase (m). */
  wheelBase: number;
  /** Front wheel angle at full lock at crawling speed (rad). */
  maxSteer: number;
}

export class EscapePlanner {
  /** Result of the last `plan`. */
  found = false;
  /** Input steer to reverse with (-1..1) and the forward policy for the way out (FWD_SIDES). */
  revSteer = 0;
  fwdSide = 0;
  /** Metres still to reverse before the way out is clear (0: go forward now). */
  revM = 0;
  /** With no way out found: the steer whose reverse stays clear the longest, and that distance. */
  bestSteer = 0;
  bestClearM = 0;
  /** Clearance (m) kept beyond the car's half width; `plan` takes it from its caller. */
  margin = 0;

  private mn = 0;
  private readonly mx = new Float64Array(MEM_CAP);
  private readonly mz = new Float64Array(MEM_CAP);
  private readonly mr = new Float64Array(MEM_CAP);
  private readonly mUntil = new Float64Array(MEM_CAP);
  private cn = 0;
  private readonly cx = new Float64Array(CAR_DISCS);
  private readonly cz = new Float64Array(CAR_DISCS);
  private readonly cr = new Float64Array(CAR_DISCS);
  private head = 0;
  private count = 0;
  private readonly tx = new Float64Array(TRAIL_CAP);
  private readonly tz = new Float64Array(TRAIL_CAP);

  private readonly px = new Float64Array(REV_STEERS.length);
  private readonly pz = new Float64Array(REV_STEERS.length);
  private readonly ph = new Float64Array(REV_STEERS.length);
  private readonly alive = new Uint8Array(REV_STEERS.length);

  // ------------------------------------------------------------ blocker memory

  /** Remembers a spot (centre, radius) the bot got stuck at, until `untilS`. The oldest entry goes when the list is full. */
  remember(x: number, z: number, r: number, untilS: number): void {
    let k = this.mn;
    if (k < MEM_CAP) this.mn++;
    else {
      k = 0;
      for (let i = 1; i < MEM_CAP; i++) if (this.mUntil[i]! < this.mUntil[k]!) k = i;
    }
    this.mx[k] = x;
    this.mz[k] = z;
    this.mr[k] = r;
    this.mUntil[k] = untilS;
  }

  /** Drops expired entries. */
  expire(nowS: number): void {
    let j = 0;
    for (let i = 0; i < this.mn; i++) {
      if (this.mUntil[i]! <= nowS) continue;
      if (j !== i) {
        this.mx[j] = this.mx[i]!;
        this.mz[j] = this.mz[i]!;
        this.mr[j] = this.mr[i]!;
        this.mUntil[j] = this.mUntil[i]!;
      }
      j++;
    }
    this.mn = j;
  }

  get remembered(): number {
    return this.mn;
  }

  /** Standing cars near the bot (set by the driver every tick): the arcs keep clear of them like of a remembered spot. */
  clearCars(): void {
    this.cn = 0;
  }

  /** A standing car as three discs along its body. Cars beyond the list's room are left out. */
  addCar(x: number, z: number, h: number, halfL: number, halfW: number): void {
    if (this.cn + 3 > CAR_DISCS) return;
    const a = Math.max(halfL - halfW, 0);
    const sx = Math.sin(h);
    const cz = Math.cos(h);
    for (let k = -1; k <= 1; k++) {
      this.cx[this.cn] = x + sx * a * k;
      this.cz[this.cn] = z + cz * a * k;
      this.cr[this.cn++] = halfW;
    }
  }

  get cars(): number {
    return this.cn / 3;
  }

  /** The nearest remembered spot's or standing car's distance to (x, z) minus its radius (negative: inside it), Infinity when none. */
  memoryClearance(x: number, z: number): number {
    let best = Infinity;
    for (let i = 0; i < this.cn; i++) {
      const d = Math.hypot(x - this.cx[i]!, z - this.cz[i]!) - this.cr[i]!;
      if (d < best) best = d;
    }
    for (let i = 0; i < this.mn; i++) {
      const d = Math.hypot(x - this.mx[i]!, z - this.mz[i]!) - this.mr[i]!;
      if (d < best) best = d;
    }
    return best;
  }

  clearMemory(): void {
    this.mn = 0;
  }

  // ------------------------------------------------------------ breadcrumbs

  /** Forgets the trail. */
  clearTrail(): void {
    this.head = 0;
    this.count = 0;
  }

  /** Adds (x, z) when it is at least `spacingM` from the newest point. */
  drop(x: number, z: number, spacingM: number): void {
    if (this.count > 0) {
      const last = (this.head - 1 + TRAIL_CAP) % TRAIL_CAP;
      if (Math.hypot(x - this.tx[last]!, z - this.tz[last]!) < spacingM) return;
    }
    this.tx[this.head] = x;
    this.tz[this.head] = z;
    this.head = (this.head + 1) % TRAIL_CAP;
    if (this.count < TRAIL_CAP) this.count++;
  }

  get trailLength(): number {
    return this.count;
  }

  /** Point `k` back from the newest (0 = newest); false when there is none. Written to `out` (x, z). */
  trailAt(k: number, out: { x: number; z: number }): boolean {
    if (k < 0 || k >= this.count) return false;
    const i = (this.head - 1 - k + 2 * TRAIL_CAP) % TRAIL_CAP;
    out.x = this.tx[i]!;
    out.z = this.tz[i]!;
    return true;
  }

  /**
   * The newest trail point that is at least `minDistM` from (x, z), searching back from the newest: the place to reverse
   * toward (the car came that way). False when the trail is shorter than that.
   */
  trailTarget(x: number, z: number, minDistM: number, out: { x: number; z: number }): boolean {
    for (let k = 0; k < this.count; k++) {
      this.trailAt(k, out);
      if (Math.hypot(out.x - x, out.z - z) >= minDistM) return true;
    }
    return false;
  }

  // ------------------------------------------------------------ geometry

  /** Whether the car at pose (x, z, h) is `margin` clear of the grid's hazards and the remembered spots. */
  poseClear(grid: HazardGrid, car: EscapeCar, x: number, z: number, h: number, margin: number): boolean {
    const a = Math.max(car.halfL - car.halfW, 0);
    const need = car.halfW + margin;
    const sx = Math.sin(h);
    const cz = Math.cos(h);
    for (let k = -1; k <= 1; k++) {
      const cx = x + sx * a * k;
      const cy = z + cz * a * k;
      if (grid.clearance(cx, cy, need + 1) < need) return false;
      if ((this.mn > 0 || this.cn > 0) && this.memoryClearance(cx, cy) < need) return false;
    }
    return true;
  }

  /**
   * A forward arc of `lenM` from the pose toward the aim (policy `side`: a hard turn that way for the first `turnM` metres,
   * then steered at the aim): clear all along, and turned toward the aim by the end.
   */
  arcClear(grid: HazardGrid, car: EscapeCar, x: number, z: number, h: number, side: number, ax: number, az: number): boolean {
    const C = TUNING.ai.recovery;
    const step = C.escapeStepM;
    const tanMax = Math.tan(car.maxSteer);
    for (let d = step; d <= C.escapeArcM + 1e-9; d += step) {
      const err = wrapAngle(Math.atan2(ax - x, az - z) - h);
      const u = side !== 0 && d <= C.escapeTurnM ? side : clamp(err / C.escapeAimRad, -1, 1);
      h += (step * tanMax * u) / car.wheelBase;
      x += Math.sin(h) * step;
      z += Math.cos(h) * step;
      if (!this.poseClear(grid, car, x, z, h, this.margin)) return false;
    }
    return Math.abs(wrapAngle(Math.atan2(ax - x, az - z) - h)) < C.escapeEndErrRad;
  }

  /**
   * Plans from pose (x, z, h) with the aim at (ax, az). Reverse distances from `minRevM` to `maxRevM` (and never more than
   * `rearM`, the free road behind); `forbidSide` (-1, 0, +1; 2 = none) is a forward policy the last attempt used; `margin` the clearance kept. Sets
   * `found`, `revSteer`, `fwdSide`, `revM`; with no way out, `bestSteer` / `bestClearM` say how far the longest clear reverse goes.
   */
  plan(
    grid: HazardGrid,
    car: EscapeCar,
    x: number,
    z: number,
    h: number,
    ax: number,
    az: number,
    minRevM: number,
    maxRevM: number,
    rearM: number,
    forbidSide: number,
    margin: number,
  ): void {
    const step = TUNING.ai.recovery.escapeStepM;
    const ns = REV_STEERS.length;
    this.margin = margin;
    this.found = false;
    this.revM = 0;
    this.bestSteer = 0;
    this.bestClearM = 0;
    for (let i = 0; i < ns; i++) {
      this.px[i] = x;
      this.pz[i] = z;
      this.ph[i] = h;
      this.alive[i] = 1;
    }
    const limit = Math.min(maxRevM, rearM);
    for (let d = 0; d <= limit + 1e-9; d += step) {
      let anyAlive = false;
      for (let i = 0; i < ns; i++) {
        if (this.alive[i] === 0) continue;
        anyAlive = true;
        if (d > this.bestClearM) {
          this.bestClearM = d;
          this.bestSteer = REV_STEERS[i]!;
        }
        if (d < minRevM - 1e-9) continue;
        for (let p = 0; p < FWD_SIDES.length; p++) {
          const side = FWD_SIDES[p]!;
          if (side === forbidSide && side !== 0) continue;
          if (this.arcClear(grid, car, this.px[i]!, this.pz[i]!, this.ph[i]!, side, ax, az)) {
            this.found = true;
            this.revSteer = REV_STEERS[i]!;
            this.fwdSide = side;
            this.revM = d;
            return;
          }
        }
      }
      if (!anyAlive) break;
      // one more reverse step on every choice that is still clear
      for (let i = 0; i < ns; i++) {
        if (this.alive[i] === 0) continue;
        // reversing, the nose swings the other way from the steer
        const hh = this.ph[i]! - (step * Math.tan(REV_STEERS[i]! * car.maxSteer)) / car.wheelBase;
        const nx = this.px[i]! - Math.sin(hh) * step;
        const nz = this.pz[i]! - Math.cos(hh) * step;
        if (!this.poseClear(grid, car, nx, nz, hh, this.margin)) {
          this.alive[i] = 0;
          continue;
        }
        this.px[i] = nx;
        this.pz[i] = nz;
        this.ph[i] = hh;
      }
    }
  }
}

/**
 * Bumper to bumper gap (m) to the nearest car behind a car at (x, z) facing `h`: another car whose centre is behind it and
 * within the corridor of the two bodies' widths. Infinity when none. `skip` is the bot's own index in the arrays.
 */
export function rearGap(
  count: number,
  xs: ArrayLike<number>,
  zs: ArrayLike<number>,
  halfLs: ArrayLike<number>,
  halfWs: ArrayLike<number>,
  skip: number,
  x: number,
  z: number,
  h: number,
  halfL: number,
  halfW: number,
  lookM: number,
): number {
  const sx = Math.sin(h);
  const cz = Math.cos(h);
  let best = Infinity;
  for (let k = 0; k < count; k++) {
    if (k === skip) continue;
    const dx = xs[k]! - x;
    const dz = zs[k]! - z;
    const along = dx * sx + dz * cz;
    if (along >= 0) continue;
    const lat = dx * cz - dz * sx;
    if (Math.abs(lat) > halfW + halfWs[k]! + 0.5) continue;
    const gap = -along - halfLs[k]! - halfL;
    if (gap < best && gap < lookM) best = gap;
  }
  return best;
}
