// DebugApi: builds the debug/verification API (contract in src/types.ts) for one RaceSession.
// The session hands over a DebugHost with the few internals the API needs.
import { sharedInputDevice } from "../input/InputDevice";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { TUNING } from "../config/tuning";
import type { BoostPad } from "../pickups/BoostPad";
import type { PickupBox } from "../pickups/PickupBox";
import type { RepairKit } from "../pickups/RepairKit";
import type { TrackLayout } from "../track/TrackLayout";
import { placementHeight } from "../track/roadLevel";
import type { BotDebug } from "../ai/types";
import type { RaceResult } from "../app/AppState";
import type { RacerDamageStats } from "./DamageLedger";
import type {
  CarSnapshot,
  DamageNumberTestSpec,
  DebugApi,
  DebugSnapshot,
  InputState,
  ItemId,
  RacePhase,
  RacerControl,
  RacerSnapshot,
  ResetOptions,
  Spot,
  WorldEventDebug,
} from "../types";
import type { Car } from "../vehicle/Car";
import type { TetherSystem } from "./Tethers";
import type { JumpState } from "./Jumps";
import { cloneLoadout } from "../weapons/loadout";
import { partIndex, partsRecord } from "../vehicle/Damage";
import { BODY_ZONES, bodyZoneIndex } from "../vehicle/bodyDamage";
import type { BodyZone } from "../vehicle/bodyDamage";
import type { DamagePart } from "../vehicle/Damage";

export interface DebugHost {
  readonly mapId: string;
  readonly track: TrackLayout;
  readonly cars: readonly Car[];
  /** Damage stats per racer (copies of the ledger rows). */
  damageStats(): RacerDamageStats[];
  /** Shows a floating damage number (HUD only; no-op headless). */
  damageNumberTest(spec: DamageNumberTestSpec): void;
  /** The kill feed (DebugApi.killFeed) and a fake line (DebugApi.killFeedTest). */
  killFeed(): ReturnType<DebugApi["killFeed"]>;
  killFeedTest(victim: number, killer: number, cause: string): void;
  replayState(): ReturnType<DebugApi["replayState"]>;
  rumble(): unknown;
  /** Body damage update counts and costs (RaceSession.bodyDamageStats). */
  bodyDamageStats(reset: boolean): ReturnType<DebugApi["bodyDamageStats"]>;
  /** Racer cars in grid order (a prefix of `cars`). */
  readonly racers: readonly Car[];
  /** Mounts a fresh `item` on a car in its slot (replacing what was there), with the pickup cue; null clears the whole loadout. */
  grantItem(car: Car, item: ItemId | null): void;
  /** Drops a smoke cloud at ground (x, z) of radius r (null = the burst's); returns the live volume count. */
  smokeAt(x: number, z: number, r: number | null): number;
  readonly headless: boolean;
  readonly engineName: string;
  readonly pickups: readonly PickupBox[];
  readonly boostPads: readonly BoostPad[];
  readonly repairKits: readonly RepairKit[];
  time(): number;
  tickCount(): number;
  weaponCount(): number;
  /** Per-racer race state (racer index = grid order). */
  racerInfo(racer: number): {
    control: RacerControl;
    lap: number;
    nextCheckpoint: number;
    position: number;
    finished: boolean;
    ai?: BotDebug;
  };
  checkpointCount(): number;
  /** Racer 0's gate warnings. */
  missedCheckpoint(): boolean;
  wrongWay(): boolean;
  /** One fixed sim step. */
  step(): void;
  setInputOverride(input: Partial<InputState> | null): void;
  /** Autopilot override for racer `racer` (any control). */
  setRacerAutopilot(racer: number, on: boolean, targetSpeedKmh: number): void;
  pushInput(racer: number, tick: number, input: Partial<InputState>): void;
  setRacerInput(racer: number, input: Partial<InputState> | null): void;
  pressUseItem(racer: number, button: "primary" | "secondary" | "front"): void;
  setRealtime(on: boolean): void;
  /** Car index: racers first, then dummies. */
  teleportCar(car: number, spot: Spot, speedMs: number, keepRaceState: boolean): void;
  reset(opts?: ResetOptions): void;
  phase(): RacePhase;
  countdown(): number;
  raceTime(): number;
  totalLaps(): number;
  result(): RaceResult | null;
  racerTimes(racer: number): { lapTimes: number[]; finishTime: number | null };
  setViewCar(racer: number | null): boolean;
  viewCars(): { own: number; view: number };
  spectate(on: boolean | "auto"): boolean;
  spectateCycle(dir: 1 | -1): boolean;
  /** Debug (v31 WP5): overrides the rain intensity (0..1) in the sim and the render, null = the map's own; returns the intensity now. */
  setRain(intensity: number | null): number;
  spectateState(): { active: boolean; target: number | null; candidates: number[] };
  forceEvent(id: string): boolean;
  worldEvents(): WorldEventDebug[];
  coursePhases(): ReturnType<DebugApi["coursePhases"]>;
  firePhase(id: string): string[];
  jumps(): JumpState[];
  setJumpEnabled(id: string, on: boolean): boolean;
  forceZones(): { id: string; level: number; strength: number; look: string }[];
  setForceLevel(id: string, level: number): boolean;
  /** The session's tether pool (debug `tether` / `untether`). */
  readonly tethers: TetherSystem;
}

