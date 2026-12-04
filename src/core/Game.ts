// Game: owns the scene and render loop; wires all systems together and implements GameContext.
// Fixed-timestep sim (see docs/PLAN.md "Sim architecture"); presentation is browser-only.
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Scene } from "@babylonjs/core/scene";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine";
import type { PhysicsBody } from "@babylonjs/core/Physics/v2/physicsBody";
import { TUNING } from "../config/tuning";
import { createEnvironment } from "../effects/Environment";
import type { Environment } from "../effects/Environment";
import { Particles } from "../effects/Particles";
import { PostProcessing } from "../effects/PostProcessing";
import { Input } from "../input/Input";
import { BoostPad } from "../pickups/BoostPad";
import { useHeldItem } from "../pickups/ItemTypes";
import { PickupBox } from "../pickups/PickupBox";
import { Track } from "../track/Track";
import { NEUTRAL_INPUT } from "../types";
import type { CarSnapshot, DebugApi, DebugSnapshot, GameContext, InputState, ItemId } from "../types";
import { Hud } from "../ui/Hud";
import { Car } from "../vehicle/Car";
import { CarCamera } from "../vehicle/CarCamera";
import type { Weapon } from "../weapons/Weapon";
import { initPhysics, stepPhysics } from "./Physics";
import { RaceManager } from "./RaceManager";

export interface GameOptions {
  engine: AbstractEngine;
  headless?: boolean;
  wasmBinary?: ArrayBuffer;
}

const MAX_TICKS_PER_FRAME = 4;
const DUMMY_COLORS = [new Color3(0.8, 0.15, 0.12), new Color3(0.9, 0.7, 0.1), new Color3(0.15, 0.6, 0.3)];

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

function wrapAngle(a: number): number {
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a < -Math.PI) a += 2 * Math.PI;
  return a;
}

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

export class Game implements GameContext {
  static async create(opts: GameOptions): Promise<Game> {
    const game = new Game(opts);
    await game.init(opts.wasmBinary);
    return game;
  }

  readonly scene: Scene;
  readonly debug: DebugApi;

  // GameContext (assigned in init)
  track!: Track;
  cars: Car[] = [];
  player!: Car;
  particles: Particles | null = null;
  time = 0;

  private readonly engine: AbstractEngine;
  private readonly headless: boolean;
  private tickCount = 0;
  private rngFn: () => number = mulberry32(TUNING.sim.rngSeed);
  private weapons: Weapon[] = [];
  private pickups: PickupBox[] = [];
  private boostPads: BoostPad[] = [];
  private raceManager!: RaceManager;
  private bodyToCar = new Map<PhysicsBody, Car>();

  // input state
  private inputOverride: Partial<InputState> | null = null;
  private autopilot = false;
  private autopilotSpeedKmh = TUNING.autopilot.targetSpeedKmh;
  private prevUse = false;
  private prevReset = false;
  private realtime = true;

  // browser-only
  private input: Input | null = null;
  private env: Environment | null = null;
  private chase: CarCamera | null = null;
  private hud: Hud | null = null;
  private post: PostProcessing | null = null;
  private accumulator = 0;
  private boostSmooth = 0;
  private running = false;

  private constructor(opts: GameOptions) {
    this.engine = opts.engine;
    this.headless = !!opts.headless;
    this.scene = new Scene(opts.engine);
    this.debug = this.makeDebugApi();
  }

