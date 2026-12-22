// RaceAudio: the audio view of one race (browser only; RaceSession creates it when it is not headless and the App passed
// its AppAudio, and disposes it with the session). Like `Particles` it only reads game state and receives the same
// one-shot calls the particle effects get, so offline races and online replicas sound the same.
//
// Per frame (`update`):
//   listener      the active camera (the chase camera; the rear camera while Look back is held is the same camera object)
//   engines       an EngineVoice for the view car (flat) and spatial ones for the 3 nearest racers (hysteresis, fades)
//   car loops     tyre squeal / scrub, rolling surface, wind, boost burner, wreck fire, flat tyre, metal scrape, gatling
//                 (flat for the view car, positional for the cars with an engine voice; created only while audible)
//   one-shots     impacts, landings, water, respawn, boost, item pickups, gatling edges, missile launches (diffs of state)
//   race flow     countdown, laps, finish, positions, warnings (diffs of the HUD state)
//   projectiles   a positional missileMotor loop per live projectile with Doppler, the MISSILE warning loop
// Event hooks called by the session: explosion, bulletImpact, shield, puncture, deploy, flare, repair, onIceEvent
// (breakable ice: crack / open / splash / refreeze / sunk / rim, docs/PLAN-v8-snow.md WP2b).
//
// Snow map (WP8): with `host.track` the view of a map with tunnels follows the listener's tunnel depth (reverb send on the
// engine and sfx buses, wind / ambience / music ducked: `AudioSystem.setTunnelMix`), and a map with an ice lane picks the
// ice hiss and ice roll for a car on the lane (`TrackLayout.surfaceAt`); alpine off-road wheels roll on snow.
//
// Music: AppAudio owns the player; this view feeds it the race intensity (see `intensity()`).
import { atTopSpeed, createRpmWander, stepRpmWander } from "./engine/rpmWander";
import type { RpmWander } from "./engine/rpmWander";
import type { Scene } from "@babylonjs/core/scene";
import type { Camera } from "@babylonjs/core/Cameras/camera";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { Car } from "../vehicle/Car";
import type { MapDefinition, RoadSurfaceKind } from "../maps/types";
import type { TrackLayout } from "../track/TrackLayout";
import type { AppAudio } from "./AppAudio";
import { SfxPlayer } from "./sfx/SfxPlayer";
import type { LoopHandle } from "./sfx/SfxPlayer";
import type { SfxCueId } from "./sfx/cues";
import { EngineVoice, loadEngineWorklet } from "./engine/EngineVoice";
import type { EngineVoiceUpdate } from "./engine/EngineVoice";
import { EnginePool } from "./engine/EnginePool";
import { raceCueList } from "./sfx/raceCues";
import { yieldToMain } from "../core/slicing";
import { engineProfileFor } from "./engine/profiles";
import { AmbiencePlayer } from "./ambience/AmbiencePlayer";
import { ambienceThemeForMap } from "./ambience/themes";
import { boosterFlightOf } from "../weapons/boosterFlight";
import { dopplerRatio, updateListener } from "./Listener";
import type { Vec3Like } from "./Listener";
import { DEFENSIVE_ITEMS } from "../weapons/rollWeights";
import { TUNING } from "../config/tuning";
import {
  GLASS_DV,
  alarmsHalted,
  gunSound,
  missileWarningLevel,
  zoneAlarmOn,
  SHATTER_DV,
  LOOP_FLOOR,
  LOOP_QUIET_S,
  ROLL_CUES,
  chooseEngines,
  clamp01,
  emptyRollLevels,
  iceEventPlan,
  iceLaneTarget,
  lakeEmitterKind,
  listenerTunnelDepth,
  tunnelMix,
  tyreLoopLevels,
  explosionLayers,
  explosionSize,
  soundArrived,
  impactCue,
  impactGain,
  landingCue,
  revealCue,
  rollLevels,
  rainBedLevel,
  rainRoofLevel,
  wetHissLevel,
  windLevel,
} from "./mixLogic";
import type { IceEventKind, RollCue, TerrainSurface } from "./mixLogic";
import { devLog } from "../app/devLog";

export interface ProjectileView {
  /** Identity across frames (the weapon object, or the replica's visual). */
  key: object;
  kind: string;
  x: number;
  y: number;
  z: number;
}

export interface RaceAudioHost {
  readonly map: MapDefinition;
  readonly scene: Scene;
  readonly racers: readonly Car[];
  /** The view car at construction (later swaps arrive through RaceAudio.setViewCar). */
  readonly viewCar: Car;
  readonly replica: boolean;
  /** Spots of the boost pads. */
  readonly boostPads: readonly { x: number; z: number }[];
  /**
   * The track's queries (optional): `inTunnel` for the tunnel reverb and `surfaceAt` for the ice-lane tyre sounds. Without
   * it a snow map sounds like any other (no tunnel reverb, asphalt tyres on the ice lane).
   */
  readonly track?: Pick<TrackLayout, "nearest" | "surfaceAt" | "inTunnel" | "length">;
  /** Waypoints of the road (ambience emitters are placed along it). */
  readonly waypoints: readonly { x: number; y: number; z: number }[];
  heightAt(x: number, z: number): number;
  /** Fills `out` with the projectiles in flight. */
  projectiles(out: ProjectileView[]): void;
}

/** The subset of the HUD state the race flow reads. */
export interface RaceFlowState {
  phase: string;
  countdown: number;
  lap: number;
  totalLaps: number;
  position: number;
  lastLap: { deltaToBest: number | null } | null;
  wrongWay: boolean;
  missedCheckpoint: boolean;
  stuckHint: boolean;
  /** Seconds left of the reset confirmation window (v28; absent / 0 = not armed): the arm cue plays when it opens. */
  resetArmLeft?: number;
  /** Online: the idle warning is up (v19; absent = no). */
  idleWarning?: { reason: string } | null;
  incoming: { side: string; distance: number; safe?: boolean } | null;
  health: number;
  /** v40 battle arena (absent in a race): the final-two and eliminated cues. */
  arena?: {
    mode: string;
    aliveCount: number;
    out: boolean;
    /** Last car standing's safe zone and how far outside it the viewed car is (metres, <= 0 inside; the damage tick's own test). */
    zone?: { phase: string; outsideM: number };
  };
}

/** A continuous sound that exists only while it is audible. */
class LoopSlot {
  private h: LoopHandle | null = null;
  private quiet = 0;
  private level = 0;
  constructor(
    private readonly sfx: SfxPlayer,
    private readonly cue: SfxCueId,
  ) {}
  get running(): boolean {
    return this.h !== null && this.h.active;
  }
  set(level: number, dt: number, pos?: Vec3Like, rate?: number): void {
    if (level < LOOP_FLOOR) {
      this.quiet += dt;
      if (this.h && this.quiet > LOOP_QUIET_S) this.stop(0.15);
      else this.h?.setGain(0, 0.1);
      return;
    }
    this.quiet = 0;
    if (!this.h || !this.h.active) {
      this.h = this.sfx.loop(this.cue, pos ? { position: pos, gain: 0 } : { gain: 0 });
      this.level = 0;
      if (!this.h.active) return;
    }
    const h = this.h;
    this.level = Math.abs(level - this.level) < 0.002 ? this.level : level;
    h.setGain(level, 0.08);
    if (rate !== undefined) h.setRate(rate, 0.08);
    if (pos) h.setPosition(pos);
  }
  stop(fade = 0.1): void {
    this.h?.stop(fade);
    this.h = null;
  }
}

interface CarLoops {
  squeal: LoopSlot;
  scrub: LoopSlot;
  iceHiss: LoopSlot;
  wetHiss: LoopSlot;
  roll: Record<RollCue, LoopSlot>;
  wind: LoopSlot | null;
  boost: LoopSlot;
  wreck: LoopSlot;
  flap: LoopSlot;
  scrape: LoopSlot;
  gatling: LoopSlot;
  /** Smoothed levels. */
  rollL: Record<RollCue, number>;
  squealL: number;
  scrubL: number;
  iceHissL: number;
  wetHissL: number;
  /** 0..1: how much of the car is on the ice lane (smoothed). */
  iceMix: number;
  windL: number;
}

