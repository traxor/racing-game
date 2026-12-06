// Bot perception of other cars. One `Traffic` per session: every tick it records a compact frame of every car (racers and
// parked dummies) in track coordinates, in preallocated typed arrays (one `nearest` per car per tick, shared by all bots).
// A bot never reads the newest frame: it reads the frame `reactionMs` old (a ring of the last frames is the delay line,
// shared because all bots see the same world) and extrapolates it forward by its age at constant velocity, as a person
// does. Its own car is never delayed. Pure and DOM-free: no clock, no RNG.
import type { TrackLayout } from "../track/TrackLayout";
import type { Car } from "../vehicle/Car";

/** Frames kept: more than the longest reaction time (about 0.4 s) at 60 Hz. */
export const TRAFFIC_HISTORY = 40;

/** One tick's view of every car. Index = the car's index in the session's `cars` (racers first, then dummies). */
export class TrafficFrame {
  count = 0;
  readonly x: Float64Array;
  readonly z: Float64Array;
  readonly y: Float64Array;
  readonly vx: Float64Array;
  readonly vz: Float64Array;
  readonly heading: Float64Array;
  /** Body half extents (m) from the car's spec. */
  readonly halfL: Float64Array;
  readonly halfW: Float64Array;
  /** Position along the centreline (m, 0..lap length) and signed lateral offset from it (+ = right). */
  readonly s: Float64Array;
  readonly d: Float64Array;
  /** Velocity along / across the road (m/s). */
  readonly vAlong: Float64Array;
  readonly vLat: Float64Array;
  /** Half extents of the body's footprint along / across the road (the heading relative to the road applied). */
  readonly extA: Float64Array;
  readonly extL: Float64Array;
  readonly wrecked: Uint8Array;
  /** 1 = leader. Racers only (dummies 0). */
  readonly racePos: Int32Array;
  /** Track waypoint index (hint for the next `nearest`). */
  readonly index: Int32Array;

  constructor(capacity: number) {
    const f = (): Float64Array => new Float64Array(capacity);
    this.x = f();
    this.z = f();
    this.y = f();
    this.vx = f();
    this.vz = f();
    this.heading = f();
    this.halfL = f();
    this.halfW = f();
    this.s = f();
    this.d = f();
    this.vAlong = f();
    this.vLat = f();
    this.extA = f();
    this.extL = f();
    this.wrecked = new Uint8Array(capacity);
    this.racePos = new Int32Array(capacity);
    this.index = new Int32Array(capacity);
  }
}

/** Missiles the bots can see in flight (capacity of the scratch arrays). */
export const WORLD_MISSILES = 32;

/**
 * What every bot may know of the world besides the delayed car frames: the live cars (the missile lock query needs the
 * cars' real poses, as the game does), which pickup boxes are active (a box on the road shows whether it is there) and the
 * missiles in flight (position, direction, whom they home on). Scratch, refilled every tick by the session.
 */
export class WorldView {
  /** The session's cars (racers first, then dummies) and how many are racers. */
  cars: readonly Car[] = [];
  racers = 0;
  /** Per pickup box (the track's `pickupSpots` order): 1 = there. */
  pickupActive = new Uint8Array(0);
  missileCount = 0;
  readonly mx = new Float64Array(WORLD_MISSILES);
  readonly mz = new Float64Array(WORLD_MISSILES);
  /** Unit direction of flight (horizontal part). */
  readonly mdx = new Float64Array(WORLD_MISSILES);
  readonly mdz = new Float64Array(WORLD_MISSILES);
  /** Index (in `cars`) of the car the missile homes on, -1 = none. */
  readonly mTarget = new Int32Array(WORLD_MISSILES);
  /** Index (in `cars`) of the car that fired it. */
  readonly mOwner = new Int32Array(WORLD_MISSILES);
  /** Line-of-sight query (scenery and terrain between two cars), injected by the session: the gatling's own test. null = always clear. */
  los: ((a: Car, b: Car) => boolean) | null = null;

  beginMissiles(): void {
    this.missileCount = 0;
  }

