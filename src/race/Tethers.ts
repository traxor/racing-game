// TetherSystem (docs/PLAN-v23-tether-shadow.md, shared system A): the session's pool of tethers, their per-tick forces, break
// rules and line-of-sight rays. The pure maths is weapons/tether.ts; this class reads the cars and writes impulses at the
// cable ends. DOM-free (the headless sim and the server run it); the cable visuals are effects/TetherFx.ts.
//
// TICK ORDER: `step(dt)` runs after every `car.update` (the wheel / drift / boost forces) and before `stepPhysics`, in the
// authoritative `RaceSession.tick` (for all cars) and in `RaceSession.stepPredicted` (for the predicted cars only,
// `step(dt, predictedCars)`). The impulses it applies are `force * dt` at the attach points, like the raycast wheels.
//
// ONLINE (WP5, what the client must replicate): the tether list is server state (ends, rest length, kind, limits). A
// predicted step applies the same forces from that state and advances the reel (`rest`), but never breaks, ages or checks
// line of sight a tether (the server decides); a replay from a server state must first put the tether state of that tick
// back (`restore` below with the snapshot's rest) because the reel is state, not a function of the tick. Releases that come
// from the car side (reset / respawn / teleport) also run inside predicted steps: replay code sets them from the snapshot.
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { PhysicsRaycastResult } from "@babylonjs/core/Physics/physicsRaycastResult";
import type { Scene } from "@babylonjs/core/scene";
import { TUNING } from "../config/tuning";
import type { TrackLayout } from "../track/TrackLayout";
import { CollisionGroup, GROUND_QUERY } from "../types";
import type { Car } from "../vehicle/Car";
import {
  breakCause,
  clutchForce,
  clutchRest,
  endSlipDeg,
  evalTether,
  newAnchorHit,
  newTether,
  newTetherEval,
  pickAnchor,
  defaultAnchorSearch,
  reelRest,
} from "../weapons/tether";
import type { AnchorHit, AnchorSearch, Tether, TetherBreakCause, TetherEnd, TetherKind } from "../weapons/tether";

/** What an item gives `attach*`: everything has a default from `TUNING.weapons.tether`. */
export interface TetherOpts {
  kind?: TetherKind;
  /** Car index credited for the cable's effects. */
  owner?: number;
  /** Attach point of the first / second car end in CAR space (x right, y up from the root, z forward). Defaults: the
   *  first end hooks the front bumper, the second the rear bumper (a tow). Ignored for a world end. */
  localA?: { x: number; y: number; z: number };
  localB?: { x: number; y: number; z: number };
  /** Rest length, m (default: the cable's current length: a taut line with no tension). */
  restM?: number;
  minLenM?: number;
  maxLenM?: number;
  /** m/s the rest length shrinks (a winch). */
  reelMps?: number;
  stiffnessNpm?: number;
  dampingNs?: number;
  maxForceN?: number;
  breakN?: number;
  /** Slipping clutch: the rope pays out above this pull (0 / undefined = no clutch). */
  slipN?: number;
  /** 0 turns the slip rule off. */
  breakSlipDeg?: number;
  ttlS?: number;
  /** Check line of sight (default: true when an end is a world point). */
  los?: boolean;
}

export type TetherEventType = "attach" | "break";

/** A tether event for the presentation (clank, snap) and later the net events. Pooled: read it inside `drainEvents`. */
export interface TetherEvent {
  type: TetherEventType;
  id: number;
  kind: TetherKind;
  owner: number;
  cause: TetherBreakCause | null;
  /** Where it happened (the hook for "attach", the middle of the cable for "break"). */
  x: number;
  y: number;
  z: number;
  /** The cars at the ends (-1 = a world end). */
  carA: number;
  carB: number;
}

const EVENT_CAP = 32;

/** One tether of a replicated list (the decoded wire form, net/tetherNet.ts). `broken`: it ended less than `snapHoldS` ago (`cause`);
 *  the numbers of a broken one are not sent (zeros). */