interface CarWatch {
  wrecked: boolean;
  protected: boolean;
  boosting: boolean;
  gunFiring: boolean;
  gunLocked: boolean;
  grounded: number;
  airTime: number;
  airVy: number;
  landedAt: number;
  impactSeq: number;
  waterWet: boolean;
  items: [string | null, string | null, string | null];
  flat: boolean;
  /** Replica crash detection: recent render velocities. */
  vHist: { t: number; x: number; y: number; z: number }[];
  lastCrashAt: number;
  /** Track queries: waypoint hint and the road surface under the car (only on maps with an ice lane). */
  hint: number;
  road: RoadSurfaceKind;
}

interface EngineEntry {
  voice: EngineVoice;
  /** Fading out: released to the pool (or disposed, for the view car's own voice) at `until`. */
  until: number;
  pooled: boolean;
}

/** One motor loop per live projectile; `seen` is the frame stamp of the last update that listed it. */
interface Motor {
  loop: LoopHandle;
  x: number;
  y: number;
  z: number;
  seen: number;
}

const FADE_S = 0.25;
const PICK_EVERY_S = 0.25;
const INTENSITY_EVERY_S = 0.5;
const FLAT_POS_M = 4;
/** Hit points lost in the last 3 s count as "under fire" for the music. */
const HIT_MEMORY_S = 3;

export class RaceAudio {
  private readonly system;
  private readonly sfx: SfxPlayer;
  private ambience: AmbiencePlayer | null = null;
  private disposed = false;
  private time = 0;
  private started = false;

  /** The view car (RaceSession.viewCar): its sounds play flat, the listener falls back to it. setViewCar moves it. */
  private view: Car;
  /** The own car (the view car at construction; spectating moves only `view`): the item roll sting is its own. */
  private readonly own: Car;
  private readonly racers: readonly Car[];
  private viewIndex: number;
  private readonly terrain: TerrainSurface;
  private readonly night: boolean;
  /** The map has an ice lane / tunnels and the host gave us the track to ask about them. */
  private readonly iceLane: boolean;
  /** Rain maps (v31 WP5): the rain intensity 0..1 and the road wetness 0..1 the host feeds each frame (`setRain`). */
  private rainI = 0;
  private wetness = 0;
  private rainBedL = 0;
  private rainRoofL = 0;
  private rainBed: LoopSlot | null = null;
  private rainRoof: LoopSlot | null = null;
  private readonly tunnels: boolean;
  private tunnelDepth = 0;
  private tunnelWind = 1;
  /** v31: wind from a force zone at the view car, 0..1 (RaceSession.updateWorldFx): lifts the wind loop above its speed level. */
  private worldWind = 0;
  private listenerHint = 0;
  private readonly scratchV = new Vector3();

  private readonly listenerPos: Vec3Like = { x: 0, y: 0, z: 0 };
  private readonly listenerVel: Vec3Like = { x: 0, y: 0, z: 0 };
  private readonly fwd = { x: 0, y: 0, z: 1 };
  private readonly up = { x: 0, y: -1, z: 0 };
  private hasListener = false;

  private readonly engines = new Map<number, EngineEntry>();
  /** Top-speed RPM wander per car index (own phase each, so cars do not wobble in sync). */
  private readonly wanders = new Map<number, RpmWander>();
  private readonly dying: EngineEntry[] = [];
  /** Pre-built spatial voices (see `prepare`): re-profiled per car instead of created when a car enters the nearest three. */
  private readonly pool: EnginePool;
  private readonly cands: { id: number; d2: number }[] = [];
  private readonly running: number[] = [];
  private readonly engUpdate: EngineVoiceUpdate = {
    rpm: 0,
    load: 0,
    throttle: 0,
    shifting: false,
    shiftDir: 0,
    shiftSeq: 0,
    onLimiter: false,
    damage: 0,
    running: true,
  };
  private readonly itemIds: [string | null, string | null, string | null] = [null, null, null];
  private readonly tyreIn = {
    speed: 0,
    lateral: 0,
    forward: 0,
    throttle: 0,
    braking: false,
    drifting: false,
    groundedShare: 0,
    offRoadShare: 0,
  };
  private readonly tyreOut = { squeal: 0, scrub: 0, iceHiss: 0 };
  private readonly rollOut = emptyRollLevels();
  private readonly projVel = { x: 0, y: 0, z: 0 };
  private frame = 0;
  private prepared: { cues: number; rendered: number; renderMs: number; tunnelMs: number; totalMs: number } | null =
    null;
  private pickT = 0;
  private readonly loops: CarLoops[] = [];
  private readonly watch: CarWatch[] = [];
  private readonly nearIds = new Set<number>();
  private readonly pos = { x: 0, y: 0, z: 0 };

  // projectiles
  private readonly projScratch: ProjectileView[] = [];
  private readonly motors = new Map<object, Motor>();
  private readonly warningLoop: LoopSlot;
  /** The taut-cable whine of the view car's tethers (v23): gain and pitch by tension. */
  private readonly tetherLoop: LoopSlot;
  /** Blasts on their way to the listener (`t`: `time` at the flash). */
  private readonly blasts: { x: number; y: number; z: number; scale: number; t: number }[] = [];
  private readonly flareLoops: { h: LoopHandle; until: number }[] = [];

  // race flow
  private prevPhase = "";
  private prevCountdownInt = -1;
  private prevLap = -1;
  private prevPosition = 0;
  private prevWrongWay = false;
  private prevMissed = false;
  private prevAlive = -1;
  private prevOut = false;
  private prevZonePhase = "";
  private zoneAlarmT = -10;
  private prevStuck = false;
  private prevResetArmed = false;
  private prevIdleWarn = false;
  private lastPlaceT = -10;
  private finalLapSent = false;
  private intensityT = 0;
  private lastHealth = -1;
  private lastHitT = -100;
  /** setViewCar ran: the next updateFlow takes the new car's lap / position / gates / health without a cue. */
  private flowResync = false;
  private phaseRacingAt = -1;

  constructor(
    private readonly app: AppAudio,
    private readonly host: RaceAudioHost,
  ) {
    this.system = app.system;
    this.sfx = new SfxPlayer(this.system);
    this.pool = new EnginePool(
      (profile) => new EngineVoice(this.system.context, this.system.bus("engine"), profile, { spatial: true }),
      (d) => (this.app.live.engineVoices += d),
    );
    this.view = host.viewCar;
    this.own = host.viewCar;
    this.racers = host.racers;
    this.viewIndex = this.racers.indexOf(this.view);
    this.terrain = host.map.terrain.surface;
    this.night = !!host.map.theme?.night;
    this.iceLane = !!host.track && !!host.map.surfaces?.some((r) => r.kind === "ice");
    this.tunnels = !!host.track && (host.map.tunnels?.length ?? 0) > 0;
    this.warningLoop = new LoopSlot(this.sfx, "missileWarning");
    this.tetherLoop = new LoopSlot(this.sfx, "tetherWhine");
    for (let i = 0; i < this.racers.length; i++) {
      this.loops.push(this.newLoops(i === this.viewIndex));
      this.watch.push(this.newWatch(this.racers[i]!));
    }
    app.live.raceViews++;
    // the engine worklet loads now; the cues, the tunnel impulse and the engine voices are built by `prepare` (awaited by the load)
    void loadEngineWorklet(this.system.context).catch(() => undefined);
    // the view car's engine exists from the start (silent until the race scene shows)
    this.addEngine(this.viewIndex, false);
    this.startAmbience();
  }

  /**
   * Builds everything the race can need, sliced over the load (RaceSession awaits it before `raceReady`), so nothing
   * renders or gets created on the main thread during the race:
   *   - every cue the map can play (`raceCueList`: all weapons, repair, race flow, the map's surfaces and ice events),
   *     rendered in ~8 ms slices (cached per AudioContext: later races on the same context cost nothing);
   *   - the tunnel convolver and its impulse response on maps with tunnels;
   *   - the spatial engine voices (3 active + 3 spares for the crossfades), parked until a car needs one.
   * `onProgress` gets 0..1. Logs the CPU spent in one devLog line.
   */
  async prepare(onProgress?: (fraction: number) => void): Promise<void> {
    if (this.disposed || this.prepared) return;
    const t0 = performance.now();
    const map = this.host.map;
    const cues = raceCueList({
      terrain: this.terrain,
      frozen: !!map.terrain.frozen,
      iceLane: this.iceLane,
      world: (map.events?.length ?? 0) > 0 || (map.rockfall?.length ?? 0) > 0,
      rain: !!map.theme?.weather?.rain,
    });
    await loadEngineWorklet(this.system.context).catch(() => undefined);
    if (this.disposed) return;
    this.pool.warm(
      this.app.maxOtherEngines * 2,
      engineProfileFor(this.racers.find((c) => c !== this.view)?.spec.classId ?? this.view.spec.classId),
    );
    const r = await this.sfx.preload(cues, { sliceMs: PREPARE_SLICE_MS, onProgress: (f) => onProgress?.(f * 0.95) });
    let tunnelMs = 0;
    if (this.tunnels && !this.disposed) {
      await yieldToMain();
      tunnelMs = this.system.prepareTunnel();
    }
    onProgress?.(1);
    this.prepared = {
      cues: cues.length,
      rendered: r.rendered,
      renderMs: r.ms,
      tunnelMs,
      totalMs: performance.now() - t0,
    };
    devLog(
      `[audio] prepared ${cues.length} cues (${r.rendered} buffers rendered, ${r.ms.toFixed(0)} ms CPU)${this.tunnels ? `, tunnel reverb ${tunnelMs.toFixed(0)} ms` : ""}, ${this.pool.size} engine voices, ${this.prepared.totalMs.toFixed(0)} ms wall`,
    );
  }

