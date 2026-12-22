// WorldHazards: the runtime of the v31 world hazards (docs/PLAN-v31-maps.md sections 1 and 3): scheduled events (trains,
// aircraft, a bascule bridge, a crane) and rockfall zones. One object per race session (null on maps without either).
//
// The STATE is pure (race/worldEventMath.ts, race/Rockfall.ts: a function of the world seed and the race tick); this class
// owns what the state needs a physics world for:
//   - one Havok body per moving part, motion type ANIMATED, its transform set from the pure state every tick BEFORE the
//     physics step (`prePhysics`), so cars collide with it normally and are pushed by it. Idle parts are parked below the map.
//   - after the step (`afterPhysics`): the lethal contact test (a car overlapping a lethal part above the lethal relative
//     speed, or a boulder in flight, is wrecked: `onHit`), the scan of phase changes for presentation, the rock bodies.
// Everything here runs the same on the authoritative sim, a client's prediction and its display (replica): only the tick
// differs. Nothing is stored per tick; the replica just reads the world seed and the snapshot's `rocks` list.
import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { PhysicsBody } from "@babylonjs/core/Physics/v2/physicsBody";
import { PhysicsMotionType } from "@babylonjs/core/Physics/v2/IPhysicsEnginePlugin";
import { PhysicsShapeBox, PhysicsShapeSphere } from "@babylonjs/core/Physics/v2/physicsShape";
import type { PhysicsShape } from "@babylonjs/core/Physics/v2/physicsShape";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { Scene } from "@babylonjs/core/scene";
import { TUNING } from "../config/tuning";
import type { BasculeEventSpec, CraneEventSpec, MapDefinition } from "../maps/types";
import { markRoadBody, markSolidGround } from "../track/RoadSurface";
import { wpIndexAt } from "../track/roadAnchor";
import type { TrackLayout } from "../track/TrackLayout";
import { CollisionGroup } from "../types";
import type { Car } from "../vehicle/Car";
import { ROCK_BUCKETS, RockfallSim, blastNearCliff, resolveRockZone, rockAt, rockScheduleProblem, rockSpeed, newRockState, sphereHitsCar } from "./Rockfall";
import type { FallPlan, NetRockEntry, RockState, RockZone } from "./Rockfall";
import {
  bodyCount,
  basculeAt,
  bodyDims,
  craneBlockedSlot,
  craneBlocksSlot,
  evalBodies,
  eventZoneAt,
  newBodyPose,
  obbOverlap,
  pitchedHalfHeight,
  resolveEvents,
  restingObstacles,
  scheduleProblem,
  deriveWorldSeed,
} from "./worldEventMath";
import type { BasculeState, BodyPose, ResolvedEvent, RestingObstacle } from "./worldEventMath";

const DT = (): number => TUNING.sim.fixedDt;
const PARK_Y = -300;
const PROP_MASK = CollisionGroup.CAR | CollisionGroup.PROJECTILE | CollisionGroup.PROP;

/** What happened this tick that the session reports (net events, effects, audio). Shared entries: read them at once. */
export interface WorldOutEvent {
  kind: "hit" | "rumble" | "land" | "break" | "trigger" | "warnStart";
  /** hit: the car index. */
  car: number;
  /** hit: 0 = a scheduled event, 1 = a boulder; the event / zone index. */
  src: 0 | 1;
  index: number;
  /** Credited car (hit by a blast-triggered boulder), -1 = nobody. */
  owner: number;
  x: number;
  y: number;
  z: number;
  /** land / break: the boulder's radius. */
  r: number;
}

interface PartBody {
  node: TransformNode;
  body: PhysicsBody;
  shape: PhysicsShape;
  parked: boolean;
}

interface RockSlot {
  part: PartBody;
  bucket: number;
  /** "fallKey#i" while in use. */
  key: string | null;
}

export interface WorldHazardsOptions {
  scene: Scene;
  track: TrackLayout;
  map: MapDefinition;
  worldSeed: number;
  /** false: no Havok bodies (a menu backdrop or a unit test of the maths). Default true. */
  colliders?: boolean;
}