export interface ReplicaTether {
  id: number;
  kind: TetherKind;
  owner: number;
  a: TetherEnd;
  b: TetherEnd;
  rest: number;
  age: number;
  ttl: number;
  broken: boolean;
  cause: TetherBreakCause | null;
  minLen: number;
  maxLen: number;
  reelSpeed: number;
  stiffness: number;
  damping: number;
  maxForceN: number;
  breakN: number;
  /** Slipping clutch pull (0 = none; absent from an older server's list). */
  slipN: number;
}

interface RayEngine {
  raycastToRef(from: Vector3, to: Vector3, result: PhysicsRaycastResult, query?: { collideWith?: number }): void;
}

export interface TetherHost {
  readonly scene: Scene;
  readonly track: TrackLayout;
  readonly cars: readonly Car[];
}

export class TetherSystem {
  /** The pool: `TUNING.weapons.tether.cap` records, never reallocated. Visuals read it by index. */
  readonly slots: readonly Tether[];
  private readonly events: TetherEvent[] = [];
  private eventCount = 0;
  private nextId = 1;
  private tick = 0;

  private readonly ev = newTetherEval();
  private readonly pa = new Vector3();
  private readonly pb = new Vector3();
  private readonly va = new Vector3();
  private readonly vb = new Vector3();
  private readonly com = new Vector3();
  private readonly rel = new Vector3();
  private readonly w = new Vector3();
  private readonly imp = new Vector3();
  private readonly ray = new PhysicsRaycastResult();
  private readonly rayTo = new Vector3();
  private readonly hit = newAnchorHit();
  private readonly skip: number[] = [0, 0, 0, 0];
  private readonly search: AnchorSearch = defaultAnchorSearch();

  constructor(private readonly host: TetherHost) {
    const n = TUNING.weapons.tether.cap;
    const slots: Tether[] = [];
    for (let i = 0; i < n; i++) slots.push(newTether());
    this.slots = slots;
    for (let i = 0; i < EVENT_CAP; i++)
      this.events.push({
        type: "attach",
        id: 0,
        kind: "harpoon",
        owner: -1,
        cause: null,
        x: 0,
        y: 0,
        z: 0,
        carA: -1,
        carB: -1,
      });
  }

  // ------------------------------------------------------------------ attach / release

  /** Ties a car to another car. Returns the tether id, or -1 (pool full / bad index). */
  attachCars(carA: number, carB: number, opts: TetherOpts = {}): number {
    const cars = this.host.cars;
    if (carA === carB || !cars[carA] || !cars[carB]) return -1;
    if (cars[carB]!.isProtected) return -1; // spawn protection (v28): no rope attaches to the protected car
    const T = TUNING.weapons.tether;
    const la = opts.localA ?? { x: 0, y: T.attachHeightM, z: T.attachFrontM };
    const lb = opts.localB ?? { x: 0, y: T.attachHeightM, z: -T.attachFrontM };
    return this.start(
      { car: carA, x: la.x, y: la.y, z: la.z },
      { car: carB, x: lb.x, y: lb.y, z: lb.z },
      opts,
      "harpoon",
    );
  }

  /** Ties a car to a fixed world point. */
  attachAnchor(car: number, at: { x: number; y: number; z: number }, opts: TetherOpts = {}): number {
    if (!this.host.cars[car]) return -1;
    const T = TUNING.weapons.tether;
    const la = opts.localA ?? { x: 0, y: T.attachHeightM, z: T.attachFrontM };
    return this.start({ car, x: la.x, y: la.y, z: la.z }, { car: -1, x: at.x, y: at.y, z: at.z }, opts, "anchor");
  }