  private newLoops(isView: boolean): CarLoops {
    const s = this.sfx;
    return {
      squeal: new LoopSlot(s, "tyreSqueal"),
      scrub: new LoopSlot(s, "tyreScrub"),
      iceHiss: new LoopSlot(s, "iceHiss"),
      wetHiss: new LoopSlot(s, "wetHiss"),
      roll: Object.fromEntries(ROLL_CUES.map((c) => [c, new LoopSlot(s, c)])) as Record<RollCue, LoopSlot>,
      wind: isView ? new LoopSlot(s, "wind") : null,
      boost: new LoopSlot(s, "boostBurner"),
      wreck: new LoopSlot(s, "wreckFire"),
      flap: new LoopSlot(s, "tyreFlap"),
      scrape: new LoopSlot(s, "metalScrape"),
      gatling: new LoopSlot(s, "gatlingFire"),
      rollL: emptyRollLevels(),
      squealL: 0,
      scrubL: 0,
      iceHissL: 0,
      wetHissL: 0,
      iceMix: 0,
      windL: 0,
    };
  }

  private newWatch(car: Car): CarWatch {
    return {
      wrecked: car.wrecked,
      protected: car.isProtected,
      boosting: car.boosting,
      gunFiring: false,
      gunLocked: false,
      grounded: car.wheelsGrounded,
      airTime: 0,
      airVy: 0,
      landedAt: -10,
      impactSeq: car.impactSeq,
      waterWet: car.waterDepth > 0.05,
      items: [car.loadout.roof?.id ?? null, car.loadout.front?.id ?? null, car.loadout.rear?.id ?? null],
      flat: false,
      vHist: [],
      lastCrashAt: -10,
      hint: 0,
      road: "asphalt",
    };
  }

  // ------------------------------------------------------------------ ambience

  private startAmbience(): void {
    const amb = new AmbiencePlayer(this.system, ambienceThemeForMap(this.host.map.id));
    this.ambience = amb;
    const h = this.host;
    const map = h.map;
    // emitters from map data: fountains, canal polylines, the lake shore (water beside the road), neon along the street
    for (const f of map.city?.fountains ?? [])
      amb.addEmitter("fountain", { x: f.x, y: h.heightAt(f.x, f.z) + 1, z: f.z });
    for (const ch of map.terrain.channels ?? []) {
      let carry = 0;
      for (let i = 1; i < ch.points.length; i++) {
        const [ax, az] = ch.points[i - 1]!;
        const [bx, bz] = ch.points[i]!;
        const len = Math.hypot(bx - ax, bz - az);
        for (let d = 40 - carry; d < len; d += 70) {
          const t = d / len;
          const x = ax + (bx - ax) * t;
          const z = az + (bz - az) * t;
          amb.addEmitter("canal", { x, y: map.terrain.waterLevel ?? h.heightAt(x, z), z });
        }
        carry = (len - Math.max(0, 40 - carry) + 70) % 70;
      }
    }
    const wl = map.terrain.waterLevel;
    if (wl !== undefined && map.terrain.surface !== "city" && !map.terrain.channels?.length)
      this.lakeEmitters(amb, wl, lakeEmitterKind(!!map.terrain.frozen));
    if (this.night) {
      const wp = h.waypoints;
      for (let i = 0, n = 0; i < wp.length && n < 6; i += Math.max(1, Math.floor(wp.length / 6)), n++) {
        const p = wp[i]!;
        amb.addEmitter("neon", { x: p.x + 14, y: p.y + 8, z: p.z });
      }
    }
    void amb.start().catch((e: unknown) => console.warn("[audio] ambience failed", e));
  }

  /** Water beside the road: probe both sides of every 40th waypoint, keep up to 4 emitters 120 m apart. */
  private lakeEmitters(amb: AmbiencePlayer, waterLevel: number, kind: "lake" | "ice"): void {
    const wp = this.host.waypoints;
    const found: Vec3Like[] = [];
    for (let i = 0; i < wp.length && found.length < 4; i += 6) {
      const a = wp[i]!;
      const b = wp[(i + 1) % wp.length]!;
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const l = Math.hypot(dx, dz) || 1;
      const nx = -dz / l;
      const nz = dx / l;
      for (const side of [-1, 1]) {
        for (const off of [14, 26, 40]) {
          const x = a.x + nx * off * side;
          const z = a.z + nz * off * side;
          if (this.host.heightAt(x, z) < waterLevel && found.every((f) => Math.hypot(f.x - x, f.z - z) > 120)) {
            found.push({ x, y: waterLevel, z });
            break;
          }
        }
      }
    }
    for (const f of found) amb.addEmitter(kind, f);
  }

  // ------------------------------------------------------------------ view car

  /**
   * The camera subject changed (RaceSession.setViewCar): the flat (non-spatial) view engine voice moves to `car`,
   * re-profiled to its class (a pooled voice it had fades out; the old view car gets a pooled one at the next pick),
   * the wind loop moves with it, both cars' loops restart in their new flat / positional mode, and the race-flow cues
   * resync to the new car's readouts. No engine voice is created.
   */
  setViewCar(car: Car): void {
    if (this.disposed) return;
    const idx = this.racers.indexOf(car);
    const old = this.viewIndex;
    if (idx < 0 || idx === old) return;
    const oldL = this.loops[old];
    const newL = this.loops[idx];
    if (oldL) this.stopLoops(oldL);
    if (newL) this.stopLoops(newL);
    if (oldL && newL) {
      newL.wind = oldL.wind;
      newL.windL = oldL.windL;
      oldL.wind = null;
      oldL.windL = 0;
    }
    const ve = this.engines.get(old);
    if (this.engines.has(idx)) this.removeEngine(idx);
    if (ve) {
      this.engines.delete(old);
      ve.voice.reassign(engineProfileFor(car.spec.classId));
      this.engines.set(idx, ve);
    }
    this.view = car;
    this.viewIndex = idx;
    this.nearIds.delete(idx);
    this.pickT = 0; // the next update picks the other cars' engines again (the old view car among them)
    this.flowResync = true;
  }

  /** Spectator mode switched to another car (or back to the own car): a short UI tick. */
  spectateSwitch(): void {
    if (this.disposed) return;
    this.app.ui("uiTick");
  }

  // ------------------------------------------------------------------ engines

  private addEngine(idx: number, spatial: boolean): void {
    if (idx < 0 || this.engines.has(idx)) return;
    const car = this.racers[idx]!;
    const voice = new EngineVoice(this.system.context, this.system.bus("engine"), engineProfileFor(car.spec.classId), {
      spatial,
    });
    voice.setGain(0);
    this.app.live.engineVoices++;
    this.engines.set(idx, { voice, until: 0, pooled: false });
  }

  /** A spatial voice for another car, taken from the pool and re-profiled to the car's class (nothing is created). */
  private addPooledEngine(idx: number): void {
    if (idx < 0 || this.engines.has(idx)) return;
    const car = this.racers[idx]!;
    const voice = this.pool.acquire(engineProfileFor(car.spec.classId));
    this.engines.set(idx, { voice, until: 0, pooled: true });
  }

  private removeEngine(idx: number): void {
    const e = this.engines.get(idx);
    if (!e) return;
    this.engines.delete(idx);
    e.voice.setGain(0);
    e.until = this.time + FADE_S + 0.1;
    this.dying.push(e);
  }

