// RaceSession: one race = one Scene. Wires all systems together and implements GameContext.
// Fixed-timestep sim (see docs/PLAN.md "Sim architecture"); presentation is browser-only.
// The App owns the render loop and calls frame(dt); headless callers drive debug.advance().
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Observable } from "@babylonjs/core/Misc/observable";
import { Scene } from "@babylonjs/core/scene";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine";
import type { PhysicsBody } from "@babylonjs/core/Physics/v2/physicsBody";
import type { GraphicsConfig } from "../app/GraphicsConfig";
import type { AssetLibrary } from "../assets/AssetLibrary";
import type { RaceResult, Standing } from "../app/AppState";
import { TUNING } from "../config/tuning";
import { initPhysics, stepPhysics } from "../core/Physics";
import { createEnvironment } from "../effects/Environment";
import type { Environment } from "../effects/Environment";
import { Particles } from "../effects/Particles";
import { SkidMarks } from "../effects/SkidMarks";
import { PostProcessing } from "../effects/PostProcessing";
import { applyRenderScale } from "../effects/RenderScale";
import { Input } from "../input/Input";
import type { MapDefinition } from "../maps/types";
import { BoostPad } from "../pickups/BoostPad";
import { useHeldItem } from "../pickups/ItemTypes";
import { PickupBox } from "../pickups/PickupBox";
import type { Scenery } from "../scenery/Scenery";
import { Track } from "../track/Track";
import { NEUTRAL_INPUT } from "../types";
import type { DebugApi, GameContext, InputState, ResetOptions, Spot } from "../types";
import { Hud } from "../ui/hud/Hud";
import type { HudOptions } from "../ui/hud/Hud";
import { Car } from "../vehicle/Car";
import { CarCamera } from "../vehicle/CarCamera";
import type { CarEnvironment } from "../vehicle/Damage";
import type { Weapon } from "../weapons/Weapon";
import { CheckpointGates } from "./CheckpointGates";
import { autopilotInput } from "./Autopilot";
import { createDebugApi } from "./DebugApi";
import type { DebugHost } from "./DebugApi";
import { PLAYER_NAME, driverName } from "./drivers";
import { RaceClock } from "./RaceClock";
import { RaceManager } from "./RaceManager";
import { SimLoop } from "./SimLoop";

export type { AssetLibrary };

export interface RaceSessionOptions {
  engine: AbstractEngine;
  map: MapDefinition;
  /** HEADLESS_GRAPHICS in the sim. */
  graphics: GraphicsConfig;
  /** Default map.defaultLaps. */
  laps?: number;
  headless?: boolean;
  wasmBinary?: ArrayBuffer;
  /** Browser: shared asset cache across races (created per session when absent). */
  assets?: AssetLibrary;
}

/** The HUD edge glow starts this far from the boundary, metres. */
const BOUNDARY_GLOW_M = 5;