  private start(a: TetherEnd, b: TetherEnd, o: TetherOpts, defKind: TetherKind): number {
    let t: Tether | null = null;
    for (const s of this.slots)
      if (s.state === "free") {
        t = s;
        break;
      }
    if (!t) return -1;
    const T = TUNING.weapons.tether;
    t.id = this.nextId++;
    t.state = "live";
    t.cause = null;
    t.kind = o.kind ?? defKind;
    t.owner = o.owner ?? (a.car >= 0 ? a.car : -1);
    copyEnd(t.a, a);
    copyEnd(t.b, b);
    this.endWorld(t.a, this.pa, this.va);
    this.endWorld(t.b, this.pb, this.vb);
    const len = Vector3.Distance(this.pa, this.pb);
    t.minLen = o.minLenM ?? 0;
    t.maxLen = o.maxLenM ?? Math.max(len, 200);
    t.rest = Math.max(t.minLen, Math.min(t.maxLen, o.restM ?? len));
    t.reelSpeed = o.reelMps ?? 0;
    t.stiffness = o.stiffnessNpm ?? T.stiffnessNpm;
    t.damping = o.dampingNs ?? T.dampingNs;
    t.maxForceN = o.maxForceN ?? T.maxForceN;
    t.breakN = o.breakN ?? T.breakN;
    t.slipN = o.slipN ?? 0;
    t.breakSlipDeg = o.breakSlipDeg ?? T.breakSlipDeg;
    t.ttl = o.ttlS ?? T.ttlS;
    t.age = 0;
    t.slipT = 0;
    t.los = o.los ?? (a.car < 0 || b.car < 0);
    t.tension = 0;
    t.length = len;
    t.wa.x = this.pa.x;
    t.wa.y = this.pa.y;
    t.wa.z = this.pa.z;
    t.wb.x = this.pb.x;
    t.wb.y = this.pb.y;
    t.wb.z = this.pb.z;
    t.brokenAge = 0;
    this.pushEvent("attach", t, null, a.car >= 0 ? this.pa : this.pb);
    return t.id;
  }

  /** Ends tether `id` (no-op for a free / broken / unknown id). Returns whether it was live. */
  release(id: number, cause: TetherBreakCause = "manual"): boolean {
    for (const t of this.slots) if (t.id === id && t.state === "live") return this.breakIt(t, cause);
    return false;
  }

  /** Ends every live tether with an end on `car` (reset, respawn, teleport, wreck). Returns how many. */
  releaseCar(car: number, cause: TetherBreakCause): number {
    let n = 0;
    for (const t of this.slots)
      if (t.state === "live" && (t.a.car === car || t.b.car === car)) n += this.breakIt(t, cause) ? 1 : 0;
    return n;
  }

  /** Ends every live tether. */
  releaseAll(cause: TetherBreakCause = "manual"): void {
    for (const t of this.slots) if (t.state === "live") this.breakIt(t, cause);
  }

  /** Frees every slot at once (session reset / dispose: no snap whip, no events). */
  clear(): void {
    for (const t of this.slots) {
      t.state = "free";
      t.id = -1;
      t.cause = null;
    }
    this.eventCount = 0;
  }

  private breakIt(t: Tether, cause: TetherBreakCause): boolean {
    if (t.state !== "live") return false;
    t.state = "broken";
    t.cause = cause;
    t.brokenAge = 0;
    t.tension = 0;
    this.pushEvent("break", t, cause, null);
    return true;
  }

  // ------------------------------------------------------------------ queries

  /** The record of live or snapping tether `id`, or null. Do not keep it: slots are reused. */
  get(id: number): Tether | null {
    for (const t of this.slots) if (t.id === id && t.state !== "free") return t;
    return null;
  }

  /** Fills `out` with the LIVE tethers that have an end on `car`; returns how many (no allocation). */
  forCar(car: number, out: Tether[]): number {
    out.length = 0;
    for (const t of this.slots) if (t.state === "live" && (t.a.car === car || t.b.car === car)) out.push(t);
    return out.length;
  }

  /** Number of live tethers. */
  get liveCount(): number {
    let n = 0;
    for (const t of this.slots) if (t.state === "live") n++;
    return n;
  }

  /** Strongest pull on `car` right now as 0..1 of the cap (the tension whine of the view car). */
  tensionOf(car: number): number {
    let m = 0;
    for (const t of this.slots) {
      if (t.state !== "live" || (t.a.car !== car && t.b.car !== car)) continue;
      const k = t.tension / Math.max(1, t.maxForceN);
      if (k > m) m = k;
    }
    return m;
  }