export class WorldHazards {
  readonly events: ResolvedEvent[];
  readonly zones: RockZone[];
  readonly rocks: RockfallSim | null;
  readonly worldSeed: number;
  /** Debug (`forceEvent`): a cycle start (seconds) per event index, or null. */
  readonly forcedStart: (number | null)[];
  private readonly scene: Scene;
  private readonly eventBodies: PartBody[][] = [];
  private readonly rockSlots: RockSlot[][] = [];
  private readonly poses: BodyPose[][] = [];
  private readonly posesNext: BodyPose[][] = [];
  private readonly outEvents: WorldOutEvent[] = [];
  private outCount = 0;
  private readonly rockPhases = new Map<string, string>();
  private readonly rockSeenMask = new Map<string, number>();
  private readonly warned = new Set<string>();
  private readonly tmpState: RockState = newRockState();
  private readonly tmpQ = new Quaternion();
  private disposed = false;
  /** Scratch for `forced` lookups. */
  /** Set by the session: switches a conditional mandatory jump (`BasculeEventSpec.jump`): on while the bascule's leaves are not up. */
  onBasculeJump: ((id: string, on: boolean) => void) | null = null;
  /** Set by the session: a bascule with `closeEvent` is raised all the way (`up` true) or not, or a crane's container (`CraneEventSpec.closes`)
   *  lies on a slot (`up` true) or is lifted off it. Called on every change. */
  onBasculeUp: ((closeEvent: string, up: boolean) => void) | null = null;
  /** Crane lane closures: which route piece the container blocks while it lies on a slot (from the map's phases). */
  private readonly closeTable: { e: number; slot: number; piece: number; distance: number }[] = [];
  /** The slot each crane's container blocked at the last sync (-1 none, undefined not synced yet). */
  private readonly craneSlotOn: (number | undefined)[] = [];
  private readonly basculeJumpOn: (boolean | undefined)[] = [];
  private readonly basculeUpOn: (boolean | undefined)[] = [];
  private readonly basc: BasculeState = { angle: 0, state: "down", opening: "half", u: -1 };
  private readonly forcedFn =(i: number): number | null => this.forcedStart[i] ?? null;

  constructor(opts: WorldHazardsOptions) {
    this.scene = opts.scene;
    this.worldSeed = opts.worldSeed;
    const track = opts.track;
    const pieceOf = (id: string | undefined): number =>
      id === undefined || id === "main" ? 0 : (opts.map.branches?.findIndex((b) => b.id === id) ?? -1) + 1;
    const ctx = {
      locate: (d: number, lat: number, branch?: string) => {
        const piece = pieceOf(branch);
        const s = track.spotAt(d, lat, 0, piece);
        return { x: s.position.x, y: s.position.y, z: s.position.z, heading: s.heading, piece };
      },
      halfWidthAt: (d: number) => track.halfWidthAt(wpIndexAt(track, d)),
      groundAt: (x: number, z: number) => track.heightAt(x, z),
    };
    this.events = resolveEvents(opts.map.events ?? [], ctx);
    this.zones = (opts.map.rockfall ?? []).map((z, i) => resolveRockZone(z, i, ctx));
    this.forcedStart = this.events.map(() => null);
    // which route a crane's container closes while it lies on each slot: the phases triggered by the event's `closes` ids
    this.events.forEach((re, e) => {
      const closes = (re.spec as CraneEventSpec).closes;
      if (re.kind !== "crane" || !closes) return;
      for (let k = 0; k < 2; k++)
        for (const ph of opts.map.phases ?? [])
          if (ph.trigger.kind === "event" && ph.trigger.id === closes[k])
            for (const c of ph.changes) if (c.kind === "branch" && c.closed) this.closeTable.push({ e, slot: k, piece: pieceOf(c.branch), distance: re.crossings[k]?.distance ?? 0 });
    });
    this.rocks = this.zones.length > 0 ? new RockfallSim(this.zones, opts.worldSeed) : null;
    for (const re of this.events) {
      const bad = scheduleProblem(re);
      if (bad) throw new Error(`map ${opts.map.id}: ${bad}`);
      const n = bodyCount(re);
      this.poses.push(Array.from({ length: n }, newBodyPose));
      this.posesNext.push(Array.from({ length: n }, newBodyPose));
    }
    for (const z of this.zones) {
      const bad = rockScheduleProblem(z);
      if (bad) throw new Error(`map ${opts.map.id}: ${bad}`);
    }
    if (opts.colliders !== false) {
      this.events.forEach((re) => this.eventBodies.push(this.buildEventBodies(re)));
      this.zones.forEach((z) => this.rockSlots.push(this.buildRockSlots(z)));
    }
  }