  private pickEngines(): void {
    const cands = this.cands;
    let n = 0;
    for (let i = 0; i < this.racers.length; i++) {
      if (i === this.viewIndex) continue;
      const c = this.racers[i]!;
      const dx = c.renderPosition.x - this.listenerPos.x;
      const dy = c.renderPosition.y - this.listenerPos.y;
      const dz = c.renderPosition.z - this.listenerPos.z;
      const e = cands[n] ?? (cands[n] = { id: 0, d2: 0 });
      e.id = i;
      e.d2 = dx * dx + dy * dy + dz * dz;
      n++;
    }
    cands.length = n;
    const running = this.running;
    running.length = 0;
    for (const i of this.engines.keys()) if (i !== this.viewIndex) running.push(i);
    const next = chooseEngines(running, cands, this.app.maxOtherEngines);
    for (const i of running) if (!next.includes(i)) this.removeEngine(i);
    for (const i of next) this.addPooledEngine(i);
    this.nearIds.clear();
    for (const i of next) this.nearIds.add(i);
  }

  // ------------------------------------------------------------------ frame

  update(dt: number, flow: RaceFlowState): void {
    if (this.disposed || !this.system.running) {
      // keep the clock and the diffs coherent; sounds start once the context runs
      if (!this.disposed) this.time += dt;
      this.blasts.length = 0; // no burst of old blasts when it starts
      return;
    }
    this.time += dt;
    if (!this.started) {
      this.started = true;
      this.app.raceStarted();
    }
    const cam = this.host.scene.activeCamera;
    this.updateListener(dt, cam);
    this.updateTunnel(dt);
    this.updateRain(dt);
    if (this.time - this.pickT >= PICK_EVERY_S || this.pickT === 0) {
      this.pickT = this.time;
      this.pickEngines();
    }
    this.updateEngines(dt);
    for (let i = this.dying.length - 1; i >= 0; i--) {
      const d = this.dying[i]!;
      if (this.time >= d.until) {
        if (d.pooled) this.pool.release(d.voice);
        else {
          d.voice.dispose();
          this.app.live.engineVoices--;
        }
        this.dying.splice(i, 1);
      }
    }
    for (let i = 0; i < this.racers.length; i++) this.updateCar(i, dt);
    this.updateBlasts();
    this.updateProjectiles(dt, flow);
    this.updateFlow(flow);
    this.intensityT += dt;
    if (this.intensityT >= INTENSITY_EVERY_S) {
      this.intensityT = 0;
      this.app.setRaceIntensity(this.intensity(flow));
    }
    this.ambience?.update(this.listenerPos, dt);
  }

  private updateListener(dt: number, cam: Camera | null): void {
    const p = cam ? cam.globalPosition : this.view.renderPosition;
    const prevOk = this.hasListener;
    const px = this.listenerPos.x;
    const py = this.listenerPos.y;
    const pz = this.listenerPos.z;
    this.listenerPos.x = p.x;
    this.listenerPos.y = p.y;
    this.listenerPos.z = p.z;
    if (prevOk && dt > 1e-4) {
      // camera velocity for Doppler: clamped, so a camera cut does not whoosh
      const vx = (p.x - px) / dt;
      const vy = (p.y - py) / dt;
      const vz = (p.z - pz) / dt;
      const sp = Math.hypot(vx, vy, vz);
      const k = sp > 120 ? 0 : 1;
      this.listenerVel.x += (vx * k - this.listenerVel.x) * 0.4;
      this.listenerVel.y += (vy * k - this.listenerVel.y) * 0.4;
      this.listenerVel.z += (vz * k - this.listenerVel.z) * 0.4;
    }
    this.hasListener = true;
    if (cam) {
      const d = cam.getDirection(AXIS_Z);
      this.fwd.x = d.x;
      this.fwd.y = d.y;
      this.fwd.z = d.z;
    } else {
      this.fwd.x = this.view.renderForward.x;
      this.fwd.y = 0;
      this.fwd.z = this.view.renderForward.z;
    }
    // Babylon is left-handed, Web Audio right-handed: flipping `up` makes the panner's right vector the camera's right
    updateListener(this.system.context, this.listenerPos, this.fwd, this.up, this.listenerVel);
  }

  /** The force-zone wind at the view car (0..1). */
  setWorldWind(level: number): void {
    this.worldWind = level;
  }

  /** Tunnel depth at the listener (nearest road point) -> reverb send, wind / ambience / music ducks. Only on maps with tunnels. */
  /** The host's rain (v31 WP5): intensity 0..1 and the road wetness 0..1, each frame (only rain maps call it). */
  setRain(intensity: number, wetness: number): void {
    this.rainI = intensity;
    this.wetness = wetness;
  }

  /** The rain bed and the cockpit drumming (the view car): muffled in a tunnel, the roof drumming fades with speed (the wind
   *  sweeps the roof). */
  private updateRain(dt: number): void {
    if (this.rainI <= 0.005 && this.rainBedL < 0.005 && !this.rainBed) return;
    this.rainBed ??= new LoopSlot(this.sfx, "rainBed");
    this.rainRoof ??= new LoopSlot(this.sfx, "rainRoof");
    const view = this.racers[this.viewIndex];
    const speed = view ? view.speedKmh : 0;
    const k = 1 - Math.exp(-4 * dt);
    const bedT = rainBedLevel(this.rainI) * this.tunnelWind;
    const roofT = rainRoofLevel(this.rainI, speed) * this.tunnelWind;
    this.rainBedL += (bedT - this.rainBedL) * k;
    this.rainRoofL += (roofT - this.rainRoofL) * k;
    this.rainBed.set(this.rainBedL, dt, undefined, 0.95 + 0.1 * this.rainI);
    this.rainRoof.set(this.rainRoofL, dt);
  }

  private updateTunnel(dt: number): void {
    const track = this.host.track;
    if (!this.tunnels || !track) return;
    const lp = this.listenerPos;
    const near = track.nearest(this.scratchV.set(lp.x, lp.y, lp.z), this.listenerHint);
    this.listenerHint = near.index;
    const depth = listenerTunnelDepth(track.inTunnel(near.progress * track.length, near.piece), near.distance);
    this.tunnelDepth += (depth - this.tunnelDepth) * (1 - Math.exp(-6 * dt));
    const m = tunnelMix(this.tunnelDepth < 0.005 ? 0 : this.tunnelDepth);
    this.tunnelWind = m.wind;
    this.system.setTunnelMix({ wet: m.wet, ambience: m.ambience, music: m.music });
  }

  private updateEngines(dt: number): void {
    const lp = this.listenerPos;
    const lv = this.listenerVel;
    for (const [idx, e] of this.engines) {
      const car = this.racers[idx]!;
      const isView = idx === this.viewIndex;
      const eng = car.damage[6] ?? 0; // DAMAGE_PARTS: fl fr rl rr front rear engine
      const u = this.engUpdate;
      let wander = this.wanders.get(idx);
      if (!wander) this.wanders.set(idx, (wander = createRpmWander(idx * 7919 + 101)));
      const topSpeed = atTopSpeed({
        speedKmh: car.speedKmh,
        maxSpeedKmh: car.spec.maxSpeedKmh,
        throttle: car.throttle,
        grounded: car.wheelsGrounded,
        shifting: car.shifting,
        running: !car.wrecked,
      });
      u.rpm = car.rpm * stepRpmWander(wander, dt, topSpeed);
      u.load = car.engineLoad;
      u.throttle = car.throttle;
      u.shifting = car.shifting;
      u.shiftDir = car.shiftDir;
      u.shiftSeq = car.shiftSeq;
      u.onLimiter = car.onLimiter;
      u.damage = clamp01(eng / 100);
      u.running = !car.wrecked;
      if (isView) {
        u.position = u.velocity = u.listenerPos = u.listenerVel = undefined;
      } else {
        u.position = car.renderPosition;
        u.velocity = car.renderVelocity;
        u.listenerPos = lp;
        u.listenerVel = lv;
      }
      e.voice.update(u);
      e.voice.setGain(isView ? 1 : 0.8);
    }
  }

  // ------------------------------------------------------------------ per car

  private posOf(car: Car): Vec3Like {
    const p = car.renderPosition;
    this.pos.x = p.x;
    this.pos.y = p.y;
    this.pos.z = p.z;
    return this.pos;
  }