  /** Drains the presentation events of the ticks since the last drain: `fn` is called per event (the object is reused). */
  drainEvents(fn: (e: Readonly<TetherEvent>) => void): void {
    const n = this.eventCount;
    this.eventCount = 0;
    for (let i = 0; i < n; i++) fn(this.events[i]!);
  }

  private pushEvent(type: TetherEventType, t: Tether, cause: TetherBreakCause | null, at: Vector3 | null): void {
    if (this.eventCount >= EVENT_CAP) return;
    const e = this.events[this.eventCount++]!;
    e.type = type;
    e.id = t.id;
    e.kind = t.kind;
    e.owner = t.owner;
    e.cause = cause;
    e.carA = t.a.car;
    e.carB = t.b.car;
    if (at) {
      e.x = at.x;
      e.y = at.y;
      e.z = at.z;
    } else {
      e.x = (t.wa.x + t.wb.x) / 2;
      e.y = (t.wa.y + t.wb.y) / 2;
      e.z = (t.wa.z + t.wb.z) / 2;
    }
  }

  // ------------------------------------------------------------------ anchors

  /**
   * The solid obstacle (tree, rock, log, building) a car would hook: nearest first with a penalty off the nose, inside
   * [minRange, range] of the surface and the cone around the nose, with a clear ray (the first four blocked candidates are
   * skipped). `search` overrides the defaults (`TUNING.weapons.tether.anchor*`). Returns the reused `AnchorHit` or null. The
   * hit's (x, y, z) is the world anchor point on the obstacle's surface.
   */
  findAnchor(car: number, search?: Partial<AnchorSearch>): AnchorHit | null {
    const c = this.host.cars[car];
    if (!c) return null;
    const s = this.search;
    Object.assign(s, defaultAnchorSearch(), search);
    const T = TUNING.weapons.tether;
    // aim along the car's horizontal nose
    let fx = c.forward.x;
    let fz = c.forward.z;
    const fl = Math.hypot(fx, fz);
    if (fl < 1e-6) return null;
    fx /= fl;
    fz /= fl;
    this.endWorldLocal(c, 0, T.attachHeightM, T.attachFrontM, this.pa);
    const obstacles = this.host.track.obstacles;
    let skipped = 0;
    for (let tries = 0; tries < this.skip.length; tries++) {
      if (!pickAnchor(obstacles, c.position.x, c.position.y, c.position.z, fx, fz, s, this.skip, skipped, this.hit))
        return null;
      if (this.clearBetween(this.pa, this.hit.x, this.hit.y, this.hit.z)) return this.hit;
      this.skip[skipped++] = this.hit.index;
    }
    return null;
  }

  /** True when no terrain / obstacle / wall lies between `from` and (x, y, z) (the ray stops `losEndGapM` short of it,
   *  where the anchor sits on the obstacle's own surface). Headless-safe: no physics engine means clear. */
  private clearBetween(from: Vector3, x: number, y: number, z: number): boolean {
    const pe = this.host.scene.getPhysicsEngine() as unknown as RayEngine | null;
    if (!pe || typeof pe.raycastToRef !== "function") return true;
    const gap = TUNING.weapons.tether.losEndGapM;
    const dx = x - from.x;
    const dy = y - from.y;
    const dz = z - from.z;
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (d <= gap + 0.05) return true;
    const k = (d - gap) / d;
    this.rayTo.set(from.x + dx * k, from.y + dy * k, from.z + dz * k);
    this.ray.reset(from, this.rayTo);
    pe.raycastToRef(from, this.rayTo, this.ray, { collideWith: CollisionGroup.WALL | GROUND_QUERY });
    return !this.ray.hasHit;
  }

  // ------------------------------------------------------------------ the step

