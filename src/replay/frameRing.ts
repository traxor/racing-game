// Replay frame ring (v38): a fixed ring of recorded render poses in typed arrays, allocated once, never allocated after.
// Pure and DOM-free. Per frame: the race time, a slot count of cars and projectiles, and CAR_FLOATS / PROJ_FLOATS floats each.

/** Floats per car: pos xyz, quat xyzw, steer, spin, speed km/h, flags, slot id. */
export const CAR_FLOATS = 12;
export const CF = {
  px: 0,
  py: 1,
  pz: 2,
  qx: 3,
  qy: 4,
  qz: 5,
  qw: 6,
  steer: 7,
  spin: 8,
  speed: 9,
  flags: 10,
  car: 11,
} as const;
/** Floats per projectile: kind index, pos xyz, owner, 3 spare. */
export const PROJ_FLOATS = 8;
export const PF = { kind: 0, px: 1, py: 2, pz: 3, owner: 4 } as const;

/** Car flag bits (CF.flags). */
export const FLAG_WRECKED = 1;
export const FLAG_OWN = 2;
export const FLAG_PROTECTED = 4;

export class FrameRing {
  readonly frames: number;
  readonly carSlots: number;
  readonly projSlots: number;
  readonly times: Float64Array;
  readonly carCount: Uint8Array;
  readonly projCount: Uint8Array;
  readonly cars: Float32Array;
  readonly projs: Float32Array;
  /** Index the next frame is written to; `size` frames are valid (<= frames). */
  private head = 0;
  private count = 0;
  /** The frame being written (begin .. next begin). */
  private cur = -1;

  constructor(frames: number, carSlots: number, projSlots: number) {
    this.frames = frames;
    this.carSlots = carSlots;
    this.projSlots = projSlots;
    this.times = new Float64Array(frames);
    this.carCount = new Uint8Array(frames);
    this.projCount = new Uint8Array(frames);
    this.cars = new Float32Array(frames * carSlots * CAR_FLOATS);
    this.projs = new Float32Array(frames * projSlots * PROJ_FLOATS);
  }

  /** Valid frames. */
  get size(): number {
    return this.count;
  }

  /** Starts a frame at race time `t` and returns its ring index. */
  begin(t: number): number {
    const f = this.head;
    this.head = (this.head + 1) % this.frames;
    if (this.count < this.frames) this.count++;
    this.times[f] = t;
    this.carCount[f] = 0;
    this.projCount[f] = 0;
    this.cur = f;
    return f;
  }

  /** Reserves the next car slot of the current frame: the float offset to write at, or -1 when full. */
  carOffset(): number {
    const f = this.cur;
    if (f < 0) return -1;
    const n = this.carCount[f]!;
    if (n >= this.carSlots) return -1;
    this.carCount[f] = n + 1;
    return (f * this.carSlots + n) * CAR_FLOATS;
  }

  projOffset(): number {
    const f = this.cur;
    if (f < 0) return -1;
    const n = this.projCount[f]!;
    if (n >= this.projSlots) return -1;
    this.projCount[f] = n + 1;
    return (f * this.projSlots + n) * PROJ_FLOATS;
  }

  /** Ring index of the i-th valid frame, 0 = oldest. */
  indexOf(i: number): number {
    return (this.head - this.count + i + this.frames * 2) % this.frames;
  }

  /** Time of the oldest / newest valid frame (NaN when empty). */
  get oldestT(): number {
    return this.count ? this.times[this.indexOf(0)]! : NaN;
  }
  get newestT(): number {
    return this.count ? this.times[this.indexOf(this.count - 1)]! : NaN;
  }

  /** Order position (0 = oldest) of the last frame at or before `t`, -1 when `t` is before the oldest. */
  orderAtOrBefore(t: number): number {
    let lo = 0;
    let hi = this.count - 1;
    let ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (this.times[this.indexOf(mid)]! <= t) {
        ans = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return ans;
  }

  reset(): void {
    this.head = 0;
    this.count = 0;
    this.cur = -1;
  }
}

/** Effect events the ghost scene replays (blast, hit, wreck, launch, gatling). */
export const EVENT_KINDS = ["blast", "hit", "wreck", "launch", "gatling"] as const;
export type ReplayEventKind = (typeof EVENT_KINDS)[number];
export interface ReplayEvent {
  t: number;
  kind: ReplayEventKind;
  x: number;
  y: number;
  z: number;
  scale: number;
  /** Racer indices (a: the car it happened to / victim, b: the source, -1 none). */
  a: number;
  b: number;
}
export const EVENT_FLOATS = 8;

export class EventRing {
  readonly slots: number;
  private readonly data: Float64Array;
  private head = 0;
  private count = 0;
  constructor(slots: number) {
    this.slots = slots;
    this.data = new Float64Array(slots * EVENT_FLOATS);
  }
  get size(): number {
    return this.count;
  }
  push(t: number, kind: ReplayEventKind, x: number, y: number, z: number, scale: number, a: number, b: number): void {
    const o = this.head * EVENT_FLOATS;
    const d = this.data;
    d[o] = t;
    d[o + 1] = EVENT_KINDS.indexOf(kind);
    d[o + 2] = x;
    d[o + 3] = y;
    d[o + 4] = z;
    d[o + 5] = scale;
    d[o + 6] = a;
    d[o + 7] = b;
    this.head = (this.head + 1) % this.slots;
    if (this.count < this.slots) this.count++;
  }
  /** Events with from <= t <= to, oldest first (allocates: used when a clip is cut, not per frame). */
  slice(from: number, to: number): ReplayEvent[] {
    const out: ReplayEvent[] = [];
    for (let i = 0; i < this.count; i++) {
      const o = ((this.head - this.count + i + this.slots * 2) % this.slots) * EVENT_FLOATS;
      const d = this.data;
      const t = d[o]!;
      if (t < from || t > to) continue;
      out.push({
        t,
        kind: EVENT_KINDS[d[o + 1]!]!,
        x: d[o + 2]!,
        y: d[o + 3]!,
        z: d[o + 4]!,
        scale: d[o + 5]!,
        a: d[o + 6]!,
        b: d[o + 7]!,
      });
    }
    return out;
  }
  reset(): void {
    this.head = 0;
    this.count = 0;
  }
}