/** The 10 body levels as a record by zone name (snapshot field `bodyDamage`). */
function bodyRecord(levels: readonly number[]): Record<BodyZone, number> {
  const out = {} as Record<BodyZone, number>;
  for (let i = 0; i < BODY_ZONES.length; i++) out[BODY_ZONES[i]!] = levels[i] ?? 0;
  return out;
}

function carSnapshot(c: Car): CarSnapshot {
  return {
    name: c.name,
    pos: [c.position.x, c.position.y, c.position.z],
    speedKmh: c.speedKmh,
    gear: c.gear,
    rpm: c.rpm,
    forwardSpeed: c.forwardSpeed,
    lateralSpeed: c.lateralSpeed,
    heading: c.heading,
    yawRate: c.yawRate,
    slipAngle: c.slipAngle,
    driftPhase: c.driftPhase,
    upY: c.up.y,
    wheelsGrounded: c.wheelsGrounded,
    stuckHint: c.stuckHint,
    wheelsOffRoad: c.wheelsOffRoad,
    offRoad: c.offRoad,
    boosting: c.boosting,
    drifting: c.drifting,
    heldItem: c.loadout.roof ? c.loadout.roof.id : null,
    loadout: cloneLoadout(c.loadout),
    hitCount: c.hitCount,
    health: c.health,
    wrecked: c.wrecked,
    damage: partsRecord(c.damage),
    bodyDamage: bodyRecord(c.bodyLevels),
    topSpeedKmh: c.topSpeedKmh,
    waterDepth: c.waterDepth,
    iceState: c.iceState,
    wreckCause: c.wreckCause,
    carClass: c.spec.classId,
    maxHealth: c.spec.damage.maxHealth,
    effectiveHp: Math.round((c.spec.damage.maxHealth / c.spec.damage.armor) * 10) / 10,
  };
}

const xyz = (v: Vector3): [number, number, number] => [v.x, v.y, v.z];