  /** Whether the map has anything to simulate. */
  static wanted(map: MapDefinition): boolean {
    return (map.events?.length ?? 0) > 0 || (map.rockfall?.length ?? 0) > 0;
  }

  /** The world seed of a race that has none sent: derived from the session's rng seed. */
  static seedFor(rngSeed: number): number {
    return deriveWorldSeed(rngSeed);
  }

  // ------------------------------------------------------------------------------------------------ bodies

  private makePart(name: string, shape: PhysicsShape, deck: boolean): PartBody {
    const node = new TransformNode(name, this.scene);
    node.rotationQuaternion = Quaternion.Identity();
    node.position.set(0, PARK_Y, 0);
    const body = new PhysicsBody(node, PhysicsMotionType.ANIMATED, false, this.scene);
    shape.material = { friction: deck ? 0.8 : 0.4, restitution: 0 };
    shape.filterMembershipMask = deck ? CollisionGroup.GROUND | CollisionGroup.SOLID : CollisionGroup.WALL;
    shape.filterCollideMask = PROP_MASK;
    body.shape = shape;
    body.disablePreStep = false;
    if (deck) {
      markRoadBody(body);
      markSolidGround(body);
    }
    return { node, body, shape, parked: true };
  }

  private buildEventBodies(re: ResolvedEvent): PartBody[] {
    const out: PartBody[] = [];
    for (let i = 0; i < bodyCount(re); i++) {
      const d = bodyDims(re, i);
      const shape = new PhysicsShapeBox(Vector3.Zero(), Quaternion.Identity(), new Vector3(d.hx * 2, d.hy * 2, d.hz * 2), this.scene);
      out.push(this.makePart(`world.${re.id}.${i}`, shape, re.kind === "bascule"));
    }
    return out;
  }

  private buildRockSlots(z: RockZone): RockSlot[] {
    const slots: RockSlot[] = [];
    const per = z.count * 2;
    for (let b = 0; b < ROCK_BUCKETS; b++) {
      const r = z.sizeLo + ((z.sizeHi - z.sizeLo) * b) / Math.max(1, ROCK_BUCKETS - 1);
      for (let k = 0; k < per; k++) {
        const shape = new PhysicsShapeSphere(Vector3.Zero(), r, this.scene);
        slots.push({ part: this.makePart(`world.${z.id}.rock${b}.${k}`, shape, false), bucket: b, key: null });
      }
    }
    return slots;
  }

  private place(p: PartBody, x: number, y: number, z: number, yaw: number, pitch: number): void {
    p.node.position.set(x, y, z);
    Quaternion.RotationYawPitchRollToRef(yaw, pitch, 0, this.tmpQ);
    p.node.rotationQuaternion!.copyFrom(this.tmpQ);
    p.parked = false;
  }

  private park(p: PartBody): void {
    if (p.parked) return;
    p.node.position.set(0, PARK_Y, 0);
    p.parked = true;
  }

  // ------------------------------------------------------------------------------------------------ tick

  /** Seconds of race time of `tick`. */
  static timeOf(tick: number): number {
    return tick * DT();
  }

  /** Before the physics step of `tick`: every part's transform from the pure state. */
  prePhysics(tick: number): void {
    if (this.disposed) return;
    const t = tick * DT();
    this.rocks?.update(tick);
    for (let e = 0; e < this.events.length; e++) {
      const bodies = this.eventBodies[e];
      if (!bodies) continue;
      const re = this.events[e]!;
      const poses = this.poses[e]!;
      const on = evalBodies(re, this.worldSeed, t, this.forcedStart[e] ?? null, poses);
      if (re.kind === "bascule") this.basculeSyncOne(e, re, t);
      else if (re.kind === "crane") this.craneSyncOne(e, re, t);
      for (let i = 0; i < bodies.length; i++) {
        if (!on) this.park(bodies[i]!);
        else {
          const p = poses[i]!;
          this.place(bodies[i]!, p.x, p.y, p.z, p.yaw, p.pitch);
        }
      }
    }
    if (this.rocks) this.placeRocks(tick);
  }