  /** True when a one-shot of `car` plays flat (the view car) rather than from its position. */
  private flat(car: Car): boolean {
    return car === this.view;
  }

  private playAt(car: Car, cue: SfxCueId, gain = 1, pitch = 1, delay = 0): void {
    if (this.flat(car)) this.sfx.play(cue, { gain, pitch, delay });
    else this.sfx.play(cue, { position: { ...this.posOf(car) }, gain, pitch, delay });
  }

  private updateCar(i: number, dt: number): void {
    const car = this.racers[i]!;
    const w = this.watch[i]!;
    const L = this.loops[i]!;
    const isView = i === this.viewIndex;
    const near = isView || this.nearIds.has(i);
    const t = this.time;
    const rv = car.renderVelocity;
    const rp = car.renderPosition;
    const speed = Math.hypot(rv.x, rv.z);
    const airborne = car.wheelsGrounded === 0;

    // ---- edges (every racer; the sfx player culls by distance)
    if (car.wrecked !== w.wrecked) {
      if (!car.wrecked) {
        this.playAt(car, "respawn");
        if (car.isProtected) this.playAt(car, "respawnShield");
        this.engines.get(i)?.voice.trigger("starter");
      }
      w.wrecked = car.wrecked;
    }
    if (w.protected && !car.isProtected && isView && !car.wrecked) this.sfx.play("shieldEnd");
    w.protected = car.isProtected;
    if (car.boosting && !w.boosting) {
      const pad = this.nearestPad(rp.x, rp.z);
      if (pad) this.playAt(car, "boostPad", 0.9);
      this.playAt(car, "boostStart");
    }
    w.boosting = car.boosting;

    const gun = car.gun;
    const { firing, wound } = gunSound(car.wrecked, gun);
    // spin-up from the press (the barrels start turning; the first round comes ~0.3 s later). Replicas don't get the
    // spin, only the firing flag: there the spin-up plays when firing starts. Spin-down when the barrels stop driving.
    if (wound && !w.gunFiring) this.playAt(car, "gatlingSpinUp");
    else if (!wound && w.gunFiring) this.playAt(car, "gatlingSpinDown");
    w.gunFiring = wound;
    const locked = gun.locked && !car.wrecked;
    if (locked && !w.gunLocked) this.playAt(car, "gatlingOverheat");
    else if (!locked && w.gunLocked && !car.wrecked) this.playAt(car, "gatlingCooled");
    w.gunLocked = locked;

    // water entry
    const wet = car.waterDepth > 0.05;
    if (wet && !w.waterWet && speed > 3) this.playAt(car, "waterSplash", clamp01(0.5 + speed / 40));
    w.waterWet = wet;

    // item pickups: a mount that gained an item
    const ids = this.itemIds;
    ids[0] = car.loadout.roof?.id ?? null;
    ids[1] = car.loadout.front?.id ?? null;
    ids[2] = car.loadout.rear?.id ?? null;
    for (let s = 0; s < 3; s++) {
      const now = ids[s];
      if (now && now !== w.items[s]) this.itemPicked(car, now);
      w.items[s] = now;
    }

    // air time, landings, impacts
    if (airborne) {
      w.airTime += dt;
      w.airVy = Math.min(w.airVy, rv.y);
    }
    const touched = car.wheelsGrounded >= 2;
    const wasAirborne = w.airTime >= 0.25;
    if (touched && w.airTime > 0) {
      if (wasAirborne && t - w.landedAt > 0.3) this.landing(car, -w.airVy);
      if (touched) {
        w.airTime = 0;
        w.airVy = 0;
      }
    }
    if (car.impactSeq !== w.impactSeq) {
      w.impactSeq = car.impactSeq;
      this.crash(car, car.lastImpactDv, airborne || w.airTime > 0.25 || t - w.landedAt < 0.3, i);
    }
    if (this.host.replica) this.replicaCrash(car, w, rv, i);

    // flat tyre
    const d = car.damage;
    const flat = (d[0] ?? 0) >= 40 || (d[1] ?? 0) >= 40 || (d[2] ?? 0) >= 40 || (d[3] ?? 0) >= 40;
    w.flat = flat;

    // ---- continuous loops
    if (!near) {
      this.stopLoops(L);
      return;
    }
    const p = isView ? undefined : this.posOf(car);
    const grounded = car.wheelsGrounded / 4;
    const off = car.wheelsGrounded > 0 ? car.wheelsOffRoad / car.wheelsGrounded : 0;
    const k = 1 - Math.exp(-9 * dt);
    let road: RoadSurfaceKind = "asphalt";
    if (this.iceLane && this.host.track) {
      const track = this.host.track;
      const nr = track.nearest(rp, w.hint);
      w.hint = nr.index;
      w.road = track.surfaceAt(nr.progress * track.length);
      road = w.road;
    }
    L.iceMix += (iceLaneTarget(road, off) - L.iceMix) * (1 - Math.exp(-6 * dt));
    const ti = this.tyreIn;
    ti.speed = speed;
    ti.lateral = car.lateralSpeed;
    ti.forward = car.forwardSpeed;
    ti.throttle = car.throttle;
    ti.braking = car.isBraking;
    ti.drifting = car.drifting;
    ti.groundedShare = grounded;
    ti.offRoadShare = off;
    const tl = tyreLoopLevels(ti, L.iceMix, this.tyreOut);
    L.squealL += (tl.squeal - L.squealL) * k;
    L.scrubL += (tl.scrub - L.scrubL) * k;
    L.iceHissL += (tl.iceHiss - L.iceHissL) * k;
    const mixView = isView ? 0.7 : 1; // the player's tyres sit under the engine
    L.squeal.set(L.squealL * (isView ? 0.95 : 1), dt, p, 0.95 + 0.08 * L.squealL); // a slide's pitch hardly rises
    L.scrub.set(L.scrubL * mixView * 0.8, dt, p);
    L.iceHiss.set(L.iceHissL * (isView ? 0.9 : 1), dt, p, 0.95 + 0.1 * L.iceHissL);
    // wet road (rain maps): a hiss that grows with speed, on the road only (not on ice, not off it)
    const wetT = this.wetness > 0.02 ? wetHissLevel(this.wetness, speed, grounded, off) : 0;
    L.wetHissL += (wetT - L.wetHissL) * k;
    L.wetHiss.set(L.wetHissL * (isView ? 0.8 : 1), dt, p, 0.85 + 0.35 * clamp01(speed / 60));
    const rl = rollLevels(speed, grounded, off, this.terrain, road, this.rollOut);
    for (const c of ROLL_CUES) {
      L.rollL[c] += (rl[c] - L.rollL[c]) * k;
      L.roll[c].set(L.rollL[c] * (isView ? 0.6 : 1), dt, p, 0.8 + 0.5 * clamp01(speed / 70));
    }
    if (L.wind) {
      const wl = Math.min(1, Math.max(windLevel(car.speedKmh, airborne), this.worldWind));
      L.windL += (wl - L.windL) * k;
      L.wind.set(L.windL * 0.8 * this.tunnelWind, dt, undefined, 0.8 + 0.5 * clamp01(L.windL));
    }
    L.boost.set(car.boosting && !car.wrecked ? (isView ? 0.7 : 1) : 0, dt, p);
    L.wreck.set(car.wrecked ? 1 : 0, dt, p);
    L.flap.set(flat && !car.wrecked && speed > 3 ? clamp01(speed / 25) : 0, dt, p, 0.7 + 0.6 * clamp01(speed / 50));
    const scrape = car.inContact && speed > 4 && !car.wrecked ? clamp01(speed / 25) : 0;
    L.scrape.set(scrape, dt, p, 0.85 + 0.3 * clamp01(speed / 40));
    L.gatling.set(firing ? 1 : 0, dt, p);
  }

  private stopLoops(L: CarLoops): void {
    L.squeal.stop(0.2);
    L.scrub.stop(0.2);
    L.iceHiss.stop(0.2);
    L.wetHiss.stop(0.2);
    for (const c of ROLL_CUES) L.roll[c].stop(0.2);
    L.boost.stop(0.2);
    L.wreck.stop(0.3);
    L.flap.stop(0.2);
    L.scrape.stop(0.2);
    L.gatling.stop(0.1);
    L.squealL = L.scrubL = L.iceHissL = L.wetHissL = L.iceMix = 0;
    for (const c of ROLL_CUES) L.rollL[c] = 0;
  }