  addMissile(x: number, z: number, dx: number, dz: number, target: number, owner: number): void {
    const k = this.missileCount;
    if (k >= WORLD_MISSILES) return;
    const l = Math.hypot(dx, dz) || 1;
    this.mx[k] = x;
    this.mz[k] = z;
    this.mdx[k] = dx / l;
    this.mdz[k] = dz / l;
    this.mTarget[k] = target;
    this.mOwner[k] = owner;
    this.missileCount = k + 1;
  }
}

export class Traffic {
  /** Live world facts besides the delayed frames (see WorldView). */
  readonly world = new WorldView();
  private readonly frames: TrafficFrame[];
  private head = -1; // slot of the newest frame
  private filled = 0;
  private readonly hints: Int32Array;
  readonly capacity: number;

  constructor(capacity: number, history = TRAFFIC_HISTORY) {
    this.capacity = capacity;
    this.frames = Array.from({ length: history }, () => new TrafficFrame(capacity));
    this.hints = new Int32Array(capacity).fill(-1);
  }

  /** Forgets every frame (a race restart or a teleport of everything). */
  clear(): void {
    this.head = -1;
    this.filled = 0;
    this.hints.fill(-1);
  }

  /**
   * Records this tick. `racers` = how many leading cars are racers (they get a race position from `progress`);
   * the cars after them are dummies.
   */
  capture(cars: readonly Car[], racers: number, track: TrackLayout, progress: (car: Car) => number): void {
    const n = Math.min(cars.length, this.capacity);
    this.head = (this.head + 1) % this.frames.length;
    if (this.filled < this.frames.length) this.filled++;
    const f = this.frames[this.head]!;
    f.count = n;
    const len = track.length;
    for (let i = 0; i < n; i++) {
      const c = cars[i]!;
      const p = c.position;
      const v = c.velocity;
      f.x[i] = p.x;
      f.y[i] = p.y;
      f.z[i] = p.z;
      f.vx[i] = v.x;
      f.vz[i] = v.z;
      f.heading[i] = c.heading;
      f.halfL[i] = c.spec.length / 2;
      f.halfW[i] = c.spec.width / 2;
      f.wrecked[i] = c.wrecked ? 1 : 0;
      const hint = this.hints[i]!;
      let near = track.nearest(p, hint < 0 ? undefined : hint);
      if (hint >= 0 && near.distance > 25) near = track.nearest(p);
      this.hints[i] = near.index;
      f.index[i] = near.index;
      f.s[i] = near.progress * len;
      f.d[i] = near.lateral;
      const h = near.heading;
      const sh = Math.sin(h);
      const ch = Math.cos(h);
      f.vAlong[i] = v.x * sh + v.z * ch;
      f.vLat[i] = v.x * ch - v.z * sh;
      // footprint of the body (a box at the angle `heading - road heading` to the road), as half extents along / across
      const rel = c.heading - h;
      const sr = Math.abs(Math.sin(rel));
      const cr = Math.abs(Math.cos(rel));
      f.extA[i] = cr * f.halfL[i]! + sr * f.halfW[i]!;
      f.extL[i] = sr * f.halfL[i]! + cr * f.halfW[i]!;
    }
    for (let i = 0; i < n; i++) {
      if (i >= racers) {
        f.racePos[i] = 0;
        continue;
      }
      const mine = progress(cars[i]!);
      let pos = 1;
      for (let j = 0; j < racers && j < n; j++) {
        if (j === i) continue;
        const o = progress(cars[j]!);
        if (o > mine || (o === mine && j < i)) pos++;
      }
      f.racePos[i] = pos;
    }
  }

  /** The frame recorded `ageTicks` ticks ago (clamped to the oldest kept); null before the first capture. */
  frameAt(ageTicks: number): TrafficFrame | null {
    if (this.filled === 0) return null;
    const a = Math.min(Math.max(0, ageTicks), this.filled - 1);
    const m = this.frames.length;
    return this.frames[(((this.head - a) % m) + m) % m]!;
  }

  /** Ticks actually available as delay (a bot asking for more gets this). */
  get available(): number {
    return Math.max(0, this.filled - 1);
  }
}