  /** The bascule's switches (its conditional jump, its road-closing phase) from its pure state at `t`; called on every change only. */
  private basculeSyncOne(e: number, re: ResolvedEvent, t: number): void {
    const spec = re.spec as BasculeEventSpec;
    if (!spec.jump && !spec.closeEvent) return;
    const state = basculeAt(re, this.worldSeed, t, this.forcedStart[e] ?? null, this.basc).state;
    if (spec.jump && this.onBasculeJump) {
      // a bridge that only ever half-opens has its jump (and its `whileJump` kicker) on while the leaves are raised, off while down
      const open = spec.opens === "half" ? state === "half" : state !== "up";
      if (this.basculeJumpOn[e] !== open) {
        this.basculeJumpOn[e] = open;
        this.onBasculeJump(spec.jump, open);
      }
    }
    if (spec.closeEvent && this.onBasculeUp) {
      const up = state === "up";
      if (this.basculeUpOn[e] !== up) {
        this.basculeUpOn[e] = up;
        this.onBasculeUp(spec.closeEvent, up);
      }
    }
  }

  /** A crane's lane-closing phases from its pure state at `t`: the phase of the slot the container blocks is fired, the one it left released. */
  private craneSyncOne(e: number, re: ResolvedEvent, t: number): void {
    const closes = (re.spec as CraneEventSpec).closes;
    if (!closes || !this.onBasculeUp) return;
    const now = craneBlockedSlot(re, this.worldSeed, t, this.forcedStart[e] ?? null);
    const was = this.craneSlotOn[e];
    if (was === now) return;
    this.craneSlotOn[e] = now;
    if (was !== undefined && was >= 0) this.onBasculeUp(closes[was]!, false);
    if (now >= 0) this.onBasculeUp(closes[now]!, true);
  }

  /**
   * Will route `piece` (0 = the main road) be closed by a crane's container when a bot gets to the crane lane `aheadS` seconds after
   * `tick`? True when the container blocks a slot of that piece at any moment within `padS` of then (the table is built from the
   * crane's `closes` phases). The bots' route choice reads it (ai/routes.ts); the phase state itself is only "now". `from` / `to`: only the
   * cranes whose slot lies in that lap range count (the main road is one route of every fork: each fork asks about its own crane).
   */
  routeClosedAt(piece: number, tick: number, aheadS: number, padS: number, from = -Infinity, to = Infinity): boolean {
    const t = tick * DT() + aheadS;
    for (const c of this.closeTable) {
      if (c.piece !== piece || c.distance < from || c.distance > to) continue;
      if (craneBlocksSlot(this.events[c.e]!, this.worldSeed, t, this.forcedStart[c.e] ?? null, c.slot, padS)) return true;
    }
    return false;
  }

  /** Whether any crane closes routes (the bots only ask then). */
  get hasRouteClosures(): boolean {
    return this.closeTable.length > 0;
  }

  /** Brings the bascule switches up to date for `tick` (a replica's display path, where `prePhysics` does not run). */
  basculeSync(tick: number): void {
    const t = tick * DT();
    for (let e = 0; e < this.events.length; e++) {
      const re = this.events[e]!;
      if (re.kind === "bascule") this.basculeSyncOne(e, re, t);
      else if (re.kind === "crane") this.craneSyncOne(e, re, t);
    }
  }

  private placeRocks(tick: number): void {
    const rock = this.rocks!;
    const t = tick * DT();
    const used = new Set<string>();
    for (const f of rock.falls) {
      const u = t - f.startS;
      const slots = this.rockSlots[f.zone];
      if (!slots) continue;
      for (let i = 0; i < f.boulders.length; i++) {
        const b = f.boulders[i]!;
        const st = rockAt(b, u, (f.mask & (1 << i)) !== 0, this.tmpState);
        if (st.phase !== "flight" && st.phase !== "rest") continue;
        const key = `${f.key}#${i}`;
        used.add(key);
        let slot = slots.find((s) => s.key === key);
        if (!slot) slot = slots.find((s) => s.key === null && s.bucket === b.bucket);
        if (!slot) continue; // the pool is full (cannot happen with <= 2 live falls per zone)
        slot.key = key;
        this.place(slot.part, st.x, st.y, st.z, 0, 0);
      }
    }
    for (const slots of this.rockSlots)
      for (const s of slots)
        if (s.key !== null && !used.has(s.key)) {
          s.key = null;
          this.park(s.part);
        }
  }

