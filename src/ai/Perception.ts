// Bot perception of other cars. One `Traffic` per session: every tick it records a compact frame of every car (racers and
// parked dummies) in track coordinates, in preallocated typed arrays (one `nearest` per car per tick, shared by all bots).
// A bot never reads the newest frame: it reads the frame `reactionMs` old (a ring of the last frames is the delay line,
// shared because all bots see the same world) and extrapolates it forward by its age at constant velocity, as a person
// does. Its own car is never delayed. Pure and DOM-free: no clock, no RNG.
import type { TrackLayout } from "../track/TrackLayout";
import type { Car } from "../vehicle/Car";
import type { Concealment } from "../weapons/concealment";
import type { TetherSystem } from "../race/Tethers";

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
  /** 1 = spawn-protected (v28): bots do not ram a protected car. */
  readonly protect: Uint8Array;
  /** 1 = leader. Racers only (dummies 0). */
  readonly racePos: Int32Array;
  /** Track waypoint index (hint for the next `nearest`). */
  readonly index: Int32Array;
  /** The route piece the car stands on (0 = the main road, a branch's piece on a branch): `s` / `d` are that road's (ai/forks.ts). */
  readonly piece: Uint8Array;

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
    this.protect = new Uint8Array(capacity);
    this.racePos = new Int32Array(capacity);
    this.index = new Int32Array(capacity);
    this.piece = new Uint8Array(capacity);
  }
}

/** Missiles the bots can see in flight (capacity of the scratch arrays). */
export const WORLD_MISSILES = 32;
/** Skyhammers the bots can see in flight. */
export const WORLD_SKY = 8;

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
  /** Per repair kit (the track's `repairKitSpots` order): 1 = there. */
  repairActive = new Uint8Array(0);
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
  /** How much bigger than the standard weave the dodge against this projectile is (1 = a missile; a Chain shot's span is wide). */
  readonly mWeave = new Float32Array(WORLD_MISSILES);
  /** Line-of-sight query (scenery and terrain between two cars), injected by the session: the gatling's own test. null = always clear. */
  los: ((a: Car, b: Car) => boolean) | null = null;
  /** The smoke clouds (weapons/concealment.ts): what the bots' locks and their view of other cars read. null = none. */
  smoke: Concealment | null = null;
  /** The tether pool (race/Tethers.ts): the Grapple's anchor search and "is a harpoon on me" for the bots. null = none. */
  tethers: TetherSystem | null = null;

  /** Skyhammers in flight (v26): the car each one is aimed at (index in `cars`, -1 = the lock is gone) and its phase (0 climb, 1 cruise, 2 dive). */
  skyCount = 0;
  /** Per racer (index in `cars`): 1 = still racing (not finished, not retired): the Skyhammer's target pick. */
  racerLive: Uint8Array = new Uint8Array(0);
  readonly skyTarget = new Int32Array(WORLD_SKY);
  readonly skyPhase = new Uint8Array(WORLD_SKY);

  beginMissiles(): void {
    this.missileCount = 0;
    this.skyCount = 0;
  }

  addSky(target: number, phase: number): void {
    const k = this.skyCount;
    if (k >= WORLD_SKY) return;
    this.skyTarget[k] = target;
    this.skyPhase[k] = phase;
    this.skyCount = k + 1;
  }

  /** Is a Skyhammer aimed at car `index`? (the bots' Flares / Smoke trigger; the missile's cruise leaves time to answer) */
  skyOn(index: number): boolean {
    for (let k = 0; k < this.skyCount; k++) if (this.skyTarget[k] === index) return true;
    return false;
  }

  // ---- road hazards (oil, spikes, mines, barriers), refilled every tick; in track coordinates like the car frames
  hazardCount = 0;
  readonly hId = new Int32Array(WORLD_HAZARDS);
  readonly hKind = new Uint8Array(WORLD_HAZARDS);
  readonly hOwner = new Int32Array(WORLD_HAZARDS);
  readonly hx = new Float64Array(WORLD_HAZARDS);
  readonly hz = new Float64Array(WORLD_HAZARDS);
  readonly hy = new Float64Array(WORLD_HAZARDS);
  /** Position along the centreline (m) and signed lateral offset (+ = right), like TrafficFrame.s / d. */
  readonly hs = new Float64Array(WORLD_HAZARDS);
  readonly hd = new Float64Array(WORLD_HAZARDS);
  /** Velocity along / across the road (m/s; 0 for the static ones). */
  readonly hvA = new Float64Array(WORLD_HAZARDS);
  readonly hvL = new Float64Array(WORLD_HAZARDS);
  /** Half extents of the footprint along / across the road. */
  readonly hExtA = new Float64Array(WORLD_HAZARDS);
  readonly hExtL = new Float64Array(WORLD_HAZARDS);
  /** World yaw and half size along / across that heading. */
  readonly hYaw = new Float64Array(WORLD_HAZARDS);
  readonly hHalfAlong = new Float64Array(WORLD_HAZARDS);
  readonly hHalfAcross = new Float64Array(WORLD_HAZARDS);
  readonly hAge = new Float64Array(WORLD_HAZARDS);
  /** The route piece each hazard lies on (0 = the main road): a bot on another piece does not see it (its track frame is another road's). */
  readonly hPiece = new Uint8Array(WORLD_HAZARDS);
  /** Static hazards do not move: their track coordinates are computed once (by id). */
  private readonly hazardCache = new Map<number, { s: number; d: number; extA: number; extL: number; piece: number }>();
  private readonly hazardSeen = new Set<number>();

  beginHazards(): void {
    this.hazardCount = 0;
    this.hazardSeen.clear();
  }

  /** Adds one hazard, mapped onto the track (`track.nearest` once for a static one, every tick for a moving barrier). */
  addHazard(h: HazardInput, track: TrackLayout): void {
    const k = this.hazardCount;
    if (k >= WORLD_HAZARDS) return;
    const moving = h.kind === HZ_BARRIER || h.kind === HZ_SKY;
    let c = moving ? undefined : this.hazardCache.get(h.id);
    let heading = 0;
    if (!c) {
      const near = track.nearest({ x: h.x, y: h.y, z: h.z } as never);
      heading = near.heading;
      const rel = h.yaw - heading;
      const sr = Math.abs(Math.sin(rel));
      const cr = Math.abs(Math.cos(rel));
      c = {
        s: near.progress * track.length,
        d: near.lateral,
        extA: cr * h.halfAlong + sr * h.halfAcross,
        extL: sr * h.halfAlong + cr * h.halfAcross,
        piece: near.piece ?? 0,
      };
      if (!moving) this.hazardCache.set(h.id, c);
    }
    this.hazardSeen.add(h.id);
    this.hId[k] = h.id;
    this.hKind[k] = h.kind;
    this.hOwner[k] = h.owner;
    this.hx[k] = h.x;
    this.hz[k] = h.z;
    this.hy[k] = h.y;
    this.hs[k] = c.s;
    this.hd[k] = c.d;
    this.hExtA[k] = c.extA;
    this.hExtL[k] = c.extL;
    this.hYaw[k] = h.yaw;
    this.hHalfAlong[k] = h.halfAlong;
    this.hHalfAcross[k] = h.halfAcross;
    this.hAge[k] = h.age;
    this.hPiece[k] = c.piece;
    if (moving) {
      const sh = Math.sin(heading);
      const ch = Math.cos(heading);
      this.hvA[k] = h.vx * sh + h.vz * ch;
      this.hvL[k] = h.vx * ch - h.vz * sh;
    } else {
      this.hvA[k] = 0;
      this.hvL[k] = 0;
    }
    this.hazardCount = k + 1;
  }

  /** Drops the cached track coordinates of hazards that are gone. */
  endHazards(): void {
    if (this.hazardCache.size <= this.hazardSeen.size) return;
    for (const id of this.hazardCache.keys()) if (!this.hazardSeen.has(id)) this.hazardCache.delete(id);
  }

  /** Forgets everything about hazards (a race restart). */
  clearHazards(): void {
    this.hazardCount = 0;
    this.hazardCache.clear();
  }

  addMissile(x: number, z: number, dx: number, dz: number, target: number, owner: number, weaveMul = 1): void {
    const k = this.missileCount;
    if (k >= WORLD_MISSILES) return;
    const l = Math.hypot(dx, dz) || 1;
    this.mx[k] = x;
    this.mz[k] = z;
    this.mdx[k] = dx / l;
    this.mdz[k] = dz / l;
    this.mTarget[k] = target;
    this.mOwner[k] = owner;
    this.mWeave[k] = weaveMul;
    this.missileCount = k + 1;
  }
}

