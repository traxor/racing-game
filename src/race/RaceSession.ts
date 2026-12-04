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
import type { RaceResult } from "../app/AppState";
import { TUNING } from "../config/tuning";
import { initPhysics, stepPhysics } from "../core/Physics";
import { createEnvironment } from "../effects/Environment";
import type { Environment } from "../effects/Environment";
import { Particles } from "../effects/Particles";
import { PostProcessing } from "../effects/PostProcessing";
import { applyRenderScale } from "../effects/RenderScale";
import { Input } from "../input/Input";
import type { MapDefinition } from "../maps/types";
import { BoostPad } from "../pickups/BoostPad";
import { useHeldItem } from "../pickups/ItemTypes";
import { PickupBox } from "../pickups/PickupBox";
import { Track } from "../track/Track";
import { NEUTRAL_INPUT } from "../types";
import type { DebugApi, GameContext, InputState, Spot } from "../types";
import { Hud } from "../ui/hud/Hud";
import { Car } from "../vehicle/Car";
import { CarCamera } from "../vehicle/CarCamera";
import type { Weapon } from "../weapons/Weapon";
import { autopilotInput } from "./Autopilot";
import { createDebugApi } from "./DebugApi";
import type { DebugHost } from "./DebugApi";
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
  private finishReported = false;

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
  private post: PostProcessing | null = null;
  private scenery: { dispose(): void } | null = null;
  private trackDressing: { dispose(): void } | null = null;
  private ownedAssets: AssetLibrary | null = null;
  private readonly assetsOpt: AssetLibrary | undefined;
  private boostSmooth = 0;

  private constructor(opts: RaceSessionOptions) {
    this.engine = opts.engine;
    this.headless = !!opts.headless;
    this.graphics = opts.graphics;
    this.map = opts.map;
    this.assetsOpt = opts.assets;
    this.laps = opts.laps ?? opts.map.defaultLaps;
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
    this.player = new Car(scene, {
      name: "player",
      spot: this.track.spawn,
      color: PLAYER_COLOR,
      isPlayer: true,
    });
    this.cars.push(this.player);
    this.track.dummySpots.forEach((spot, i) => {
      this.cars.push(
        new Car(scene, { name: `dummy${i + 1}`, spot, color: DUMMY_COLORS[i % DUMMY_COLORS.length]!, isPlayer: false }),
      );
    });
    for (const c of this.cars) this.bodyToCar.set(c.body, c);
    if (this.env) for (const c of this.cars) c.setPaintEnvScale(this.env.paintEnvScale);

    for (const p of this.track.pickupSpots) this.pickups.push(new PickupBox(this, p));
    for (const s of this.track.boostPadSpots) this.boostPads.push(new BoostPad(this, s));
    this.raceManager = new RaceManager(this.track, this.cars, this.laps);

    if (!this.headless) {
      this.input = new Input();
      this.chase = new CarCamera(scene, this.player);
      scene.activeCamera = this.chase.camera;
      for (const c of this.cars) this.particles!.attachCar(c);
      const casters = [...this.track.shadowCasters];
      for (const c of this.cars) casters.push(...c.meshes);
      this.env!.addShadowCasters(casters);
      await this.buildScenery(scene, g);
      if (g.post) this.post = new PostProcessing(scene, this.chase.camera, g);
      this.hud = new Hud(scene);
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
    let input: InputState;
    if (this.autopilot) input = autopilotInput(this.player, this.track, this.autopilotSpeedKmh);
    else if (this.inputOverride) input = { ...NEUTRAL_INPUT, ...this.inputOverride };
    else if (this.input) input = this.input.poll();
    else input = { ...NEUTRAL_INPUT };

    // 2. rising edges
    if (input.useItem && !this.prevUse) useHeldItem(this, this.player);
    if (input.reset && !this.prevReset) this.resetPlayerToTrack();
    this.prevUse = input.useItem;
    this.prevReset = input.reset;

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
    for (const car of this.cars) car.postPhysics();
    this.raceManager.update(dt);
    this.time += dt;
    this.tickCount++;
    this.checkFinish();
  }

  private checkFinish(): void {
    if (this.finishReported || !this.raceManager.finished(this.player)) return;
    this.finishReported = true;
    this.onFinished.notifyObservers({
      totalTime: this.raceManager.finishTime(this.player) ?? this.time,
      lapTimes: [...this.raceManager.lapTimes(this.player)],
      position: this.raceManager.finishPosition(this.player),
    });
  }

  private resetPlayerToTrack(): void {
    const n = this.track.nearest(this.player.position);
    const p = this.track.waypoints[n.index]!;
    this.player.teleport({ position: new Vector3(p.x, p.y, p.z), heading: n.heading }, 0);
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
    this.particles?.update(dt);
    this.boostSmooth += ((this.player.boosting ? 1 : 0) - this.boostSmooth) * Math.min(1, dt * 6);
    this.post?.setBoost(this.boostSmooth);
    this.hud?.update({
      speedKmh: this.player.speedKmh,
      item: this.player.heldItem,
      boosting: this.player.boosting,
      lap: this.raceManager.lap(this.player),
      totalLaps: this.laps,
      position: this.raceManager.position(this.player),
      totalCars: this.cars.length,
      fps: this.engine.getFps(),
    });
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
    this.post?.dispose();
    this.particles?.dispose();
    this.scenery?.dispose();
    this.trackDressing?.dispose();
    this.ownedAssets?.dispose();
    this.env?.dispose();
    this.onFinished.clear();
    this.scene.dispose();
  }

  // ------------------------------------------------------------------ debug host

  private resetAll(): void {
    for (const w of this.weapons) w.dispose();
    this.weapons = [];
    this.track.dummySpots.forEach((spot, i) => this.cars[i + 1]!.teleport(spot, 0));
    this.player.teleport(this.track.spawn, 0);
    for (const c of this.cars) {
      c.heldItem = null;
      c.hitCount = 0;
    }
    for (const p of this.pickups) p.reset();
    for (const b of this.boostPads) b.reset();
    this.time = 0;
    this.tickCount = 0;
    this.rngFn = mulberry32(TUNING.sim.rngSeed);
    this.inputOverride = null;
    this.autopilot = false;
    this.autopilotSpeedKmh = TUNING.autopilot.targetSpeedKmh;
    this.prevUse = false;
    this.prevReset = false;
    this.sim.reset();
    this.raceManager.reset();
    this.finishReported = false;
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
      step: () => s.tick(),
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
      teleportPlayer: (spot: Spot, speedMs) => {
        s.player.teleport(spot, speedMs);
        s.chase?.snap();
      },
      reset: () => s.resetAll(),
    };
  }
}