// Paint albedo is linear: these are deep, saturated colours (the HDR reflection and the sun lift them a lot).
const PLAYER_COLOR = new Color3(0.012, 0.08, 0.55);
const DUMMY_COLORS = [new Color3(0.6, 0.06, 0.04), new Color3(0.75, 0.45, 0.02), new Color3(0.05, 0.4, 0.12)];

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class RaceSession implements GameContext {
  static async create(opts: RaceSessionOptions): Promise<RaceSession> {
    const session = new RaceSession(opts);
    await session.init(opts.wasmBinary);
    return session;
  }

  readonly scene: Scene;
  readonly debug: DebugApi;
  /** Fired once when the player completes the configured lap count. */
  readonly onFinished = new Observable<RaceResult>();
  readonly map: MapDefinition;
  readonly laps: number;

  // GameContext (assigned in init)
  track!: Track;
  cars: Car[] = [];
  player!: Car;
  particles: Particles | null = null;
  skidMarks: SkidMarks | null = null;
  time = 0;

  private readonly engine: AbstractEngine;
  private readonly headless: boolean;
  private readonly graphics: GraphicsConfig;
  private readonly sim: SimLoop;
  private tickCount = 0;
  private rngFn: () => number = mulberry32(TUNING.sim.rngSeed);
  private weapons: Weapon[] = [];
  private pickups: PickupBox[] = [];
  private boostPads: BoostPad[] = [];
  private raceManager!: RaceManager;
  private bodyToCar = new Map<PhysicsBody, Car>();
  private readonly clock = new RaceClock();
  private result: RaceResult | null = null;
  private totalLaps: number;

  // input state
  private inputOverride: Partial<InputState> | null = null;
  private autopilot = false;
  private autopilotSpeedKmh = TUNING.autopilot.targetSpeedKmh;
  private prevUse = false;
  private prevReset = false;
  private paused = false;
  private disposed = false;
  private cameraSnapped = false;

  // browser-only
  private input: Input | null = null;
  private env: Environment | null = null;
  private chase: CarCamera | null = null;
  private hud: Hud | null = null;
  private gates: CheckpointGates | null = null;
  private post: PostProcessing | null = null;
  private scenery: Scenery | null = null;
  private trackDressing: { dispose(): void } | null = null;
  private ownedAssets: AssetLibrary | null = null;
  private readonly assetsOpt: AssetLibrary | undefined;
  private boostSmooth = 0;
  private readonly fadeFocus = new Vector3();

  private constructor(opts: RaceSessionOptions) {
    this.engine = opts.engine;
    this.headless = !!opts.headless;
    this.graphics = opts.graphics;
    this.map = opts.map;
    this.assetsOpt = opts.assets;
    this.laps = opts.laps ?? opts.map.defaultLaps;
    this.totalLaps = this.laps;
    this.scene = new Scene(opts.engine);
    this.sim = new SimLoop(() => this.tick());
    this.debug = createDebugApi(this.makeDebugHost());
  }

  private async init(wasmBinary?: ArrayBuffer): Promise<void> {
    const scene = this.scene;
    const g = this.graphics;
    await initPhysics(scene, wasmBinary);

    // Browser presentation that must exist before other materials render.
    if (!this.headless) {
      applyRenderScale(this.engine, g.renderScale);
      this.env = createEnvironment(scene, g, this.map.theme);
      this.particles = new Particles(scene, g);
    }

    // Headless skips render-only track meshes; the physics (colliders) is identical.
    this.track = new Track(scene, this.map, { lite: this.headless });
    const track = this.track;
    const env: CarEnvironment = {
      waterLevel: this.map.terrain.waterLevel,
      groundHeight: (x, z, nearY) => track.heightAt(x, z, nearY),
    };
    this.player = new Car(scene, {
      name: "player",
      spot: this.track.spawn,
      color: PLAYER_COLOR,
      isPlayer: true,
      env,
    });
    this.cars.push(this.player);
    this.track.dummySpots.forEach((spot, i) => {
      this.cars.push(
        new Car(scene, { name: `dummy${i + 1}`, spot, color: DUMMY_COLORS[i % DUMMY_COLORS.length]!, isPlayer: false, env }),
      );
    });
    for (const c of this.cars) this.bodyToCar.set(c.body, c);
    if (this.env) for (const c of this.cars) c.setPaintEnvScale(this.env.paintEnvScale);

    for (const p of this.track.pickupSpots) this.pickups.push(new PickupBox(this, p));
    for (const s of this.track.boostPadSpots) this.boostPads.push(new BoostPad(this, s));
    this.raceManager = new RaceManager(this.track, this.cars, this.laps);
    // same state as reset({ countdown: !headless })
    this.clock.reset(this.headless ? 0 : TUNING.race.countdownSeconds);

    if (!this.headless) {
      this.input = new Input();
      this.chase = new CarCamera(scene, this.player);
      scene.activeCamera = this.chase.camera;
      for (const c of this.cars) this.particles!.attachCar(c);
      if (g.skidMarks) this.skidMarks = new SkidMarks(scene, this.cars, this.map.terrain.surface);
      const casters = [...this.track.shadowCasters];
      for (const c of this.cars) casters.push(...c.meshes);
      this.env!.addShadowCasters(casters);
      await this.buildScenery(scene, g);
      if (g.post) this.post = new PostProcessing(scene, this.chase.camera, g);
      this.hud = new Hud(scene, this.hudOptions());
      this.gates = new CheckpointGates(scene, this.track);
    }
  }

  /** Browser only: PBR materials for the track meshes and the trees/rocks/grass. Failures are logged, never fatal. */
  private async buildScenery(scene: Scene, g: GraphicsConfig): Promise<void> {
    try {
      const [{ AssetLibrary }, { dressTrack }, { buildScenery }] = await Promise.all([
        import("../assets/AssetLibrary"),
        import("../scenery/TrackMaterials"),
        import("../scenery/Scenery"),
      ]);
      if (this.disposed) return;
      let assets = this.assetsOpt;
      if (!assets) assets = this.ownedAssets = new AssetLibrary();
      this.trackDressing = await dressTrack(scene, this.track.visuals, this.map, g, assets);
      if (this.disposed) return;
      const scenery = await buildScenery(scene, this.track, this.map, g, assets);
      if (this.disposed) {
        scenery.dispose();
        return;
      }
      this.scenery = scenery;
      scenery.setShadowGenerator(this.env?.shadows ?? null);
    } catch (e) {
      console.error("[RaceSession] scenery/materials failed; continuing with placeholder visuals", e);
    }
  }

  // ------------------------------------------------------------------ GameContext

  rng(): number {
    return this.rngFn();
  }
  carFromBody(body: PhysicsBody): Car | undefined {
    return this.bodyToCar.get(body);
  }
  spawnWeapon(weapon: Weapon): void {
    this.weapons.push(weapon);
  }
  shakeCamera(amount: number): void {
    this.chase?.shake(amount);
  }
  racePosition(car: Car): number {
    return this.raceManager.position(car);
  }

  // ------------------------------------------------------------------ sim

  /** One fixed step. */
  private tick(): void {
    const dt = TUNING.sim.fixedDt;

    // 1. input
    const phase = this.clock.phase;
    let input: InputState;
    if (this.autopilot) input = autopilotInput(this.player, this.track, this.autopilotSpeedKmh);
    else if (this.inputOverride) input = { ...NEUTRAL_INPUT, ...this.inputOverride };
    else if (phase === "finished")
      input = autopilotInput(this.player, this.track, TUNING.autopilot.targetSpeedKmh * TUNING.race.coolDownSpeedFactor);
    else if (this.input) input = this.input.poll();
    else input = { ...NEUTRAL_INPUT };
    const raw = input;
    // Both pedals = the vehicle's "hold" state; brake alone would reverse once the car is at rest.
    if (phase === "countdown") input = { ...NEUTRAL_INPUT, throttle: 1, brake: 1 };

    // 2. rising edges (ignored in the countdown and after the finish, but still tracked, so a button
    // held through GO does not fire on GO)
    if (phase === "racing") {
      if (raw.useItem && !this.prevUse && !this.player.wrecked) useHeldItem(this, this.player);
      if (raw.reset && !this.prevReset && !this.player.wrecked) this.resetPlayerToTrack();
    }
    this.prevUse = raw.useItem;
    this.prevReset = raw.reset;

    // 3. cars
    for (const car of this.cars) car.update(dt, car === this.player ? input : NEUTRAL_INPUT);

    // 4. pickups, pads, weapons
    for (const p of this.pickups) p.update(dt);
    for (const b of this.boostPads) b.update(dt);
    for (const w of [...this.weapons]) w.update(dt);
    if (this.weapons.some((w) => w.done)) {
      const alive: Weapon[] = [];
      for (const w of this.weapons) {
        if (w.done) w.dispose();
        else alive.push(w);
      }
      this.weapons = alive;
    }

    // 5. physics
    stepPhysics(this.scene, dt);

    // 6. post
    for (const car of this.cars) car.postPhysics(dt);
    for (const car of this.cars) if (car.wreckOver(dt)) this.respawnWrecked(car);
    this.clock.advance(dt);
    if (phase !== "countdown") this.raceManager.update(dt);
    this.time += dt;
    this.tickCount++;
    this.checkFinish();
  }

  private checkFinish(): void {
    const clock = this.clock;
    if (clock.phase === "racing") {
      const t = this.raceManager.finishTime(this.player);
      if (t !== null) clock.finish(t);
    }
    if (clock.phase !== "finished" || this.result || !clock.finishDelayElapsed(TUNING.race.finishDelaySeconds)) return;
    this.result = this.buildResult();
    this.onFinished.notifyObservers(this.result);
  }

  private buildResult(): RaceResult {
    const rm = this.raceManager;
    const entries = this.cars.map((car, i) => {
      const laps = rm.lapTimes(car);
      return {
        car,
        name: car === this.player ? PLAYER_NAME : driverName(i - 1),
        finishTime: rm.finishTime(car),
        progress: rm.progress(car),
        bestLap: laps.length ? Math.min(...laps) : null,
        index: i,
      };
    });
    entries.sort((a, b) => {
      if (a.finishTime !== null && b.finishTime !== null) return a.finishTime - b.finishTime || a.index - b.index;
      if (a.finishTime !== null) return -1;
      if (b.finishTime !== null) return 1;
      return b.progress - a.progress || a.index - b.index;
    });
    const winnerTime = entries[0]?.finishTime ?? null;
    const standings: Standing[] = entries.map((e, i) => {
      const finished = e.finishTime !== null;
      let gap = "DNF";
      if (finished) gap = i === 0 || winnerTime === null ? "" : `+${(e.finishTime! - winnerTime).toFixed(3)}`;
      return {
        name: e.name,
        isPlayer: e.car === this.player,
        position: i + 1,
        finished,
        totalTime: e.finishTime,
        bestLap: e.bestLap,
        lapsCompleted: rm.lap(e.car),
        gap,
      };
    });
    const lapTimes = [...rm.lapTimes(this.player)];
    return {
      mapId: this.map.id,
      laps: this.totalLaps,
      totalTime: rm.finishTime(this.player) ?? this.clock.raceTime,
      lapTimes,
      bestLap: lapTimes.length ? Math.min(...lapTimes) : this.clock.raceTime,
      position: standings.find((x) => x.isPlayer)?.position ?? 1,
      standings,
    };
  }

  private hudOptions(): HudOptions {
    const css = (c: Color3): string => c.toGammaSpace().toHexString();
    return {
      waypoints: this.track.waypoints,
      bridges: this.map.bridges ?? [],
      waypointStep: this.track.length / this.track.waypoints.length,
      roadHalfWidth: this.track.halfWidth,
      boundary: this.track.boundary,
      checkpoints: this.track.checkpoints,
      boostPads: this.track.boostPadSpots,
      pickups: this.pickups,
      cars: this.cars.map((car, i) => ({
        car,
        isPlayer: car === this.player,
        color: css(car === this.player ? PLAYER_COLOR : DUMMY_COLORS[(i - 1) % DUMMY_COLORS.length]!),
      })),
    };
  }

  private hudState(): Parameters<Hud["update"]>[0] {
    const rm = this.raceManager;
    const clock = this.clock;
    const laps = rm.lapTimes(this.player);
    const finishTime = clock.phase === "finished" ? rm.finishTime(this.player) : null;
    let lapTime = 0;
    if (clock.phase === "racing") lapTime = clock.raceTime - rm.lapStart(this.player);
    else if (clock.phase === "finished") lapTime = laps[laps.length - 1] ?? 0;
    let lastLap = null;
    if (laps.length > 0) {
      const prev = laps.slice(0, -1);
      lastLap = {
        index: laps.length,
        time: laps[laps.length - 1]!,
        completedAt: rm.lapStart(this.player),
        deltaToBest: prev.length ? laps[laps.length - 1]! - Math.min(...prev) : null,
      };
    }
    return {
      speedKmh: this.player.speedKmh,
      health: this.player.health,
      maxHealth: TUNING.damage.maxHealth,
      wrecked: this.player.wrecked,
      wreckRespawnIn: this.player.wrecked ? this.player.hp.wreckLeft : 0,
      waterDepth: this.player.waterDepth,
      item: this.player.heldItem,
      boosting: this.player.boosting,
      lap: rm.lap(this.player),
      totalLaps: this.totalLaps,
      position: rm.position(this.player),
      totalCars: this.cars.length,
      fps: this.engine.getFps(),
      phase: clock.phase,
      countdown: clock.countdownLeft,
      raceTime: clock.raceTime,
      lapTime,
      bestLap: laps.length ? Math.min(...laps) : null,
      lastLap,
      finishTime,
      nextCheckpoint: rm.nextCheckpoint(this.player),
      missedCheckpoint: rm.missed(this.player),
      wrongWay: rm.wrongWay(this.player),
      checkpoint: rm.lastGateEvent(this.player),
      boundaryGlow: this.boundaryGlow(),
    };
  }

  /** 0..1 within BOUNDARY_GLOW_M of the invisible boundary (distance from the road edge = boundary.distance). */
  private boundaryGlow(): number {
    const p = this.player.position;
    const left = this.map.boundary.distance - this.track.distanceToRoad(p.x, p.z);
    return Math.min(Math.max(1 - left / BOUNDARY_GLOW_M, 0), 1);
  }

  /** A wreck is over: back on the road with full health (player: last passed checkpoint, dummies: their spot). */
  private respawnWrecked(car: Car): void {
    if (car === this.player) this.resetPlayerToTrack();
    else car.teleport(car.spot, 0);
    car.restore();
  }

  private resetPlayerToTrack(): void {
    // back onto the road at the last gate passed in order (the start grid before the first gate)
    const gate = this.track.checkpoints[this.raceManager.lastPassedCheckpoint(this.player)];
    const spot: Spot = gate
      ? { position: new Vector3(gate.x, gate.y, gate.z), heading: gate.heading }
      : this.track.spawn;
    this.player.teleport(spot, 0);
    this.raceManager.respawned(this.player);
    this.chase?.snap();
  }

  // ------------------------------------------------------------------ frame

  /** Called by the App's render loop: sim ticks (unless paused), visuals, render. */
  frame(dt: number): void {
    if (this.disposed) return;
    if (this.paused) this.sim.reset();
    else this.sim.update(dt);

    for (const car of this.cars) car.updateVisuals(dt);
    if (!this.cameraSnapped) {
      // first frame of a session: sit behind the car right away instead of easing in from wherever the
      // camera was constructed (it can be far off before the first physics step has run)
      this.cameraSnapped = true;
      this.chase?.snap();
    }
    this.chase?.update(dt);
    // trees/rocks between the chase camera and the car fade out (camera only: colliders and shadows stay)
    if (this.chase) {
      const p = this.player.position;
      this.fadeFocus.set(p.x, p.y + 0.8, p.z);
      this.scenery?.setCameraFade(this.fadeFocus, this.chase.camera.position);
    }
    this.particles?.update(dt);
    this.skidMarks?.update(this.time);
    this.boostSmooth += ((this.player.boosting ? 1 : 0) - this.boostSmooth) * Math.min(1, dt * 6);
    this.post?.setBoost(this.boostSmooth);
    this.gates?.setNext(this.raceManager.nextCheckpoint(this.player), this.raceManager.missed(this.player));
    this.gates?.update(this.time);
    this.hud?.update(this.hudState());
    this.scene.render();
  }

  /** Debug: render one frame immediately, without waiting for requestAnimationFrame. */
  renderNow(dt = TUNING.sim.fixedDt): void {
    if (!this.headless) this.frame(dt);
  }

  /** Paused: no sim ticks (time and physics freeze), the scene still renders. */
  setPaused(paused: boolean): void {
    this.paused = paused;
    this.sim.reset();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const w of this.weapons) w.dispose();
    this.weapons = [];
    this.input?.dispose();
    this.hud?.dispose();
    this.gates?.dispose();
    this.post?.dispose();
    this.particles?.dispose();
    this.skidMarks?.dispose();
    this.scenery?.dispose();
    this.trackDressing?.dispose();
    this.ownedAssets?.dispose();
    this.env?.dispose();
    this.onFinished.clear();
    this.scene.dispose();
  }

  // ------------------------------------------------------------------ debug host

  private resetAll(opts: ResetOptions = {}): void {
    for (const w of this.weapons) w.dispose();
    this.weapons = [];
    this.track.dummySpots.forEach((spot, i) => this.cars[i + 1]!.teleport(spot, 0));
    this.player.teleport(this.track.spawn, 0);
    for (const c of this.cars) {
      c.heldItem = null;
      c.hitCount = 0;
      c.restore();
    }
    for (const p of this.pickups) p.reset();
    for (const b of this.boostPads) b.reset();
    this.skidMarks?.clear();
    this.time = 0;
    this.tickCount = 0;
    this.rngFn = mulberry32(TUNING.sim.rngSeed);
    this.inputOverride = null;
    this.autopilot = false;
    this.autopilotSpeedKmh = TUNING.autopilot.targetSpeedKmh;
    this.prevUse = false;
    this.prevReset = false;
    this.sim.reset();
    this.totalLaps = opts.laps ?? this.laps;
    this.raceManager.setTotalLaps(this.totalLaps);
    this.raceManager.reset();
    this.clock.reset(opts.countdown ? TUNING.race.countdownSeconds : 0);
    this.result = null;
    this.chase?.snap();
  }

  private makeDebugHost(): DebugHost {
    // eslint-disable-next-line @typescript-eslint/no-this-alias -- getters in the literal need the session
    const s = this;
    return {
      mapId: this.map.id,
      engineName: this.headless ? "null" : this.engine.isWebGPU ? "webgpu" : "webgl2",
      headless: this.headless,
      get track() {
        return s.track;
      },
      get cars() {
        return s.cars;
      },
      get player() {
        return s.player;
      },
      get pickups() {
        return s.pickups;
      },
      get boostPads() {
        return s.boostPads;
      },
      time: () => s.time,
      tickCount: () => s.tickCount,
      weaponCount: () => s.weapons.length,
      playerLap: () => s.raceManager.lap(s.player),
      nextCheckpoint: () => s.raceManager.nextCheckpoint(s.player),
      checkpointCount: () => s.raceManager.checkpointCount,
      missedCheckpoint: () => s.raceManager.missed(s.player),
      wrongWay: () => s.raceManager.wrongWay(s.player),
      step: () => s.tick(),
      setHealth: (hp) => s.player.setHealth(hp),
      setInputOverride: (input) => {
        s.inputOverride = input;
      },
      setAutopilot: (on, targetSpeedKmh) => {
        s.autopilot = on;
        s.autopilotSpeedKmh = targetSpeedKmh;
      },
      setRealtime: (on) => {
        s.sim.realtime = on;
      },
      teleportPlayer: (spot: Spot, speedMs, keepRaceState) => {
        s.player.teleport(spot, speedMs);
        s.raceManager.resync(s.player, keepRaceState);
        s.chase?.snap();
      },
      phase: () => s.clock.phase,
      countdown: () => s.clock.countdownLeft,
      raceTime: () => s.clock.raceTime,
      totalLaps: () => s.totalLaps,
      result: () => s.result,
      reset: (opts) => s.resetAll(opts),
    };
  }
}