/** What the bots can see lying on the road (capacity of the scratch arrays). */
export const WORLD_HAZARDS = 40;

/** Hazard kinds in WorldView.hKind. */
export const HZ_OIL = 0;
export const HZ_SPIKES = 1;
export const HZ_MINE = 2;
export const HZ_BARRIER = 3;
/** A live hole in the ice (race/IceHoles.ts): deadly, so a hard obstacle like a barrier. Ids are offset (HOLE_HAZARD_ID) so they never meet a hazard id. */
export const HZ_HOLE = 4;
export const HOLE_HAZARD_ID = 1_000_000;
/** The reticle of a Skyhammer in its dive (v26): a short-lived soft hazard for the bystanders (expert only); `owner` is the car it falls on, never the shooter. Moving: re-mapped every tick. */
export const HZ_SKY = 5;
export const SKY_HAZARD_ID = 2_000_000;

/** One hazard as the session hands it to `WorldView.addHazard` (world frame; the footprint is a rectangle in its own frame). */
export interface HazardInput {
  id: number;
  kind: number;
  /** Car index of the dropper (-1 = none). */
  owner: number;
  x: number;
  y: number;
  z: number;
  /** Heading of the footprint's along axis (rad). */
  yaw: number;
  /** Footprint half extents along the heading and across it (a disc: radius, radius). */
  halfAlong: number;
  halfAcross: number;
  /** Velocity (m/s, the barrier when pushed). */
  vx: number;
  vz: number;
  /** Seconds since the drop. */
  age: number;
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
   * Records this tick. `racers` = how many leading cars are racers (they get a race position from `progress`, or from
   * `place` where there is no course: an arena's place by score, shared by level racers); the cars after them are dummies.
   */
  capture(
    cars: readonly Car[],
    racers: number,
    track: TrackLayout,
    progress: (car: Car) => number,
    place?: (racer: number) => number,
  ): void {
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
      f.protect[i] = c.isProtected ? 1 : 0;
      const hint = this.hints[i]!;
      let near = track.nearest(p, hint < 0 ? undefined : hint);
      if (hint >= 0 && near.distance > 25) near = track.nearest(p);
      this.hints[i] = near.index;
      f.index[i] = near.index;
      f.piece[i] = near.piece ?? 0;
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
      if (place) {
        f.racePos[i] = place(i);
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