  /**
   * After the physics step of `tick`: lethal contacts (`onHit`), phase scans for presentation. `cars` = every car; the
   * authoritative sim passes `hit = true`, a display-only replica / a prediction passes false (it scans for presentation only).
   */
  afterPhysics(tick: number, cars: readonly Car[], authoritative: boolean, onHit: ((car: Car, ev: WorldOutEvent) => void) | null): void {
    if (this.disposed) return;
    if (authoritative) {
      this.lethalEvents(tick, cars, onHit);
      this.lethalRocks(tick, cars, onHit);
    }
  }

  private lethalEvents(tick: number, cars: readonly Car[], onHit: ((car: Car, ev: WorldOutEvent) => void) | null): void {
    if (this.events.length === 0 || !onHit) return;
    const W = TUNING.world;
    const dt = DT();
    const t = tick * dt;
    for (let e = 0; e < this.events.length; e++) {
      const re = this.events[e]!;
      const a = this.poses[e]!;
      const b = this.posesNext[e]!;
      const forced = this.forcedStart[e] ?? null;
      // the poses `prePhysics` set for this tick are still in `a` when it ran this tick; recompute so a replica / test order never matters
      if (!evalBodies(re, this.worldSeed, t, forced, a)) continue;
      if (!evalBodies(re, this.worldSeed, t + dt, forced, b)) continue;
      for (let k = 0; k < a.length; k++) {
        const p = a[k]!;
        if (!p.lethal) continue;
        const q = b[k]!;
        const vx = (q.x - p.x) / dt;
        const vy = (q.y - p.y) / dt;
        const vz = (q.z - p.z) / dt;
        const reach = Math.hypot(p.hx, p.hz) + 6;
        const hyEff = pitchedHalfHeight(p);
        for (const car of cars) {
          if (car.wrecked || car.isProtected) continue;
          const cx = car.position.x;
          const cz = car.position.z;
          if (Math.abs(cx - p.x) > reach || Math.abs(cz - p.z) > reach) continue;
          const halfH = Math.max(0.45, car.spec.height / 2) + 0.35;
          if (Math.abs(p.y - car.position.y) > hyEff + halfH) continue;
          const pad = W.hitContactPadM;
          if (!obbOverlap(cx, cz, car.heading, car.spec.width / 2 + pad, car.spec.length / 2 + pad, p.x, p.z, p.yaw, p.hx, p.hz)) continue;
          const rvx = car.velocity.x - vx;
          const rvy = car.velocity.y - vy;
          const rvz = car.velocity.z - vz;
          if (Math.hypot(rvx, rvy, rvz) < W.lethalSpeedMs) continue;
          this.push("hit", car.index, 0, e, -1, cx, car.position.y, cz, 0);
          onHit(car, this.outEvents[this.outCount - 1]!);
        }
      }
    }
  }

  private lethalRocks(tick: number, cars: readonly Car[], onHit: ((car: Car, ev: WorldOutEvent) => void) | null): void {
    const rock = this.rocks;
    if (!rock || !onHit) return;
    const t = tick * DT();
    const pad = TUNING.world.rockfall.hitPadM;
    for (const f of rock.falls) {
      const u = t - f.startS;
      for (let i = 0; i < f.boulders.length; i++) {
        if ((f.mask & (1 << i)) !== 0) continue;
        const b = f.boulders[i]!;
        if (u < b.tLeave || u >= b.tLand) continue;
        const st = rockAt(b, u, false, this.tmpState);
        if (rockSpeed(b, u - b.tLeave) < TUNING.world.lethalSpeedMs) continue;
        for (const car of cars) {
          if (car.wrecked || car.isProtected) continue;
          if (!sphereHitsCar(st.x, st.y, st.z, b.r + pad, car.position.x, car.position.y, car.position.z, car.heading, car.spec.width / 2, car.spec.length / 2, Math.max(0.45, car.spec.height / 2) + 0.3)) continue;
          this.push("hit", car.index, 1, f.zone, f.owner, st.x, st.y, st.z, b.r);
          onHit(car, this.outEvents[this.outCount - 1]!);
        }
      }
    }
  }