  private nearestPad(x: number, z: number): boolean {
    for (const p of this.host.boostPads) if (Math.hypot(p.x - x, p.z - z) < 7) return true;
    return false;
  }

  /** Seconds (audio time) until which the next mount that gains an item is already sounded (a predicted pickup, see pickupStarted). */
  private pickupSoundedUntil = -1;

  /**
   * The own car passed an item box in its prediction (v20 WP4): the box breaks and the roll ticks sound now; the server's answer
   * is `pickupResolved` (the reveal sting of the item) or `pickupCancelled`. The mount that then gains the item makes no sound
   * of its own.
   */
  pickupStarted(car: Car): void {
    if (this.disposed) return;
    this.playAt(car, "boxBreak");
    this.sfx.play("rollTick", { delay: 0.0 });
    this.sfx.play("rollTick", { delay: 0.12 });
    this.sfx.play("rollTick", { delay: 0.26 });
    this.pickupSoundedUntil = this.time + 3;
  }

  /** The server granted the predicted pickup: the reveal sting (the roll ticks already played). */
  pickupResolved(id: string): void {
    if (this.disposed) return;
    this.sfx.play(revealCue(id, DEFENSIVE_ITEMS), { delay: 0.1 });
    this.pickupSoundedUntil = this.time + 0.5; // the mount that gained it shows up in the next frames: no second roll
  }

  /** The server refused the predicted pickup: nothing more to say. */
  pickupCancelled(): void {
    this.pickupSoundedUntil = -1;
  }

  private itemPicked(car: Car, id: string): void {
    if (car === this.own && this.time < this.pickupSoundedUntil) {
      this.pickupSoundedUntil = -1;
      return;
    }
    this.playAt(car, "boxBreak");
    if (car !== this.view || car !== this.own) return; // the roll is the player's own (not while spectating)
    // the roll: a few ticks, then the reveal sting of the item's class
    this.sfx.play("rollTick", { delay: 0.0 });
    this.sfx.play("rollTick", { delay: 0.12 });
    this.sfx.play("rollTick", { delay: 0.26 });
    this.sfx.play(revealCue(id, DEFENSIVE_ITEMS), { delay: 0.42 });
  }

  private landing(car: Car, vy: number): void {
    const cue = landingCue(vy);
    this.watch[this.racers.indexOf(car)]!.landedAt = this.time;
    if (cue) {
      this.playAt(car, cue, clamp01(0.6 + vy / 20));
    }
  }

  private crash(car: Car, dv: number, afterAir: boolean, idx: number): void {
    const w = this.watch[idx]!;
    if (afterAir && dv < 10) {
      // a touchdown: the landing cue covers it (it may come a frame later)
      if (this.time - w.landedAt > 0.3) this.landing(car, Math.max(dv, -w.airVy));
      return;
    }
    if (this.time - w.lastCrashAt < 0.08) return;
    w.lastCrashAt = this.time;
    this.playAt(car, impactCue(dv), impactGain(dv));
    // a heavy hit cracks a window; only a huge one sometimes shatters it (deterministic per crash: no Math.random)
    if (dv >= SHATTER_DV && Math.floor(dv * 7.31) % 3 === 0) this.playAt(car, "glassShatter", 0.9, 1, 0.03);
    else if (dv >= GLASS_DV) this.playAt(car, "windowCrack", 1, 1, 0.02);
  }

  /** Online replicas have no per-tick crash size: a sudden loss of velocity within ~0.1 s is the crash. */
  private replicaCrash(car: Car, w: CarWatch, v: { x: number; y: number; z: number }, idx: number): void {
    const h = w.vHist;
    h.push({ t: this.time, x: v.x, y: v.y, z: v.z });
    while (h.length > 2 && this.time - h[1]!.t > 0.14) h.shift();
    const old = h[0]!;
    if (this.time - old.t < 0.06 || this.time - w.lastCrashAt < 0.4 || car.wrecked) return;
    const sp0 = Math.hypot(old.x, old.z);
    const sp1 = Math.hypot(v.x, v.z);
    const dv = Math.hypot(v.x - old.x, v.y - old.y, v.z - old.z);
    if (dv > 5 && sp0 - sp1 > 3.5) this.crash(car, dv, false, idx);
  }

  // ------------------------------------------------------------------ projectiles

  private updateProjectiles(dt: number, flow: RaceFlowState): void {
    const list = this.projScratch;
    list.length = 0;
    this.host.projectiles(list);
    const frame = ++this.frame;
    const lp = this.listenerPos;
    const vel = this.projVel;
    for (const p of list) {
      let m = this.motors.get(p.key);
      if (!m) {
        this.projectileLaunched(p);
        if (p.kind === "hornet") {
          m = { loop: INERT_LOOP, x: p.x, y: p.y, z: p.z, seen: frame }; // a swarm of six: only the launch sound
        } else {
          const loop =
            p.kind === "chainshot"
              ? this.sfx.loop("chainWhirl", { position: { x: p.x, y: p.y, z: p.z } })
              : this.sfx.loop("missileMotor", {
                  position: { x: p.x, y: p.y, z: p.z },
                  gain: p.kind === "dart" ? 0.7 : 1,
                });
          m = { loop, x: p.x, y: p.y, z: p.z, seen: frame };
        }
        this.motors.set(p.key, m);
      }
      if (p.kind === "skyhammer") this.skyWhistle(p);
      if (dt > 1e-4 && m.loop.active) {
        vel.x = (p.x - m.x) / dt;
        vel.y = (p.y - m.y) / dt;
        vel.z = (p.z - m.z) / dt;
        m.loop.setPosition(p);
        // the booster winds the motor up with the speed
        const flight = boosterFlightOf(p.kind);
        const wind = flight
          ? Math.min(
              1,
              Math.max(0, (Math.hypot(vel.x, vel.y, vel.z) - flight.speed) / (flight.boost.maxSpeed - flight.speed)),
            )
          : 0;
        m.loop.setRate(dopplerRatio(lp, this.listenerVel, p, vel) * (1 + 0.35 * wind), 0.06);
      }
      m.x = p.x;
      m.y = p.y;
      m.z = p.z;
      m.seen = frame;
    }
    for (const [key, m] of this.motors) {
      if (m.seen === frame) continue;
      m.loop.stop(0.12);
      this.motors.delete(key);
    }
    // flare fizz bookkeeping
    for (let i = this.flareLoops.length - 1; i >= 0; i--) {
      if (this.time >= this.flareLoops[i]!.until) {
        this.flareLoops[i]!.h.stop(0.4);
        this.flareLoops.splice(i, 1);
      }
    }
    // (a Skyhammer the own car is covered from, "SAFE" on the HUD, sounds no alarm)
    this.warningLoop.set(missileWarningLevel(flow.incoming, this.view.wrecked, this.halted), dt);
  }

  /** Skyhammers whose falling whistle has played (once each). */
  private readonly whistled = new WeakSet<object>();

  /**
   * The falling whistle of a Skyhammer (v26) near its end: one pre-rendered 1.25 s whistle that ends at the impact. It starts when
   * the missile is within `reticleHorizM` of the view car and under `reticleAboveM` above it (the last ~1.3 s of the flight), so
   * it sounds for the car it falls on and for the ones close by.
   */
  private skyWhistle(p: ProjectileView): void {
    if (this.whistled.has(p.key)) return;
    const T = TUNING.weapons.skyhammer;
    const v = this.view.renderPosition;
    const above = p.y - v.y;
    if (above > T.reticleAboveM || above < 0 || Math.hypot(p.x - v.x, p.z - v.z) > T.reticleHorizM) return;
    this.whistled.add(p.key);
    this.sfx.play("skyhammerWhistle", { gain: 0.9 });
  }

  /** The own press of a Skyhammer was refused (no target / no sky). */
  itemRefused(): void {
    if (this.disposed) return;
    this.sfx.play("skyhammerRefuse");
  }