  /**
   * One tick of every live tether: reel, break rules, line of sight, then the pull on both ends. `predicted` = the cars a
   * client predicts (`RaceSession.stepPredicted`): only they get impulses and nothing breaks, ages or is ray-checked. Null =
   * the authoritative tick (every car).
   */
  step(dt: number, predicted: readonly Car[] | null = null): void {
    const T = TUNING.weapons.tether;
    const auth = predicted === null;
    if (auth) this.tick++;
    const cars = this.host.cars;
    for (const t of this.slots) {
      if (t.state === "free") continue;
      if (t.state === "broken") {
        if (auth) {
          t.brokenAge += dt;
          if (t.brokenAge >= T.snapHoldS) {
            t.state = "free";
            t.id = -1;
          }
        }
        continue;
      }
      const ca = t.a.car >= 0 ? cars[t.a.car] : null;
      const cb = t.b.car >= 0 ? cars[t.b.car] : null;
      if ((t.a.car >= 0 && !ca) || (t.b.car >= 0 && !cb)) {
        if (auth) this.breakIt(t, "reset");
        continue;
      }
      if (ca?.wrecked || cb?.wrecked) {
        if (auth) this.breakIt(t, "wreck");
        continue;
      }
      this.endWorld(t.a, this.pa, this.va);
      this.endWorld(t.b, this.pb, this.vb);
      t.wa.x = this.pa.x;
      t.wa.y = this.pa.y;
      t.wa.z = this.pa.z;
      t.wb.x = this.pb.x;
      t.wb.y = this.pb.y;
      t.wb.z = this.pb.z;
      const ev = this.ev;
      // reel first (it only needs the length), then the forces with the new rest length
      if (t.reelSpeed > 0) {
        const len = Vector3.Distance(this.pa, this.pb);
        t.rest = reelRest(t, len, dt);
      }
      evalTether(
        t,
        this.pa.x,
        this.pa.y,
        this.pa.z,
        this.va.x,
        this.va.y,
        this.va.z,
        this.pb.x,
        this.pb.y,
        this.pb.z,
        this.vb.x,
        this.vb.y,
        this.vb.z,
        ev,
      );
      if (t.slipN > 0 && ev.raw > t.slipN) {
        // slipping clutch: pay the rope out so the pull holds at slipN (state change, also in predicted steps)
        const nr = clutchRest(t, ev.len, ev.rate);
        if (nr > t.rest) {
          t.rest = nr;
          const stretch = ev.len - nr;
          ev.raw = stretch > 0 ? t.stiffness * stretch + t.damping * Math.max(0, ev.rate) : 0;
        }
        // out of rope (maxLen reached) and still over the clutch: the line lets go cleanly
        if (auth && ev.raw > t.slipN * 1.001 && t.rest >= t.maxLen) {
          this.breakIt(t, "tension");
          continue;
        }
        // the damper alone can be over the clutch (a very fast target): the pull is held at slipN
        ev.raw = clutchForce(t.slipN, ev.raw);
        ev.force = ev.raw > t.maxForceN ? t.maxForceN : ev.raw;
      }
      t.length = ev.len;
      if (auth) {
        const cause = breakCause(
          t,
          ev.raw,
          ca ? endSlipDeg(ca.slipAngle, ca.forwardSpeed, ca.lateralSpeed, T.slipMinSpeed) : 0,
          cb ? endSlipDeg(cb.slipAngle, cb.forwardSpeed, cb.lateralSpeed, T.slipMinSpeed) : 0,
          dt,
        );
        if (cause) {
          this.breakIt(t, cause);
          continue;
        }
        t.age += dt;
        if (t.los && (this.tick + t.id) % T.losEveryTicks === 0) {
          // from the car end's hook to the world end (or car to car: from a to b)
          const from = t.a.car >= 0 ? this.pa : this.pb;
          const to = t.a.car >= 0 ? this.pb : this.pa;
          if (!this.clearBetween(from, to.x, to.y, to.z)) {
            this.breakIt(t, "los");
            continue;
          }
        }
      }
      t.tension = ev.force;
      if (ev.force <= 0) continue;
      const k = ev.force * dt;
      if (ca && (auth || predicted!.includes(ca))) this.push(ca, this.pa, ev.dx * k, ev.dy * k, ev.dz * k);
      if (cb && (auth || predicted!.includes(cb))) this.push(cb, this.pb, -ev.dx * k, -ev.dy * k, -ev.dz * k);
    }
  }