export function createDebugApi(host: DebugHost): DebugApi {
  const snapshot = (): DebugSnapshot => {
    const racers: RacerSnapshot[] = host.racers.map((c, i) => ({ ...carSnapshot(c), ...host.racerInfo(i) }));
    const p0 = host.racers[0]!;
    const n = host.track.nearest(p0.position);
    return {
      mapId: host.mapId,
      time: host.time(),
      tick: host.tickCount(),
      player: carSnapshot(p0),
      racers,
      damage: host.damageStats(),
      dummies: host.cars.filter((c) => c.role === "dummy").map(carSnapshot),
      weapons: host.weaponCount(),
      pickups: host.pickups.map((p) => ({ pos: xyz(p.position), active: p.active })),
      repairKits: host.repairKits.map((k) => ({ pos: xyz(k.position), active: k.active })),
      boostPads: host.boostPads.map((b) => ({ pos: xyz(b.spot.position), heading: b.spot.heading })),
      lap: host.racerInfo(0).lap,
      progress: n.progress, // 0..1 round the track (DebugSnapshot contract), not cumulative laps
      offCentre: n.distance,
      engine: host.engineName,
      headless: host.headless,
      phase: host.phase(),
      countdown: host.countdown(),
      raceTime: host.raceTime(),
      totalLaps: host.totalLaps(),
      nextCheckpoint: host.racerInfo(0).nextCheckpoint,
      checkpointCount: host.checkpointCount(),
      missedCheckpoint: host.missedCheckpoint(),
      wrongWay: host.wrongWay(),
    };
  };

  const car = (i: number): Car => {
    const c = host.cars[i];
    if (!c) throw new Error(`No car ${i} (${host.cars.length} cars)`);
    return c;
  };
  const setCarDamage = (i: number, part: DamagePart | "all", pct: number): void => {
    const idx = part === "all" ? -1 : partIndex(part);
    if (part !== "all" && idx < 0) throw new Error(`No damage part ${part}`);
    car(i).setDamage(idx, pct);
  };
  const teleportCar: DebugApi["teleportCar"] = (i, x, z, heading, speedMs = 0, keepRaceState = false) => {
    car(i);
    // the road level that runs along `heading` (at a crossover: the street under the deck when facing along it)
    const y = placementHeight(host.track, x, z, heading);
    host.teleportCar(i, { position: new Vector3(x, y, z), heading }, speedMs, keepRaceState);
  };

  return {
    snapshot,
    advance: (seconds) => {
      const n = Math.round(seconds / TUNING.sim.fixedDt);
      for (let i = 0; i < n; i++) host.step();
      return snapshot();
    },
    setInput: (input) => host.setInputOverride(input),
    setAutopilot: (on, targetSpeedKmh) =>
      host.setRacerAutopilot(0, on, targetSpeedKmh ?? TUNING.autopilot.targetSpeedKmh),
    teleport: (x, z, heading, speedMs = 0, keepRaceState = false) =>
      teleportCar(0, x, z, heading, speedMs, keepRaceState),
    setInputDevice: (device, style) => sharedInputDevice().force(device, style),
    track: () => host.track,
    setHealth: (hp) => car(0).setHealth(hp),
    setDamage: (part, pct) => setCarDamage(0, part, pct),
    pushInput: (racer, tick, input) => {
      if (racer < 0 || racer >= host.racers.length) throw new Error(`No racer ${racer}`);
      host.pushInput(racer, tick, input);
    },
    setRacerInput: (racer, input) => {
      if (racer < 0 || racer >= host.racers.length) throw new Error(`No racer ${racer}`);
      host.setRacerInput(racer, input);
    },
    pressUseItem: (racer, button = "primary") => {
      if (racer < 0 || racer >= host.racers.length) throw new Error(`No racer ${racer}`);
      host.pressUseItem(racer, button);
    },
    setRacerAutopilot: (racer, on, targetSpeedKmh) => {
      if (racer < 0 || racer >= host.racers.length) throw new Error(`No racer ${racer}`);
      host.setRacerAutopilot(racer, on, targetSpeedKmh ?? TUNING.autopilot.targetSpeedKmh);
    },
    teleportCar,
    setCarHealth: (i, hp) => car(i).setHealth(hp),
    setCarDamage: (i, part, pct) => setCarDamage(i, part, pct),
    setBodyDamage: (zone, level, i = 0) => {
      const idx = typeof zone === "number" ? zone : bodyZoneIndex(zone);
      if (idx < 0 || idx >= BODY_ZONES.length) throw new Error(`No body zone ${String(zone)}`);
      car(i).setBodyLevel(idx, level);
    },
    damageDemo: (level = 4, i = 0) => {
      for (let z = 0; z < BODY_ZONES.length; z++) car(i).setBodyLevel(z, level);
    },
    bodyDamageStats: (reset = false) => host.bodyDamageStats(reset),
    applyImpactAt: (i, angleDeg, hp) => car(i).applyImpactAt(angleDeg, hp),
    missileHit: (i, fromAngleDeg = 180) => {
      const c = car(i);
      const M = TUNING.missile;
      const a = (fromAngleDeg * Math.PI) / 180;
      // unit vector on the ground plane from the car centre towards the burst (car frame: 0 = front, 90 = right)
      const toBurst = c.forward.scale(Math.cos(a)).addInPlace(c.right.scale(Math.sin(a)));
      toBurst.y = 0;
      toBurst.normalize();
      const at = c.position.add(toBurst.scale(M.hitRadius));
      const away = toBurst.scale(-1);
      const dirI = away.scale(Math.sqrt(1 - M.upFraction * M.upFraction));
      dirI.y += M.upFraction;
      c.onHit(dirI.scale(M.explosionImpulse), at, undefined, M.spin, undefined, undefined, M.roll);
    },
    giveItemTo: (i, item: ItemId | null) => host.grantItem(car(i), item),
    damageNumberTest: (spec) => host.damageNumberTest(spec),
    killFeed: () => host.killFeed(),
    rumble: () => host.rumble(),
    killFeedTest: (victim, killer, cause) => host.killFeedTest(victim, killer, cause),
    replayState: () => host.replayState(),
    renderPoseCycle: (alpha) => {
      for (const c of host.cars) {
        c.applyRenderPose(alpha);
        c.restorePhysicsPose();
      }
    },
    carState: (i) => car(i).getState(),
    setCarState: (i, state) => car(i).setState(state),
    giveItem: (item: ItemId | null) => host.grantItem(car(0), item),
    smokeAt: (x, z, r) => host.smokeAt(x, z, r ?? null),
    setRealtime: (on) => host.setRealtime(on),
    reset: (opts) => host.reset(opts),
    raceResult: () => host.result(),
    racerTimes: (i) => host.racerTimes(i),
    setViewCar: (racer) => host.setViewCar(racer),
    viewCars: () => host.viewCars(),
    spectate: (on) => host.spectate(on),
    spectateCycle: (dir) => host.spectateCycle(dir),
    setRain: (intensity) => host.setRain(intensity),
    spectateState: () => host.spectateState(),
    forceEvent: (id) => host.forceEvent(id),
    worldEvents: () => host.worldEvents(),
    coursePhases: () => host.coursePhases(),
    firePhase: (id) => host.firePhase(id),
    jumps: () => host.jumps(),
    setJumpEnabled: (id, on) => host.setJumpEnabled(id, on),
    forceZones: () => host.forceZones(),
    setForceLevel: (id, level) => host.setForceLevel(id, level),
    tether: (a, b, opts) => {
      car(a);
      if (typeof b === "number") {
        car(b);
        return host.tethers.attachCars(a, b, opts);
      }
      return host.tethers.attachAnchor(a, b, opts);
    },
    untether: (id) => {
      const ts = host.tethers;
      if (id !== undefined) return ts.release(id, "manual") ? 1 : 0;
      let n = 0;
      for (const t of ts.slots) if (t.state === "live") n++;
      ts.releaseAll("manual");
      return n;
    },
    tethers: () =>
      host.tethers.slots
        .filter((t) => t.state !== "free")
        .map((t) => ({
          id: t.id,
          kind: t.kind,
          state: t.state,
          cause: t.cause,
          carA: t.a.car,
          carB: t.b.car,
          tension: t.tension,
          length: t.length,
          rest: t.rest,
          age: t.age,
        })),
  };
}