  private projectileLaunched(p: ProjectileView): void {
    const pos = { x: p.x, y: p.y, z: p.z };
    const mine = Math.hypot(p.x - this.view.renderPosition.x, p.z - this.view.renderPosition.z) < FLAT_POS_M + 2;
    const at = mine ? undefined : pos;
    const o = at ? { position: at } : {};
    if (mine && p.kind !== "dart") this.system.duckMusic(-4, 0.8); // your own launch punches through the music
    switch (p.kind) {
      case "dart":
        this.sfx.play("dartLaunch", { ...o, delay: 0 });
        break;
      case "hornet":
        this.sfx.play("hornetLaunch", o);
        break;
      case "chainshot":
        // the mortar-like launch thump (flat for your own); the whirl loop follows it
        this.sfx.play("chainLaunch", mine ? { gain: 1 } : o);
        break;
      case "grapple":
        break; // the pneumatic thump (grappleFire, at the launch) is its sound
      case "skyhammer": {
        // heard by the whole field: flat (no panner), a little quieter the further away but never faded to nothing
        const T = TUNING.weapons.skyhammer;
        const d = Math.hypot(p.x - this.view.renderPosition.x, p.z - this.view.renderPosition.z);
        const g = Math.max(T.launchFarGain, 1 - (1 - T.launchFarGain) * Math.min(1, d / T.launchHeardM));
        this.sfx.play("skyhammerLaunch", { gain: mine ? 1 : g });
        break;
      }
      default:
        this.sfx.play("missileLaunch", o);
    }
  }

  // ------------------------------------------------------------------ session hooks (same places as the particles)

  explosion(at: Vec3Like, scale: number): void {
    if (this.disposed) return;
    // the flash is seen at once, the sound travels: updateBlasts plays it when it reaches the listener
    if (!this.system.running) return;
    const b = { x: at.x, y: at.y, z: at.z, scale, t: this.time };
    if (!this.playBlast(b)) this.blasts.push(b);
  }

  /** The blasts whose sound is still on its way. */
  private updateBlasts(): void {
    let n = 0;
    for (const b of this.blasts) if (!this.playBlast(b)) this.blasts[n++] = b;
    this.blasts.length = n;
  }

  /** Plays the blast if its sound has reached the listener (who may have moved meanwhile); false while it has not. */
  private playBlast(b: { x: number; y: number; z: number; scale: number; t: number }): boolean {
    const { scale } = b;
    const d = Math.hypot(b.x - this.listenerPos.x, b.y - this.listenerPos.y, b.z - this.listenerPos.z);
    if (!soundArrived(this.time - b.t, d)) return false;
    for (const l of explosionLayers(scale, d))
      this.sfx.play(l.cue, { position: b, gain: l.gain, cutoff: l.cutoff, pitch: l.pitch });
    const size = explosionSize(scale);
    if (size === "big" && d < 120) this.system.duckMusic(-6, 1.6);
    else if (size === "medium" && d < 80) this.system.duckMusic(-4, 1.2); // missile hits nearby punch through the music
    return true;
  }

  bulletImpact(at: Vec3Like, onCar: boolean): void {
    if (this.disposed) return;
    const world: SfxCueId = this.terrain === "city" ? "bulletHitConcrete" : "bulletHitDirt";
    this.sfx.play(onCar ? "bulletHitCar" : world, { position: { x: at.x, y: at.y, z: at.z } });
  }

  shield(car: Car, slot: "front" | "rear", broke: boolean): void {
    if (this.disposed) return;
    const ram = slot === "front" && car.loadout.front?.id === "ramplate";
    const cue: SfxCueId = broke ? "shieldBreak" : ram ? "ramHit" : "shieldHit";
    this.playAt(car, cue);
  }

  /** A part came off `car` (v35 flying parts): a metal chip cue, or the glass shatter for a window. */
  partOff(car: Car, glass: boolean): void {
    if (this.disposed) return;
    this.playAt(car, glass ? "glassShatter" : "shieldBreak", 0.8, 0.9);
  }

  /** A repair kit was taken by `car` (spatial, so a rival's repair is heard nearby). */
  repair(car: Car): void {
    if (this.disposed) return;
    this.playAt(car, "repairKit");
  }

  puncture(at: Vec3Like): void {
    if (this.disposed) return;
    this.sfx.play("puncturePop", { position: { x: at.x, y: at.y, z: at.z } });
  }

  deploy(_owner: Car | null, kind: string, at: Vec3Like): void {
    if (this.disposed) return;
    const cue: SfxCueId =
      kind === "oil" ? "oilSplat" : kind === "spikes" ? "spikesDrop" : kind === "barrier" ? "barrierDrop" : "mineArm";
    this.sfx.play(cue, { position: { x: at.x, y: at.y, z: at.z } });
  }

  /**
   * Breakable-ice event (the race calls it when a hole changes phase; positional, like every other event hook):
   *   "crack"    the hole starts to crack (sharp snap, then a rumble that spreads)
   *   "open"     it breaks open (slab break and water slosh)
   *   "splash"   something fell in (a car-size splash)
   *   "refreeze" the hole is freezing over (slow soft crackle, ~5 s)
   *   "rim"      a car landed hard on an ice rim (deep boom)
   *   "sunk"     a car went under: `isViewCar` plays the muffled underwater cue flat, for anyone else a splash + bubbles
   */
  onIceEvent(kind: IceEventKind, x: number, y: number, z: number, isViewCar = false): void {
    if (this.disposed) return;
    const at = { x, y, z };
    for (const step of iceEventPlan(kind, isViewCar)) {
      this.sfx.play(
        step.cue,
        step.flat
          ? { gain: step.gain, delay: step.delay }
          : { position: { ...at }, gain: step.gain, delay: step.delay },
      );
    }
    const d = Math.hypot(x - this.listenerPos.x, y - this.listenerPos.y, z - this.listenerPos.z);
    if (kind === "sunk" && isViewCar) this.system.duckMusic(-6, 1.8);
    else if ((kind === "open" || kind === "crack") && d < 50) this.system.duckMusic(-3, 0.9);
  }

  /** The Smoke item dropped a burst at `at` (a trail puff is silent: the hiss of the canister is the burst's). */
  smokeDrop(at: Vec3Like, owner: Car | null): void {
    if (this.disposed) return;
    if (owner !== null && owner === this.view) this.sfx.play("smokeBurst", { gain: 0.9 });
    else this.sfx.play("smokeBurst", { position: { x: at.x, y: at.y, z: at.z } });
  }

  /** A Chain shot wrapped `car` (the clank at the car; flat for the view car's own wheels). */
  chainWrap(at: Vec3Like, car: Car): void {
    if (this.disposed) return;
    if (car === this.view) this.sfx.play("chainClank", { gain: 1 });
    else this.sfx.play("chainClank", { position: { x: at.x, y: at.y, z: at.z } });
  }

  /** The Grapple threw its bolt (a pneumatic thump at the front of `car`). */
  grappleFire(car: Car): void {
    if (this.disposed) return;
    this.playAt(car, "grappleFire");
  }

  /** A tether hooked on (spatial clank at the hook). */
  tetherHook(at: Vec3Like): void {
    if (this.disposed) return;
    this.sfx.play("tetherHook", { position: { x: at.x, y: at.y, z: at.z } });
  }

  /** A world-hazard cue (v31: train horn, crossing bell, jet, rockfall rumble / thud / shatter) at `at`. */
  worldCue(
    id: "trainHorn" | "crossingBell" | "jetPass" | "rockRumble" | "rockThud" | "rockShatter",
    at: Vec3Like,
  ): void {
    if (this.disposed) return;
    this.sfx.play(id, { position: { x: at.x, y: at.y, z: at.z } });
  }

  /** A tether broke (spatial snap at the middle of the cable). */
  tetherSnap(at: Vec3Like): void {
    if (this.disposed) return;
    this.sfx.play("tetherSnap", { position: { x: at.x, y: at.y, z: at.z } });
  }

  /** Tension whine of the view car's strongest tether, 0..1 of its force cap (0 = silent); once per frame. */
  tetherTension(level: number, dt: number): void {
    if (this.disposed) return;
    this.tetherLoop.set(
      level < 0.05 ? 0 : 0.25 + 0.75 * Math.min(1, level),
      dt,
      undefined,
      0.8 + 0.7 * Math.min(1, level),
    );
  }

  flare(car: Car): void {
    if (this.disposed) return;
    this.playAt(car, "flareLaunch");
    const back = {
      x: car.renderPosition.x - car.renderForward.x * 3,
      y: car.renderPosition.y + 0.5,
      z: car.renderPosition.z - car.renderForward.z * 3,
    };
    const h = this.sfx.loop("flareFizz", car === this.view ? { gain: 0.8 } : { position: back, gain: 0.8 });
    this.flareLoops.push({ h, until: this.time + 2.2 });
    if (this.flareLoops.length > 4) this.flareLoops.shift()!.h.stop(0.2);
  }

  // ------------------------------------------------------------------ race flow