  private async init(wasmBinary?: ArrayBuffer): Promise<void> {
    const scene = this.scene;
    await initPhysics(scene, wasmBinary);

    // Browser presentation that must exist before other materials render.
    if (!this.headless) {
      this.env = createEnvironment(scene);
      this.particles = new Particles(scene);
    }

    this.track = new Track(scene);
    this.player = new Car(scene, {
      name: "player",
      spot: this.track.spawn,
      color: new Color3(0.1, 0.35, 0.9),
      isPlayer: true,
    });
    this.cars.push(this.player);
    this.track.dummySpots.forEach((spot, i) => {
      this.cars.push(
        new Car(scene, { name: `dummy${i + 1}`, spot, color: DUMMY_COLORS[i % DUMMY_COLORS.length]!, isPlayer: false }),
      );
    });
    for (const c of this.cars) this.bodyToCar.set(c.body, c);

    for (const p of this.track.pickupSpots) this.pickups.push(new PickupBox(this, p));
    for (const s of this.track.boostPadSpots) this.boostPads.push(new BoostPad(this, s));
    this.raceManager = new RaceManager(this.track, this.cars);

    if (!this.headless) {
      this.input = new Input();
      this.chase = new CarCamera(scene, this.player);
      scene.activeCamera = this.chase.camera;
      for (const c of this.cars) this.particles!.attachCar(c);
      const casters = [...this.track.shadowCasters];
      for (const c of this.cars) casters.push(...c.meshes);
      this.env!.addShadowCasters(casters);
      // `post: false` only comes from the ?off=post debug flag (see main.ts).
      if ((TUNING.graphics as { post?: boolean }).post !== false) {
        this.post = new PostProcessing(scene, this.chase.camera);
      }
      this.hud = new Hud(scene);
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
    if (this.autopilot) input = this.autopilotInput();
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
  }

  private resetPlayerToTrack(): void {
    const n = this.track.nearest(this.player.position);
    const p = this.track.waypoints[n.index]!;
    this.player.teleport({ position: new Vector3(p.x, 0, p.z), heading: n.heading }, 0);
    this.chase?.snap();
  }

  private autopilotInput(): InputState {
    const ap = TUNING.autopilot;
    const car = this.player;
    const wps = this.track.waypoints;
    const n = this.track.nearest(car.position);
    const spacing = this.track.length / wps.length;
    const ahead = (m: number): Vector3 => wps[(n.index + Math.max(1, Math.round(m / spacing))) % wps.length]!;
    const target = ahead(ap.lookAhead);
    const desired = Math.atan2(target.x - car.position.x, target.z - car.position.z);
    const err = wrapAngle(desired - car.heading);
    const steer = clamp(err * ap.steerGain, -1, 1);

    // slow down for curves: compare track headings now and well ahead
    const farTarget = ahead(ap.lookAhead * ap.curveLookAheadMul);
    const farHeading = Math.atan2(farTarget.x - target.x, farTarget.z - target.z);
    const curve = Math.abs(wrapAngle(farHeading - n.heading));
    const targetSpeed =
      curve > ap.curveThreshold ? Math.min(ap.cornerSpeedKmh, this.autopilotSpeedKmh) : this.autopilotSpeedKmh;
    const speed = car.speedKmh;
    let throttle = 0;
    let brake = 0;
    if (speed < targetSpeed) throttle = clamp((targetSpeed - speed) / ap.throttleRampKmh + ap.throttleBase, 0, 1);
    else if (speed > targetSpeed + ap.brakeMarginKmh)
      brake = clamp((speed - targetSpeed - ap.brakeMarginKmh) / ap.brakeRampKmh, 0, 1);
    return { ...NEUTRAL_INPUT, throttle, brake, steer };
  }

  // ------------------------------------------------------------------ browser loop

  start(): void {
    if (this.headless || this.running) return;
    this.running = true;
    this.engine.runRenderLoop(() => this.frame());
  }

  /** Debug: render one frame immediately, without waiting for requestAnimationFrame. */
  renderNow(dt = TUNING.sim.fixedDt): void {
    if (!this.headless) this.frame(dt);
  }

  private frame(dtOverride?: number): void {
    const dt = dtOverride ?? Math.min(this.engine.getDeltaTime() / 1000, 0.1);
    if (this.realtime) {
      const step = TUNING.sim.fixedDt;
      this.accumulator += dt;
      let n = 0;
      while (this.accumulator >= step && n < MAX_TICKS_PER_FRAME) {
        this.tick();
        this.accumulator -= step;
        n++;
      }
      if (n === MAX_TICKS_PER_FRAME) this.accumulator = 0; // drop the backlog
    } else {
      this.accumulator = 0;
    }

    for (const car of this.cars) car.updateVisuals(dt);
    this.chase?.update(dt);
    this.particles?.update(dt);
    this.boostSmooth += ((this.player.boosting ? 1 : 0) - this.boostSmooth) * Math.min(1, dt * 6);
    this.post?.setBoost(this.boostSmooth);
    this.hud?.update({
      speedKmh: this.player.speedKmh,
      item: this.player.heldItem,
      boosting: this.player.boosting,
      lap: this.raceManager.lap(this.player),
      totalLaps: TUNING.hud.totalLaps,
      position: this.raceManager.position(this.player),
      totalCars: this.cars.length,
      fps: this.engine.getFps(),
    });
    this.scene.render();
  }

  dispose(): void {
    if (this.running) this.engine.stopRenderLoop();
    this.running = false;
    for (const w of this.weapons) w.dispose();
    this.weapons = [];
    this.input?.dispose();
    this.hud?.dispose();
    this.post?.dispose();
    this.particles?.dispose();
    this.env?.dispose();
    this.scene.dispose();
  }

  // ------------------------------------------------------------------ debug API

  private carSnapshot(c: Car): CarSnapshot {
    return {
      name: c.name,
      pos: [c.position.x, c.position.y, c.position.z],
      speedKmh: c.speedKmh,
      forwardSpeed: c.forwardSpeed,
      lateralSpeed: c.lateralSpeed,
      heading: c.heading,
      upY: c.up.y,
      wheelsGrounded: c.wheelsGrounded,
      boosting: c.boosting,
      drifting: c.drifting,
      heldItem: c.heldItem,
      hitCount: c.hitCount,
    };
  }

  private snapshot(): DebugSnapshot {
    const n = this.track.nearest(this.player.position);
    return {
      time: this.time,
      tick: this.tickCount,
      player: this.carSnapshot(this.player),
      dummies: this.cars.filter((c) => c !== this.player).map((c) => this.carSnapshot(c)),
      weapons: this.weapons.length,
      pickups: this.pickups.map((p) => ({ pos: [p.position.x, p.position.y, p.position.z], active: p.active })),
      boostPads: this.boostPads.map((b) => ({
        pos: [b.spot.position.x, b.spot.position.y, b.spot.position.z],
        heading: b.spot.heading,
      })),
      lap: this.raceManager.lap(this.player),
      progress: n.progress, // 0..1 round the track (DebugSnapshot contract), not cumulative laps
      offCentre: n.distance,
      engine: this.headless ? "null" : this.engine.isWebGPU ? "webgpu" : "webgl2",
      headless: this.headless,
    };
  }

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
    this.accumulator = 0;
    this.raceManager.reset();
    this.chase?.snap();
  }

  private makeDebugApi(): DebugApi {
    return {
      snapshot: () => this.snapshot(),
      advance: (seconds) => {
        const n = Math.round(seconds / TUNING.sim.fixedDt);
        for (let i = 0; i < n; i++) this.tick();
        return this.snapshot();
      },
      setInput: (input) => {
        this.inputOverride = input;
      },
      setAutopilot: (on, targetSpeedKmh) => {
        this.autopilot = on;
        this.autopilotSpeedKmh = targetSpeedKmh ?? TUNING.autopilot.targetSpeedKmh;
      },
      teleport: (x, z, heading, speedMs = 0) => {
        this.player.teleport({ position: new Vector3(x, 0, z), heading }, speedMs);
        this.chase?.snap();
      },
      giveItem: (item: ItemId | null) => {
        this.player.heldItem = item;
      },
      setRealtime: (on) => {
        this.realtime = on;
      },
      reset: () => this.resetAll(),
    };
  }
}