  /**
   * Presentation scan at (fractional) `tick`: the rumble start, boulder landings and shattering, a warning that starts.
   * Runs on every session that shows the world (offline, server for audio-less nothing, replica per snapshot).
   */
  scan(tick: number): void {
    if (this.disposed || !this.rocks) return;
    const t = tick * DT();
    for (const f of this.rocks.falls) {
      const u = t - f.startS;
      const rk = `${f.key}!`;
      if (u >= 0 && !this.warned.has(rk)) {
        this.warned.add(rk);
        const z = this.zones[f.zone]!;
        const b0 = f.boulders[0]!;
        this.push("rumble", -1, 1, f.zone, f.owner, b0.x0, b0.y0, b0.z0, z.rumbleS);
      }
      const seen = this.rockSeenMask.get(f.key) ?? 0;
      for (let i = 0; i < f.boulders.length; i++) {
        const b = f.boulders[i]!;
        const k = `${f.key}#${i}`;
        const shattered = (f.mask & (1 << i)) !== 0;
        if (shattered && (seen & (1 << i)) === 0) {
          this.push("break", -1, 1, f.zone, f.owner, b.x1, b.y1, b.z1, b.r);
        }
        const st = rockAt(b, u, shattered, this.tmpState);
        const was = this.rockPhases.get(k);
        if (st.phase !== was) {
          this.rockPhases.set(k, st.phase);
          if (st.phase === "rest" && (was === "flight" || was === "pending")) this.push("land", -1, 1, f.zone, f.owner, b.x1, b.y1, b.z1, b.r);
        }
      }
      this.rockSeenMask.set(f.key, f.mask);
    }
    if (this.rockPhases.size > 400) {
      const live = new Set<string>();
      for (const f of this.rocks.falls) for (let i = 0; i < f.boulders.length; i++) live.add(`${f.key}#${i}`);
      for (const k of this.rockPhases.keys()) if (!live.has(k)) this.rockPhases.delete(k);
      if (this.warned.size > 200) this.warned.clear();
    }
  }

  private push(kind: WorldOutEvent["kind"], car: number, src: 0 | 1, index: number, owner: number, x: number, y: number, z: number, r: number): void {
    let e = this.outEvents[this.outCount];
    if (!e) {
      e = { kind, car, src, index, owner, x, y, z, r };
      this.outEvents[this.outCount] = e;
    } else {
      e.kind = kind;
      e.car = car;
      e.src = src;
      e.index = index;
      e.owner = owner;
      e.x = x;
      e.y = y;
      e.z = z;
      e.r = r;
    }
    this.outCount++;
  }

  /** Takes the events since the last call (shared entries: read them at once). */
  drain(out: WorldOutEvent[]): void {
    out.length = 0;
    for (let i = 0; i < this.outCount; i++) out.push(this.outEvents[i]!);
    this.outCount = 0;
  }

  // ------------------------------------------------------------------------------------------------ weapons

  /** A blast: starts a `triggerByBlast` fall near its cliff and damages resting boulders around it. Returns the new fall. */
  blast(x: number, y: number, z: number, radius: number, hp: number, owner: number, tick: number): FallPlan | null {
    const rock = this.rocks;
    if (!rock) return null;
    this.damageRocksAround(x, y, z, radius, hp, tick);
    const f = rock.blast(x, y, z, tick, owner);
    if (f) this.push("trigger", -1, 1, f.zone, owner, x, y, z, 0);
    return f;
  }

  /** A bullet ended at (x, y, z): damages a resting boulder it struck. */
  bullet(x: number, y: number, z: number, hp: number, tick: number): void {
    this.damageRocksAround(x, y, z, 0.6, hp, tick);
  }

  private damageRocksAround(x: number, y: number, z: number, radius: number, hp: number, tick: number): void {
    const rock = this.rocks;
    if (!rock) return;
    const t = tick * DT();
    for (const f of rock.falls) {
      const u = t - f.startS;
      for (let i = 0; i < f.boulders.length; i++) {
        const b = f.boulders[i]!;
        if ((f.mask & (1 << i)) !== 0 || u < b.tLand || u >= b.tRestEnd) continue;
        const d = Math.hypot(x - b.x1, y - b.y1, z - b.z1) - b.r;
        if (d > radius) continue;
        const k = radius > 0.8 ? Math.max(0.25, 1 - Math.max(0, d) / radius) : 1;
        rock.damage(f, i, hp * k, tick);
      }
    }
  }