  private push(car: Car, at: Vector3, ix: number, iy: number, iz: number): void {
    this.imp.set(ix, iy, iz);
    car.body.applyImpulse(this.imp, at);
  }

  /** World position of a car-space point of `car` (the cached sim pose) into `out`. */
  private endWorldLocal(car: Car, lx: number, ly: number, lz: number, out: Vector3): void {
    out.set(
      car.position.x + car.right.x * lx + car.up.x * ly + car.forward.x * lz,
      car.position.y + car.right.y * lx + car.up.y * ly + car.forward.y * lz,
      car.position.z + car.right.z * lx + car.up.z * ly + car.forward.z * lz,
    );
  }

  /** World position and velocity of an end: a world point is fixed; a car point moves with the body (v + w x r about the
   *  centre of mass). */
  private endWorld(e: TetherEnd, pos: Vector3, vel: Vector3): void {
    if (e.car < 0) {
      pos.set(e.x, e.y, e.z);
      vel.set(0, 0, 0);
      return;
    }
    const car = this.host.cars[e.car]!;
    this.endWorldLocal(car, e.x, e.y, e.z, pos);
    const w = this.w;
    car.body.getAngularVelocityToRef(w);
    this.com.copyFrom(car.position).addInPlace(this.rel.copyFrom(car.up).scaleInPlace(car.spec.centerOfMassY));
    this.rel.copyFrom(pos).subtractInPlace(this.com);
    // w x r
    vel.set(
      car.velocity.x + (w.y * this.rel.z - w.z * this.rel.y),
      car.velocity.y + (w.z * this.rel.x - w.x * this.rel.z),
      car.velocity.z + (w.x * this.rel.y - w.y * this.rel.x),
    );
  }

  // ------------------------------------------------------------------ online replica (v23 WP5)

  /**
   * Online client: mirrors the server's tether list (`list` = the snapshot's, decoded). The server decides what exists and what
   * broke; this pool never breaks a tether on its own except through the car-side releases that run inside a predicted step (a
   * reset / respawn of a predicted car), which the next snapshot confirms. Per tether id:
   *   - live here, absent or broken in the list: it ends (cause of the list, else "manual"), the whip plays from the last ends;
   *   - in the list as live, not here: it is created with every number of the wire form;
   *   - in both, `restore` true: its rest length and age are put back to the server's (a replay starts from that state); false:
   *     the predicted rest length (the reel) is kept, it is the better estimate of the present;
   *   - broken here (a predicted release) but live in the list: stays broken (the server has not seen the release yet) unless
   *     `restore` is true, which revives it (a replay re-runs the release).
   * `watch` = the car indexes whose tethers matter to the caller (the predicted cars). Returns true when a tether with an end on
   * one of them appeared, ended or was revived (a prediction that ran without it must replay).
   */
  applyReplica(list: readonly ReplicaTether[], restore: boolean, watch: readonly number[] = []): boolean {
    let touched = false;
    const watches = (a: number, b: number): boolean => watch.includes(a) || watch.includes(b);
    for (const t of this.slots) {
      if (t.state !== "live") continue;
      const n = listFind(list, t.id);
      if (n && !n.broken) continue;
      t.state = "broken";
      t.cause = n?.cause ?? "manual";
      t.brokenAge = 0;
      t.tension = 0;
      if (watches(t.a.car, t.b.car)) touched = true;
    }
    for (const n of list) {
      if (n.broken) continue;
      let t = this.get(n.id);
      if (t && t.state === "broken") {
        if (!restore) continue;
        t.state = "live";
        t.cause = null;
        t.brokenAge = 0;
        if (watches(t.a.car, t.b.car)) touched = true;
      } else if (!t) {
        const cars = this.host.cars;
        if ((n.a.car >= 0 && !cars[n.a.car]) || (n.b.car >= 0 && !cars[n.b.car])) continue; // a car this replica does not have
        for (const s of this.slots)
          if (s.state === "free") {
            t = s;
            break;
          }
        if (!t) continue; // the pool is full: a cable more than the server's cap cannot be
        t.id = n.id;
        t.state = "live";
        t.cause = null;
        t.kind = n.kind;
        t.owner = n.owner;
        copyEnd(t.a, n.a);
        copyEnd(t.b, n.b);
        t.minLen = n.minLen;
        t.maxLen = n.maxLen;
        t.reelSpeed = n.reelSpeed;
        t.stiffness = n.stiffness;
        t.damping = n.damping;
        t.maxForceN = n.maxForceN;
        t.breakN = n.breakN;
        t.slipN = n.slipN;
        t.breakSlipDeg = 0; // the server breaks cables
        t.ttl = n.ttl;
        t.slipT = 0;
        t.los = false;
        t.tension = 0;
        t.length = 0;
        t.brokenAge = 0;
        this.endWorld(t.a, this.pa, this.va);
        this.endWorld(t.b, this.pb, this.vb);
        t.wa.x = this.pa.x;
        t.wa.y = this.pa.y;
        t.wa.z = this.pa.z;
        t.wb.x = this.pb.x;
        t.wb.y = this.pb.y;
        t.wb.z = this.pb.z;
        t.rest = n.rest;
        t.age = n.age;
        if (watches(t.a.car, t.b.car)) touched = true;
        continue;
      }
      if (restore) {
        t.rest = Math.max(t.minLen, Math.min(t.maxLen, n.rest));
        t.age = n.age;
      }
    }
    return touched;
  }