  private get halted(): boolean {
    return alarmsHalted(this.system.isPaused, this.host.replica);
  }

  /** The Last car standing zone (v0.62): a cue when ZONE CLOSING IN starts, one when the shrink starts, and a pulse while the viewed
   *  car is outside it (the HUD's outsideM is the damage tick's own test, so the pulse stops the moment it is back in). */
  private updateZone(
    z: { phase: string; outsideM: number } | undefined,
    out: boolean,
    racing: boolean,
    t: number,
  ): void {
    const phase = z?.phase ?? "";
    if (this.prevZonePhase !== "" && phase !== this.prevZonePhase) {
      if (phase === "warning") this.sfx.play("zoneWarn");
      else if (phase === "closing") this.sfx.play("zoneClose");
    }
    this.prevZonePhase = phase;
    if (zoneAlarmOn(z, out, racing, this.halted) && t - this.zoneAlarmT >= 0.9) {
      this.zoneAlarmT = t;
      this.sfx.play("zoneAlarm");
    }
  }

  private updateFlow(f: RaceFlowState): void {
    const sfx = this.sfx;
    const t = this.time;
    if (this.flowResync) {
      // another car's readouts: no lap, place, gate or hit cue for the jump
      this.flowResync = false;
      this.prevLap = f.lap;
      this.prevPosition = f.position;
      this.prevWrongWay = f.wrongWay;
      this.prevMissed = f.missedCheckpoint;
      this.lastHealth = f.health;
    }
    if (f.phase === "countdown") {
      if (this.prevPhase !== "countdown" && this.prevPhase !== "") {
        this.finalLapSent = false; // restarted in place
        this.app.resetFinalLap();
      }
      const n = Math.ceil(f.countdown);
      if (this.prevCountdownInt < 0) this.system.duckMusic(-6, Math.max(1, f.countdown + 0.5));
      if (n !== this.prevCountdownInt && n >= 1 && n <= 3) sfx.play("countdownBeep", { pitch: 1 });
      this.prevCountdownInt = n;
    } else if (this.prevPhase === "countdown" && f.phase === "racing") {
      sfx.play("countdownGo");
      this.phaseRacingAt = t;
      this.prevCountdownInt = -1;
    }
    if (f.phase === "finished" && this.prevPhase !== "finished" && this.prevPhase !== "") sfx.play("raceFinish");
    if (this.prevLap >= 0 && f.lap > this.prevLap && f.phase !== "finished" && f.lap < f.totalLaps) {
      if (f.lap === f.totalLaps - 1) {
        sfx.play("finalLap");
        this.app.finalLap();
        this.finalLapSent = true;
      } else
        sfx.play(f.lastLap && f.lastLap.deltaToBest !== null && f.lastLap.deltaToBest < 0 ? "bestLap" : "lapComplete");
    }
    if (f.lap === f.totalLaps - 1 && f.totalLaps > 1 && !this.finalLapSent && this.prevLap >= 0) {
      this.finalLapSent = true;
      this.app.finalLap();
    }
    this.prevLap = f.lap;
    if (
      f.phase === "racing" &&
      this.prevPosition > 0 &&
      f.position !== this.prevPosition &&
      t - this.lastPlaceT > 2 &&
      t - this.phaseRacingAt > 3
    ) {
      sfx.play(f.position < this.prevPosition ? "placeGained" : "placeLost");
      this.lastPlaceT = t;
    }
    this.prevPosition = f.position;
    if (f.wrongWay && !this.prevWrongWay) sfx.play("wrongWay");
    if (f.missedCheckpoint && !this.prevMissed) sfx.play("missedGate");
    const arena = f.arena;
    if (arena) {
      // the last two cars: the final-lap sting; out of lives: the missed-gate buzz
      if (arena.mode === "lastStanding" && arena.aliveCount === 2 && this.prevAlive > 2) sfx.play("finalLap");
      if (arena.out && !this.prevOut) sfx.play("missedGate");
      this.prevAlive = arena.aliveCount;
      this.prevOut = arena.out;
      this.updateZone(arena.zone, arena.out, f.phase === "racing", t);
    }
    if (f.stuckHint && !this.prevStuck) sfx.play("stuckPing");
    const resetArmed = (f.resetArmLeft ?? 0) > 0;
    if (resetArmed && !this.prevResetArmed) sfx.play("resetArm");
    this.prevResetArmed = resetArmed;
    // the idle warning: one warning cue when it appears (the count ticks silently)
    const idleWarn = !!f.idleWarning;
    if (idleWarn && !this.prevIdleWarn) sfx.play("missedGate");
    this.prevIdleWarn = idleWarn;
    this.prevWrongWay = f.wrongWay;
    this.prevMissed = f.missedCheckpoint;
    this.prevStuck = f.stuckHint;
    this.prevPhase = f.phase;
    if (this.lastHealth >= 0 && f.health < this.lastHealth - 0.5) this.lastHitT = t;
    this.lastHealth = f.health;
  }

  /**
   * Race intensity 0..1 for the music: 0.3 base; +0.3 when another racer is within 40 m (or 1.5 s of travel) of the view car;
   * +0.2 under fire (a missile warning or hit points lost in the last 3 s); at least 0.75 on the last lap.
   */
  private intensity(f: RaceFlowState): number {
    if (f.phase === "finished") return 0.2;
    let x = 0.3;
    const v = this.view;
    const reach = Math.max(40, 1.5 * Math.hypot(v.renderVelocity.x, v.renderVelocity.z));
    for (let i = 0; i < this.racers.length; i++) {
      if (i === this.viewIndex) continue;
      const c = this.racers[i]!;
      if (c.wrecked) continue;
      if (Math.hypot(c.renderPosition.x - v.renderPosition.x, c.renderPosition.z - v.renderPosition.z) < reach) {
        x += 0.3;
        break;
      }
    }
    if (f.incoming || this.time - this.lastHitT < HIT_MEMORY_S) x += 0.2;
    if (f.totalLaps > 0 && f.lap >= f.totalLaps - 1 && f.phase !== "countdown") x = Math.max(x, 0.75);
    return Math.min(1, x);
  }

  // ------------------------------------------------------------------ stats, teardown

  stats(): {
    engines: number;
    loops: number;
    motors: number;
    enginePool: { size: number; idle: number; grown: number };
    prepared: RaceAudio["prepared"];
  } {
    let loops = 0;
    for (const L of this.loops) {
      for (const s of [
        L.squeal,
        L.scrub,
        L.iceHiss,
        L.wetHiss,
        L.boost,
        L.wreck,
        L.flap,
        L.scrape,
        L.gatling,
        ...(L.wind ? [L.wind] : []),
        ...ROLL_CUES.map((c) => L.roll[c]),
      ])
        if (s.running) loops++;
    }
    return {
      engines: this.engines.size + this.dying.length,
      loops,
      motors: this.motors.size,
      enginePool: { size: this.pool.size, idle: this.pool.idle, grown: this.pool.grown },
      prepared: this.prepared,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const e of this.engines.values()) {
      if (e.pooled) continue; // the pool disposes its voices
      e.voice.dispose();
      this.app.live.engineVoices--;
    }
    this.engines.clear();
    for (const e of this.dying) {
      if (e.pooled) continue;
      e.voice.dispose();
      this.app.live.engineVoices--;
    }
    this.dying.length = 0;
    this.pool.dispose();
    for (const L of this.loops) this.stopLoops(L);
    for (const L of this.loops) {
      L.wind?.stop(0.05);
    }
    this.rainBed?.stop(0.1);
    this.rainRoof?.stop(0.1);
    this.warningLoop.stop(0.05);
    this.tetherLoop.stop(0.05);
    for (const m of this.motors.values()) m.loop.stop(0.05);
    this.motors.clear();
    this.blasts.length = 0;
    for (const f of this.flareLoops) f.h.stop(0.05);
    this.flareLoops.length = 0;
    this.ambience?.dispose();
    this.ambience = null;
    this.system.setTunnelMix({ wet: 0, ambience: 1, music: 1 }); // leave the shared buses as we found them
    this.sfx.dispose();
    this.app.live.raceViews--;
  }
}

const AXIS_Z = new Vector3(0, 0, 1);
const INERT_LOOP: LoopHandle = {
  setGain() {},
  setRate() {},
  setPosition() {},
  setFilter() {},
  stop() {},
  active: false,
};

/** CPU budget of one slice while the cues render during the load. */
const PREPARE_SLICE_MS = 8;