  /** Is a blast at this spot near a triggerable cliff (a bot may fire at it)? */
  cliffNear(x: number, y: number, z: number, radius: number): boolean {
    for (const zone of this.zones) if (zone.triggerByBlast && blastNearCliff(zone, x, y, z, radius)) return true;
    return false;
  }

  // ------------------------------------------------------------------------------------------------ queries

  /** The tick-time of a crossing query. */
  forcedOf(): (i: number) => number | null {
    return this.forcedFn;
  }

  /** (x, z) is on or near a crossing that is warning / occupied / just cleared (or will warn within `leadS`), or beside a container / boulder at rest. */
  zoneAt(x: number, z: number, pad: number, tick: number, leadS: number): boolean {
    const t = tick * DT();
    if (this.events.length > 0 && eventZoneAt(this.events, this.worldSeed, t, this.forcedFn, x, z, pad, leadS)) return true;
    const rock = this.rocks;
    if (rock) {
      for (const f of rock.falls) {
        const u = t - f.startS;
        for (let i = 0; i < f.boulders.length; i++) {
          if ((f.mask & (1 << i)) !== 0) continue;
          const b = f.boulders[i]!;
          if (u >= b.tRestEnd + 0.1) continue;
          // the landing point is dangerous from the rumble on, the resting boulder until it is gone
          const r = b.r + 2.5 + pad;
          const dx = x - b.x1;
          const dz = z - b.z1;
          if (dx * dx + dz * dz <= r * r) return true;
        }
      }
    }
    return false;
  }

  private readonly restScratch: RestingObstacle[] = [];

  /** The static obstacles the bots must steer round at `tick`: resting containers (rect) and landed boulders (disc). */
  obstacles(tick: number, fn: (kind: "box" | "disc", id: number, x: number, y: number, z: number, yaw: number, hx: number, hz: number) => void): void {
    const t = tick * DT();
    if (this.events.length > 0) {
      restingObstacles(this.events, this.worldSeed, t, this.forcedFn, this.restScratch);
      for (const o of this.restScratch) fn("box", 3_000_000 + o.id, o.x, o.y, o.z, o.yaw, o.hx, o.hz);
    }
    const rock = this.rocks;
    if (rock) {
      for (const f of rock.falls) {
        const u = t - f.startS;
        for (let i = 0; i < f.boulders.length; i++) {
          const id = 3_100_000 + (f.zone * 4096 + (f.startTick % 4096)) * 16 + i;
          if ((f.mask & (1 << i)) !== 0) continue;
          const b = f.boulders[i]!;
          // from the rumble on the landing point is a hazard (hard while the boulder lies, soft before: the bots read both as an obstacle)
          if (u >= b.tRestEnd) continue;
          fn("disc", id, b.x1, b.y1, b.z1, 0, b.r + TUNING.world.ai.obstacleHalfPadM, b.r + TUNING.world.ai.obstacleHalfPadM);
        }
      }
    }
  }

  /** Debug: starts event `id` now (its next cycle begins in 0.2 s). Returns false for an unknown id. */
  force(id: string, tick: number): boolean {
    const t = tick * DT();
    const e = this.events.findIndex((re) => re.id === id);
    if (e >= 0) {
      this.forcedStart[e] = t + 0.2;
      return true;
    }
    const z = this.zones.findIndex((zz) => zz.id === id);
    if (z >= 0 && this.rocks) return this.rocks.force(z, tick + 12) !== null;
    return false;
  }

  /** Replica / restart: the server's rocks list. */
  setRocks(list: readonly NetRockEntry[]): void {
    this.rocks?.setAll(list);
  }

  netRocks(): NetRockEntry[] {
    return this.rocks ? this.rocks.net() : [];
  }

  /** Offline restart. */
  reset(): void {
    this.rocks?.clear();
    this.forcedStart.fill(null);
    this.rockPhases.clear();
    this.rockSeenMask.clear();
    this.warned.clear();
    this.craneSlotOn.length = 0;
    this.outCount = 0;
    for (const slots of this.rockSlots)
      for (const s of slots) {
        s.key = null;
        this.park(s.part);
      }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const kill = (p: PartBody): void => {
      p.body.dispose();
      p.shape.dispose();
      p.node.dispose();
    };
    for (const list of this.eventBodies) for (const p of list) kill(p);
    for (const slots of this.rockSlots) for (const s of slots) kill(s.part);
    this.eventBodies.length = 0;
    this.rockSlots.length = 0;
  }
}