  /**
   * Online client, once per frame outside a predicted step: ages the snapped cables (they leave the pool after `snapHoldS`) and
   * refreshes what the visuals and the audio read of every live one (the end positions, the length and the tension at the cars'
   * current poses). No forces: a replica's cars are moved by their snapshots, the own car's pull is applied in `step(dt, predicted)`.
   */
  stepReplica(dt: number): void {
    const T = TUNING.weapons.tether;
    const cars = this.host.cars;
    for (const t of this.slots) {
      if (t.state === "free") continue;
      if (t.state === "broken") {
        t.brokenAge += dt;
        if (t.brokenAge >= T.snapHoldS) {
          t.state = "free";
          t.id = -1;
        }
        continue;
      }
      if ((t.a.car >= 0 && !cars[t.a.car]) || (t.b.car >= 0 && !cars[t.b.car])) continue;
      this.endWorld(t.a, this.pa, this.va);
      this.endWorld(t.b, this.pb, this.vb);
      t.wa.x = this.pa.x;
      t.wa.y = this.pa.y;
      t.wa.z = this.pa.z;
      t.wb.x = this.pb.x;
      t.wb.y = this.pb.y;
      t.wb.z = this.pb.z;
      const ev = this.ev;
      evalTether(
        t,
        this.pa.x,
        this.pa.y,
        this.pa.z,
        this.va.x,
        this.va.y,
        this.va.z,
        this.pb.x,
        this.pb.y,
        this.pb.z,
        this.vb.x,
        this.vb.y,
        this.vb.z,
        ev,
      );
      t.length = ev.len;
      t.tension = ev.force;
    }
  }

  /** Online client: the cars at the far end of every live tether that has an end on `car` (the cars the own car is tied to). */
  tetheredWith(car: number, out: number[]): number {
    out.length = 0;
    for (const t of this.slots) {
      if (t.state !== "live") continue;
      if (t.a.car === car && t.b.car >= 0) out.push(t.b.car);
      else if (t.b.car === car && t.a.car >= 0) out.push(t.a.car);
    }
    return out.length;
  }

  /** Online replica / replay: puts one tether's state back (the snapshot's rest length and age). */
  restore(id: number, rest: number, age: number): void {
    const t = this.get(id);
    if (!t || t.state !== "live") return;
    t.rest = Math.max(t.minLen, Math.min(t.maxLen, rest));
    t.age = age;
  }
}

function copyEnd(to: TetherEnd, from: TetherEnd): void {
  to.car = from.car;
  to.x = from.x;
  to.y = from.y;
  to.z = from.z;
}

function listFind(list: readonly ReplicaTether[], id: number): ReplicaTether | null {
  for (const n of list) if (n.id === id) return n;
  return null;
}
