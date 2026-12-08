// Particles: presets for exhaust, boost flames, drift smoke, missile trails, explosions, sparks
// and pickup bursts. One factory builds either a GPUParticleSystem (when supported and enabled in
// GraphicsConfig.gpuParticles) or a CPU ParticleSystem, so every preset works with both.
// Textures are generated in code (DynamicTexture), no asset files.
//
// GPU particles (verified on WebGL2 and WebGPU, every preset):
//  * WebGPU records compute dispatches in the frame's command buffer but writes their uniform
//    buffers immediately, so two scene.render() calls inside one engine frame make every dispatch
//    see the LAST render's uniforms (no emission / no aging: "draws nothing"). A normal
//    requestAnimationFrame loop renders once per frame and is fine; tight debug loops (renderNow x N
//    in one JS task) are not. guardMultiRender() flushes the pending commands before a second render
//    of the same engine frame starts, which makes both cases work.
//  * A GPU system only compiles its shaders once it renders, i.e. once it is started. Systems that
//    start late (boost flames, drift smoke) therefore appeared a noticeable moment after the trigger
//    (longer on WebGPU, where pipelines are created asynchronously). Car systems are now started once
//    at attach and gated with emitRate 0 / rate, so they are compiled and ready before first use.
//
// Units: we set updateSpeed = 1 / 60 so that lifetimes are in seconds, velocities in m/s and
// gravity in m/s^2 (Babylon's default 0.01 makes everything ~0.6x slower and "per frame").
import { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Color4 } from "@babylonjs/core/Maths/math.color";
import { DynamicTexture } from "@babylonjs/core/Materials/Textures/dynamicTexture";
import { GPUParticleSystem } from "@babylonjs/core/Particles/gpuParticleSystem";
import type { IParticleSystem } from "@babylonjs/core/Particles/IParticleSystem";
import { Light } from "@babylonjs/core/Lights/light";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import type { Observer } from "@babylonjs/core/Misc/observable";
import { ParticleSystem } from "@babylonjs/core/Particles/particleSystem";
import { PointLight } from "@babylonjs/core/Lights/pointLight";
import { Scene } from "@babylonjs/core/scene";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { GraphicsConfig } from "../app/GraphicsConfig";
import { TUNING } from "../config/tuning";
import { exhaustAnchor } from "../vehicle/carBody/profiles";
import { PART_ENGINE } from "../vehicle/Damage";
import type { Car } from "../vehicle/Car";

type GradientStop = [t: number, color: [number, number, number, number]];

interface Spec {
  name: string;
  texture: Texture;
  capacity: number;
  emitRate: number;
  life: [number, number];
  size: [number, number];
  power: [number, number];
  additive: boolean;
  gravity?: Vector3;
  dir1: Vector3;
  dir2: Vector3;
  /** Box emitter extents (default: a point). */
  box?: [Vector3, Vector3];
  /** If set, a sphere emitter (radius, radiusRange) is used instead of the box emitter. */
  sphere?: [number, number];
  colors: GradientStop[];
  sizeGradient?: [number, number][];
  velocityGradient?: [number, number][];
  angularSpeed?: [number, number];
  initialRotation?: [number, number];
  /** Simulate in emitter-local space: particles move with the emitter (used for exhaust flames). */
  local?: boolean;
}

interface OneShot {
  systems: IParticleSystem[];
  /** Seconds to keep emitting once ready. */
  emitFor: number;
  /** Seconds the last particle lives after emission stops. */
  life: number;
  born: number;
  /** -1 until every system's effect has compiled (first use compiles shaders asynchronously). */
  stopAt: number;
  disposeAt: number;
  stopped: boolean;
  /** Prewarm systems emit nothing; they only exist to compile shaders. */
  prewarm?: boolean;
}

interface Tracked {
  ps: IParticleSystem;
  emitterMesh: Mesh;
  /** Emit rate while active (the system itself stays started, see header comment). */
  rate: number;
}

interface CarFx {
  car: Car;
  exhaust: Tracked;
  flames: Tracked[];
  drift: Tracked[];
  /** Dust from the rear wheels while off the asphalt (tan, softer than tyre smoke). */
  dust: Tracked[];
  /** Engine smoke from the hood: grey when damaged, black and thick when wrecked. */
  hoodSmoke: Tracked;
  /** Small fire on a wrecked car. */
  fire: Tracked[];
  /** White steam from the flooded engine (deep water). */
  steam: Tracked;
  boostOn: boolean;
  driftOn: boolean;
  wasInWater: boolean;
  /** this.time of the last wake-spray burst. */
  sprayAt: number;
}

interface Trail {
  systems: IParticleSystem[];
  emitter: AbstractMesh;
  /** Our own emitter that follows `emitter`. Babylon disposes (WITH textures) every particle
   *  system whose emitter mesh is disposed, which would destroy our shared textures. */
  proxy: Mesh;
  stopped: boolean;
  disposeAt: number;
}

const TMP_UP = new Vector3(0, 1, 0);

export class Particles {
  private readonly scene: Scene;
  private useGpu: boolean;
  /** The spec and emitter every live system was built from (so setGpu can rebuild them in place). */
  private readonly built = new WeakMap<IParticleSystem, { spec: Spec; emitter: AbstractMesh | Vector3 }>();
  private time = 0;

  private readonly blob: Texture;
  private readonly smoke: Texture;
  private readonly spark: Texture;

  private readonly cars: CarFx[] = [];
  private readonly oneShots: OneShot[] = [];
  private readonly trails: Trail[] = [];

  private multiRenderObserver: Observer<Scene> | null = null;

  private readonly light: PointLight;
  private lightAge = 99;
  /** Night maps: the explosion flash goes to NightLights' pool instead of the one light below (see setFlashSink). */
  private flashSink: ((position: Vector3, scale: number) => void) | null = null;
  private static readonly LIGHT_LIFE = 0.7;
  private static readonly LIGHT_PEAK = 9;

  /** Alpine maps: the off-road wheels throw white snow (lighter, slower, brighter) instead of brown dust. */
  private readonly snow: boolean;

  constructor(scene: Scene, graphics: GraphicsConfig, opts: { snow?: boolean } = {}) {
    this.scene = scene;
    this.snow = opts.snow === true;
    this.useGpu = graphics.gpuParticles && GPUParticleSystem.IsSupported;
    if (this.useGpu && scene.getEngine().isWebGPU) this.guardMultiRender();
    this.blob = this.makeBlobTexture("pBlob", false);
    this.smoke = this.makeBlobTexture("pSmoke", true);
    this.spark = this.makeSparkTexture();

    // One pooled light, created up-front at intensity 0: adding/removing lights at runtime
    // would recompile every material's shader (a visible hitch).
    this.light = new PointLight("explosionLight", new Vector3(0, -100, 0), scene);
    this.light.diffuse = new Color3(1, 0.62, 0.25);
    this.light.specular = new Color3(1, 0.7, 0.4);
    this.light.falloffType = Light.FALLOFF_STANDARD;
    this.light.range = 42;
    this.light.intensity = 0;

    this.prewarm();
  }

  /**
   * Night maps (WP6b): hands the explosion flash to an external light pool. Returns the pooled explosionLight for the
   * pool to adopt (it stops driving it); null removes the sink and the light is idle again.
   */
  setFlashSink(sink: ((position: Vector3, scale: number) => void) | null): PointLight | null {
    this.flashSink = sink;
    this.light.intensity = 0;
    this.lightAge = 99;
    return sink ? this.light : null;
  }

  /** See the header comment: flush WebGPU commands when a second scene render starts in one engine frame. */
  private guardMultiRender(): void {
    const engine = this.scene.getEngine();
    let lastFrame = -1;
    this.multiRenderObserver = this.scene.onBeforeRenderObservable.add(() => {
      if (engine.frameId === lastFrame) engine.flushFramebuffer();
      lastFrame = engine.frameId;
    });
  }

  /**
   * Shader effects compile on first use, which takes several frames (longer on WebGPU), so the
   * first explosion / flame would otherwise appear late or not at all. Build every one-shot preset
   * once, far below the world, and let it compile; it disposes itself shortly after.
   */
  private prewarm(): void {
    const specs: Spec[] = [
      ...this.explosionSpecs().map(([sp]) => sp),
      this.pickupSpec(),
      this.repairSpec(),
      this.sparkSpec(TMP_UP),
      this.splashSpec(1),
    ];
    const away = new Vector3(0, -500, 0);
    for (const spec of specs) {
      const ps = this.build({ ...spec, emitRate: 0 }, away.clone());
      ps.start();
      this.oneShots.push({ systems: [ps], emitFor: 0.1, life: 0, born: this.time, stopAt: -1, disposeAt: 0, stopped: false, prewarm: true });
    }
  }

  // ------------------------------------------------------------------ public API

  /**
   * Live settings change: switches every system between GPU and CPU in place. Car systems, missile trails
   * (the handles missileTrail returned stay valid) and the pooled light are kept; transient one-shots are
   * dropped and the shader prewarm is redone for the new kind.
   */
  setGpu(enabled: boolean): void {
    const want = enabled && GPUParticleSystem.IsSupported;
    if (want === this.useGpu) return;
    this.useGpu = want;
    const engine = this.scene.getEngine();
    if (engine.isWebGPU) {
      this.scene.onBeforeRenderObservable.remove(this.multiRenderObserver);
      this.multiRenderObserver = null;
      if (want) this.guardMultiRender();
    }
    for (const fx of this.cars) {
      for (const t of [fx.exhaust, ...fx.flames, ...fx.drift, ...fx.dust, ...fx.fire, fx.hoodSmoke, fx.steam]) this.rebuild(t);
    }
    for (const o of this.oneShots) for (const sys of o.systems) sys.dispose(false);
    this.oneShots.length = 0;
    for (let i = this.trails.length - 1; i >= 0; i--) {
      const t = this.trails[i]!;
      if (t.stopped) {
        for (const sys of t.systems) sys.dispose(false);
        t.proxy.dispose();
        this.trails.splice(i, 1);
        continue;
      }
      const old = t.systems.splice(0);
      for (const sys of old) {
        const info = this.built.get(sys);
        const rate = sys.emitRate;
        sys.dispose(false);
        if (!info) continue;
        const ps = this.build(info.spec, info.emitter);
        ps.emitRate = rate;
        ps.start();
        t.systems.push(ps);
      }
    }
    this.prewarm();
  }

  /** Replaces a tracked system by an equivalent one of the current kind (same spec, emitter, rate; started). */
  private rebuild(t: Tracked): void {
    const info = this.built.get(t.ps);
    if (!info) return;
    const rate = t.ps.emitRate;
    t.ps.dispose(false);
    t.ps = this.build(info.spec, info.emitter);
    t.ps.emitRate = rate;
    t.ps.start();
  }

  attachCar(car: Car): void {
    const c = car.spec;
    // Tail pipes of CarModel (carBody profile): x = +-pipe.x at the rear face. The car root hangs at ride height above
    // the ground, so the root-local y is pipe.y - root.y (cars are built at rest).
    const pipe = exhaustAnchor(c);
    const rearZ = pipe.z;
    const pipeX = pipe.x;
    const pipeY = pipe.y - car.rideHeight;
    const mk = (name: string, x: number, y: number, z: number): Mesh => {
      const m = new Mesh(`${car.name}_${name}`, this.scene);
      m.parent = car.root;
      m.position.set(x, y, z);
      m.isPickable = false;
      return m;
    };

    const exhaustMesh = mk("exhaust", pipeX, pipeY, rearZ);
    const exhaust = this.build(
      {
        name: `${car.name}_exhaust`,
        texture: this.smoke,
        capacity: 120,
        emitRate: 0,
        life: [0.5, 1.0],
        size: [0.18, 0.3],
        power: [0.6, 1.4],
        additive: false,
        gravity: new Vector3(0, 0.6, 0),
        dir1: new Vector3(-0.15, 0.25, -1),
        dir2: new Vector3(0.15, 0.5, -1),
        colors: [
          [0, [0.5, 0.5, 0.52, 0]],
          [0.15, [0.5, 0.5, 0.52, 0.28]],
          [1, [0.45, 0.45, 0.47, 0]],
        ],
        sizeGradient: [
          [0, 0.5],
          [1, 2.4],
        ],
        angularSpeed: [-1, 1],
        initialRotation: [0, 6.28],
      },
      exhaustMesh,
    );
    exhaust.start();

    // Boost flames: tight, short exhaust flames. Simulated in car-local space (isLocal) so they stay
    // glued to the exhaust at any speed instead of being left behind as a long world-space streak.
    // Two systems per exhaust: a narrow outer tongue (blue-white at the nozzle, orange at the tip)
    // and a very small hot core. Per-particle alpha is low because ~10 particles overlap at any
    // point; the sum stays near the bloom threshold instead of blowing out.
    const flames: Tracked[] = [];
    for (const sx of [-pipeX, pipeX]) {
      const m = mk("flame", sx, pipeY, rearZ - 0.04);
      const tongue = this.build(
        {
          name: `${car.name}_flame`,
          texture: this.spark,
          capacity: 120,
          emitRate: 150,
          life: [0.06, 0.13],
          size: [0.2, 0.34],
          power: [9, 14],
          additive: true,
          local: true,
          dir1: new Vector3(-0.035, -0.02, -1),
          dir2: new Vector3(0.035, 0.03, -1),
          box: [new Vector3(-0.02, -0.02, 0), new Vector3(0.02, 0.02, 0)],
          colors: [
            [0, [0.4, 0.6, 1, 0.34]],
            [0.2, [0.85, 0.9, 1, 0.3]],
            [0.5, [1, 0.5, 0.1, 0.24]],
            [1, [0.85, 0.2, 0.02, 0]],
          ],
          sizeGradient: [
            [0, 1],
            [1, 0.35],
          ],
        },
        m,
      );
      const core = this.build(
        {
          name: `${car.name}_flameCore`,
          texture: this.spark,
          capacity: 80,
          emitRate: 100,
          life: [0.035, 0.07],
          size: [0.09, 0.15],
          power: [5, 8],
          additive: true,
          local: true,
          dir1: new Vector3(-0.02, -0.01, -1),
          dir2: new Vector3(0.02, 0.02, -1),
          colors: [
            [0, [0.9, 0.95, 1, 0.45]],
            [0.6, [0.6, 0.78, 1, 0.28]],
            [1, [0.35, 0.5, 1, 0]],
          ],
          sizeGradient: [
            [0, 1],
            [1, 0.5],
          ],
        },
        m,
      );
      flames.push({ ps: tongue, emitterMesh: m, rate: 150 }, { ps: core, emitterMesh: m, rate: 100 });
    }

    const drift: Tracked[] = [];
    for (const sx of [-c.trackHalf, c.trackHalf]) {
      // contact patch: 0.1 m above the ground (root hangs at ride height, see pipeY)
      const m = mk("tyre", sx, 0.1 - car.rideHeight, -c.wheelBaseHalf);
      const ps = this.build(
        {
          name: `${car.name}_tyreSmoke`,
          texture: this.smoke,
          capacity: 120,
          emitRate: 38,
          life: [0.8, 1.3],
          size: [0.4, 0.6],
          power: [0.3, 1.2],
          additive: false,
          gravity: new Vector3(0, 0.15, 0),
          // low, mostly sideways (outward) and slightly back; world space so puffs stay behind
          dir1: new Vector3(sx < 0 ? -0.9 : 0.1, 0.02, -0.4),
          dir2: new Vector3(sx < 0 ? -0.1 : 0.9, 0.2, 0.2),
          box: [new Vector3(-0.08, 0, -0.15), new Vector3(0.08, 0.03, 0.15)],
          colors: [
            [0, [0.85, 0.85, 0.88, 0]],
            [0.1, [0.85, 0.85, 0.88, 0.22]],
            [1, [0.78, 0.78, 0.82, 0]],
          ],
          sizeGradient: [
            [0, 1],
            [1, 4.5],
          ],
          angularSpeed: [-1.2, 1.2],
          initialRotation: [0, 6.28],
        },
        m,
      );
      drift.push({ ps, emitterMesh: m, rate: 38 });
    }

    const dust: Tracked[] = [];
    const snow = this.snow;
    for (const sx of [-c.trackHalf, c.trackHalf]) {
      const m = mk("dust", sx, 0.1 - car.rideHeight, -c.wheelBaseHalf);
      const ps = this.build(
        {
          name: `${car.name}_dust`,
          texture: this.smoke,
          capacity: 160,
          emitRate: 60,
          life: [0.9, 1.6],
          size: [0.5, 0.8],
          power: snow ? [0.3, 1.1] : [0.4, 1.4],
          additive: false,
          gravity: new Vector3(0, snow ? -0.15 : 0.1, 0),
          dir1: new Vector3(sx < 0 ? -0.8 : 0.1, 0.05, -0.5),
          dir2: new Vector3(sx < 0 ? -0.1 : 0.8, 0.3, 0.1),
          box: [new Vector3(-0.1, 0, -0.2), new Vector3(0.1, 0.05, 0.2)],
          colors: snow
            ? [
                [0, [0.9, 0.93, 0.98, 0]],
                [0.12, [0.92, 0.95, 1, 0.34]],
                [1, [0.85, 0.89, 0.96, 0]],
              ]
            : [
                [0, [0.62, 0.5, 0.36, 0]],
                [0.12, [0.62, 0.5, 0.36, 0.2]],
                [1, [0.55, 0.45, 0.33, 0]],
              ],
          sizeGradient: [
            [0, 1],
            [1, 5],
          ],
          angularSpeed: [-1, 1],
          initialRotation: [0, 6.28],
        },
        m,
      );
      dust.push({ ps, emitterMesh: m, rate: 60 });
    }

    // Damage: smoke from the hood (engine at the front), fire when wrecked, steam when the engine floods
    const hoodMesh = mk("hood", 0, 0.45 - car.rideHeight, c.length * 0.28);
    const hoodSmoke = this.build(
      {
        name: `${car.name}_hoodSmoke`,
        texture: this.smoke,
        capacity: 200,
        emitRate: 0,
        life: [1.0, 1.9],
        size: [0.3, 0.5],
        power: [0.8, 1.8],
        additive: false,
        gravity: new Vector3(0, 1.1, 0),
        dir1: new Vector3(-0.2, 0.9, -0.3),
        dir2: new Vector3(0.2, 1.4, 0.1),
        box: [new Vector3(-0.3, 0, -0.2), new Vector3(0.3, 0.05, 0.2)],
        colors: [
          [0, [0.08, 0.08, 0.08, 0]],
          [0.12, [0.1, 0.1, 0.1, 0.5]],
          [1, [0.22, 0.22, 0.23, 0]],
        ],
        sizeGradient: [
          [0, 0.6],
          [1, 4.2],
        ],
        angularSpeed: [-0.8, 0.8],
        initialRotation: [0, 6.28],
      },
      hoodMesh,
    );
    const steam = this.build(
      {
        name: `${car.name}_steam`,
        texture: this.smoke,
        capacity: 160,
        emitRate: 0,
        life: [0.6, 1.0],
        size: [0.2, 0.35],
        power: [1.0, 2.0],
        additive: false,
        gravity: new Vector3(0, 0.9, 0),
        dir1: new Vector3(-0.3, 0.9, -0.3),
        dir2: new Vector3(0.3, 1.4, 0.2),
        box: [new Vector3(-0.4, 0, -0.3), new Vector3(0.4, 0.05, 0.3)],
        colors: [
          [0, [0.9, 0.95, 1, 0]],
          [0.15, [0.9, 0.95, 1, 0.18]],
          [1, [0.85, 0.9, 0.95, 0]],
        ],
        sizeGradient: [
          [0, 0.7],
          [1, 2.2],
        ],
        angularSpeed: [-1, 1],
        initialRotation: [0, 6.28],
      },
      hoodMesh,
    );
    const fire: Tracked[] = [];
    for (const sx of [-0.35, 0.35]) {
      const m = mk("fire", sx, 0.5 - car.rideHeight, c.length * 0.3);
      const ps = this.build(
        {
          name: `${car.name}_fire`,
          texture: this.spark,
          capacity: 80,
          emitRate: 0,
          life: [0.25, 0.5],
          size: [0.25, 0.45],
          power: [0.6, 1.4],
          additive: true,
          gravity: new Vector3(0, 2.2, 0),
          dir1: new Vector3(-0.12, 1, -0.12),
          dir2: new Vector3(0.12, 1.6, 0.12),
          box: [new Vector3(-0.12, 0, -0.12), new Vector3(0.12, 0.02, 0.12)],
          colors: [
            [0, [1, 0.85, 0.4, 0.5]],
            [0.4, [1, 0.45, 0.08, 0.38]],
            [1, [0.5, 0.08, 0.02, 0]],
          ],
          sizeGradient: [
            [0, 1],
            [1, 0.3],
          ],
        },
        m,
      );
      fire.push({ ps, emitterMesh: m, rate: 45 });
    }

    // Start everything now (emitting nothing until triggered) so the shaders are compiled in advance.
    for (const t of [...flames, ...drift, ...dust, ...fire]) {
      t.ps.emitRate = 0;
      t.ps.start();
    }

    hoodSmoke.start();
    steam.start();
    this.cars.push({
      car,
      exhaust: { ps: exhaust, emitterMesh: exhaustMesh, rate: 0 },
      flames,
      drift,
      dust,
      hoodSmoke: { ps: hoodSmoke, emitterMesh: hoodMesh, rate: 0 },
      fire,
      steam: { ps: steam, emitterMesh: hoodMesh, rate: 0 },
      boostOn: false,
      driftOn: false,
      wasInWater: false,
      sprayAt: -1,
    });
  }

  /** Call once per render frame. */
  update(dt: number): void {
    this.time += dt;

    for (const fx of this.cars) {
      const car = fx.car;
      // exhaust: only while moving, denser with speed
      const speed = car.renderSpeedKmh;
      fx.exhaust.ps.emitRate = speed < 4 ? 0 : 6 + Math.min(speed / 190, 1) * 26;

      if (car.boosting !== fx.boostOn) {
        fx.boostOn = car.boosting;
        for (const f of fx.flames) f.ps.emitRate = fx.boostOn ? f.rate : 0;
      }
      // off the asphalt the rear wheels throw dust (sliding or fast) instead of tyre smoke
      const offRoad = car.offRoad;
      const dustK = offRoad ? Math.min(Math.max(Math.abs(car.lateralSpeed) / 4, speed / 90), 1) : 0;
      const dustRate = speed > 20 || Math.abs(car.lateralSpeed) > 2 ? dustK : 0;
      for (const d of fx.dust) d.ps.emitRate = d.rate * dustRate;
      const smoking = car.drifting && !offRoad;
      if (smoking) {
        // denser smoke with more slip
        const k = Math.min(Math.max(Math.abs(car.lateralSpeed) / 5, 0.35), 1);
        for (const d of fx.drift) d.ps.emitRate = d.rate * k;
      }
      if (smoking !== fx.driftOn) {
        fx.driftOn = smoking;
        for (const d of fx.drift) d.ps.emitRate = fx.driftOn ? d.rate : 0;
      }
    }

    // damage + water
    const D = TUNING.damage;
    for (const fx of this.cars) {
      const car = fx.car;
      // hood smoke from engine damage above engineSmokeStart, thicker toward 100; a wreck smokes black and burns
      let smoke = 0;
      const engine = car.damage[PART_ENGINE] ?? 0;
      if (car.wrecked) smoke = 70;
      else if (engine > D.parts.engineSmokeStart) {
        smoke = 8 + ((engine - D.parts.engineSmokeStart) / (100 - D.parts.engineSmokeStart)) * 42;
      }
      fx.hoodSmoke.ps.emitRate = smoke;
      for (const f of fx.fire) f.ps.emitRate = car.wrecked ? f.rate : 0;

      // water: spray when entering at speed and while ploughing through, steam once the engine floods
      const level = car.waterLevel;
      const inWater = car.waterDepth > D.water.dragStart;
      if (level !== undefined) {
        const ms = car.renderSpeedKmh / 3.6;
        if (inWater && !fx.wasInWater && ms > 6) {
          this.splash(new Vector3(car.renderPosition.x, level, car.renderPosition.z), Math.min(ms / 25, 1.4), 40);
          fx.sprayAt = this.time;
        } else if (inWater && ms > 5 && this.time - fx.sprayAt > 0.12) {
          this.splash(new Vector3(car.renderPosition.x, level, car.renderPosition.z), Math.min(ms / 40, 1), 8);
          fx.sprayAt = this.time;
        }
      }
      fx.wasInWater = inWater;
      fx.steam.ps.emitRate = !car.wrecked && car.waterDepth > D.water.damageDepth ? 18 : 0;
    }

    // pooled explosion light
    if (!this.flashSink && this.lightAge < Particles.LIGHT_LIFE) {
      this.lightAge += dt;
      const k = Math.max(1 - this.lightAge / Particles.LIGHT_LIFE, 0);
      this.light.intensity = Particles.LIGHT_PEAK * k * k;
      if (this.lightAge >= Particles.LIGHT_LIFE) this.light.intensity = 0;
    }

    // one-shot cleanup
    for (let i = this.oneShots.length - 1; i >= 0; i--) {
      const o = this.oneShots[i];
      // Do not start the emission clock until the effect has compiled: a stopped CPU system never
      // flushes manualEmitCount, and a GPU one would burn its emit window invisibly.
      if (o.stopAt < 0) {
        if (o.systems.every((x) => x.isReady())) {
          o.stopAt = this.time + o.emitFor;
          o.disposeAt = o.stopAt + o.life + 0.5;
        } else if (this.time - o.born > 8) {
          o.stopAt = o.disposeAt = this.time; // never became ready: give up
        } else continue;
      }
      if (!o.stopped && this.time >= o.stopAt) {
        for (const s of o.systems) s.stop();
        o.stopped = true;
      }
      if (this.time >= o.disposeAt) {
        for (const s of o.systems) s.dispose(false);
        this.oneShots.splice(i, 1);
      }
    }

    // missile trails: stop if the emitter mesh is gone, dispose a bit after stopping
    for (let i = this.trails.length - 1; i >= 0; i--) {
      const t = this.trails[i];
      if (!t.stopped) {
        if (t.emitter.isDisposed()) this.stopTrail(t);
        else {
          t.proxy.position.copyFrom(t.emitter.getAbsolutePosition());
          t.proxy.computeWorldMatrix(true);
        }
      }
      if (t.stopped && this.time >= t.disposeAt) {
        for (const s of t.systems) s.dispose(false);
        t.proxy.dispose();
        this.trails.splice(i, 1);
      }
    }
  }

  /** An explosion; `scale` 1 = the Seeker's, smaller for darts and hornets (fewer, smaller, slower particles; weaker light). */
  explosion(position: Vector3, scale = 1): void {
    const p = position.clone();
    p.y += 0.4;

    if (this.flashSink) {
      this.flashSink(p, scale);
    } else {
      this.lightAge = 0;
      this.light.position.copyFrom(p);
      this.light.position.y += 1.5;
      this.light.intensity = Particles.LIGHT_PEAK * Math.min(1, Math.max(0.15, scale));
    }

    for (const [spec, count] of this.explosionSpecs()) {
      if (scale >= 0.999) {
        this.burst(spec, p, count);
        continue;
      }
      const size = 0.35 + 0.65 * scale;
      const power = 0.45 + 0.55 * scale;
      this.burst(
        { ...spec, size: [spec.size[0] * size, spec.size[1] * size], power: [spec.power[0] * power, spec.power[1] * power] },
        p,
        Math.max(3, Math.round(count * scale)),
      );
    }
  }

  /** The flare burst behind a car: bright sparks thrown backward (`back` = unit direction away from the car's nose) and a short glow. */
  flareBurst(position: Vector3, back: Vector3): void {
    const p = position.clone();
    const dir1 = new Vector3(back.x * 1 - 0.5, 0.1, back.z * 1 - 0.5);
    const dir2 = new Vector3(back.x * 1 + 0.5, 0.9, back.z * 1 + 0.5);
    this.burst(
      {
        name: "flareSparks",
        texture: this.spark,
        capacity: 80,
        emitRate: 0,
        life: [0.6, 1.2],
        size: [0.25, 0.55],
        power: [5, 13],
        additive: true,
        gravity: new Vector3(0, -2.5, 0),
        dir1,
        dir2,
        colors: [
          [0, [1, 1, 0.9, 1]],
          [0.35, [1, 0.8, 0.35, 1]],
          [1, [1, 0.35, 0.05, 0]],
        ],
        velocityGradient: [
          [0, 1],
          [1, 0.25],
        ],
      },
      p,
      60,
    );
    this.burst(
      {
        name: "flareGlow",
        texture: this.blob,
        capacity: 12,
        emitRate: 0,
        life: [0.25, 0.5],
        size: [1.6, 2.6],
        power: [0.5, 2],
        additive: true,
        dir1,
        dir2,
        colors: [
          [0, [1, 0.95, 0.8, 0.9]],
          [1, [1, 0.5, 0.15, 0]],
        ],
      },
      p,
      6,
    );
  }

  /** A short dust puff where a deployable (oil, spikes, barrier, mine) lands; `tint` = the puff colour (linear rgb). */
  deployPuff(position: Vector3, tint: [number, number, number] = [0.5, 0.45, 0.4]): void {
    const p = position.clone();
    p.y += 0.2;
    this.burst(
      {
        name: "deployPuff",
        texture: this.smoke,
        capacity: 30,
        emitRate: 0,
        life: [0.5, 1.0],
        size: [0.5, 1.2],
        power: [1.5, 4],
        additive: false,
        gravity: new Vector3(0, 0.4, 0),
        dir1: new Vector3(-1, 0.2, -1),
        dir2: new Vector3(1, 0.7, 1),
        colors: [
          [0, [tint[0], tint[1], tint[2], 0.6]],
          [1, [tint[0], tint[1], tint[2], 0]],
        ],
      },
      p,
      14,
    );
  }

  /** Sparks and a little rubber where a wheel hits a spike strip. */
  punctureBurst(position: Vector3): void {
    const p = position.clone();
    this.burst(
      {
        name: "punctureSparks",
        texture: this.spark,
        capacity: 24,
        emitRate: 0,
        life: [0.25, 0.6],
        size: [0.1, 0.25],
        power: [3, 8],
        additive: true,
        gravity: new Vector3(0, -8, 0),
        dir1: new Vector3(-1, 0.5, -1),
        dir2: new Vector3(1, 1.4, 1),
        colors: [
          [0, [1, 0.9, 0.6, 1]],
          [0.5, [1, 0.55, 0.15, 1]],
          [1, [0.4, 0.1, 0.02, 0]],
        ],
      },
      p,
      16,
    );
    this.burst(
      {
        name: "punctureHiss",
        texture: this.smoke,
        capacity: 16,
        emitRate: 0,
        life: [0.4, 0.9],
        size: [0.3, 0.8],
        power: [0.5, 2],
        additive: false,
        dir1: new Vector3(-0.6, 0.3, -0.6),
        dir2: new Vector3(0.6, 0.9, 0.6),
        colors: [
          [0, [0.12, 0.12, 0.12, 0.7]],
          [1, [0.2, 0.2, 0.2, 0]],
        ],
      },
      p,
      8,
    );
  }

  /**
   * A bumper shield breaking or falling off: grey metal chips thrown outward (`out` = unit direction away from the
   * car, flat), cold sparks and a short cyan flash at the mount.
   */
  shieldBurst(position: Vector3, out: Vector3): void {
    const p = position.clone();
    const dir1 = new Vector3(out.x * 1 - 0.6, 0.2, out.z * 1 - 0.6);
    const dir2 = new Vector3(out.x * 1 + 0.6, 1.1, out.z * 1 + 0.6);
    this.burst(
      {
        name: "shieldChips",
        texture: this.spark,
        capacity: 40,
        emitRate: 0,
        life: [0.5, 1.1],
        size: [0.12, 0.3],
        power: [3, 9],
        additive: false,
        gravity: new Vector3(0, -9, 0),
        dir1,
        dir2,
        colors: [
          [0, [0.75, 0.78, 0.82, 1]],
          [0.7, [0.3, 0.32, 0.35, 1]],
          [1, [0.15, 0.15, 0.16, 0]],
        ],
      },
      p,
      22,
    );
    this.burst(
      {
        name: "shieldSparks",
        texture: this.spark,
        capacity: 40,
        emitRate: 0,
        life: [0.3, 0.7],
        size: [0.15, 0.35],
        power: [5, 12],
        additive: true,
        gravity: new Vector3(0, -3, 0),
        dir1,
        dir2,
        colors: [
          [0, [0.8, 1, 1, 1]],
          [0.4, [0.4, 0.8, 1, 1]],
          [1, [0.1, 0.4, 1, 0]],
        ],
      },
      p,
      18,
    );
    this.burst(
      {
        name: "shieldFlash",
        texture: this.blob,
        capacity: 8,
        emitRate: 0,
        life: [0.12, 0.25],
        size: [1.2, 2],
        power: [0.2, 1],
        additive: true,
        dir1,
        dir2,
        colors: [
          [0, [0.7, 0.95, 1, 0.9]],
          [1, [0.2, 0.5, 1, 0]],
        ],
      },
      p,
      4,
    );
  }

  private explosionSpecs(): [Spec, number][] {
    return [
      [{
          name: "boomFlash",
          texture: this.blob,
          capacity: 12,
          emitRate: 0,
          life: [0.1, 0.2],
          size: [5, 8],
          power: [0, 0.1],
          additive: true,
          dir1: Vector3.Zero(),
          dir2: Vector3.Zero(),
          colors: [
            [0, [1, 0.95, 0.75, 1]],
            [1, [1, 0.5, 0.1, 0]],
          ],
        }, 6],
      [{
          name: "boomFire",
          texture: this.blob,
          capacity: 160,
          emitRate: 0,
          life: [0.45, 0.95],
          size: [2.6, 5],
          power: [4, 11],
          additive: true,
          gravity: new Vector3(0, 3, 0),
          dir1: new Vector3(-1, -0.2, -1),
          dir2: new Vector3(1, 1, 1),
          sphere: [0.7, 1],
          colors: [
            [0, [1, 0.95, 0.7, 1]],
            [0.2, [1, 0.55, 0.12, 0.95]],
            [0.55, [0.55, 0.12, 0.03, 0.6]],
            [1, [0.12, 0.05, 0.03, 0]],
          ],
          sizeGradient: [
            [0, 0.5],
            [0.3, 1],
            [1, 0.6],
          ],
          velocityGradient: [
            [0, 1],
            [1, 0.08],
          ],
          angularSpeed: [-2, 2],
          initialRotation: [0, 6.28],
        }, 90],
      [{
          name: "boomSmoke",
          texture: this.smoke,
          capacity: 120,
          emitRate: 0,
          life: [1.6, 3],
          size: [3, 6],
          power: [1.5, 5],
          additive: false,
          gravity: new Vector3(0, 1.4, 0),
          dir1: new Vector3(-1, 0.1, -1),
          dir2: new Vector3(1, 1, 1),
          sphere: [0.9, 1],
          colors: [
            [0, [0.3, 0.26, 0.22, 0]],
            [0.1, [0.22, 0.2, 0.19, 0.55]],
            [1, [0.1, 0.1, 0.1, 0]],
          ],
          sizeGradient: [
            [0, 0.4],
            [1, 1.8],
          ],
          velocityGradient: [
            [0, 1],
            [1, 0.1],
          ],
          angularSpeed: [-0.8, 0.8],
          initialRotation: [0, 6.28],
        }, 60],
      [{
          name: "boomSparks",
          texture: this.spark,
          capacity: 160,
          emitRate: 0,
          life: [0.5, 1.1],
          size: [0.1, 0.22],
          power: [12, 30],
          additive: true,
          gravity: new Vector3(0, -14, 0),
          dir1: new Vector3(-1, 0.1, -1),
          dir2: new Vector3(1, 1.2, 1),
          sphere: [0.4, 1],
          colors: [
            [0, [1, 0.95, 0.7, 1]],
            [0.5, [1, 0.5, 0.1, 1]],
            [1, [0.6, 0.1, 0.02, 0]],
          ],
        }, 80],
    ];
  }

  /** A rocket trail on `emitter`; `scale` 1 = the Seeker's, less for darts and hornets (thinner, fewer particles). */
  missileTrail(emitter: AbstractMesh, scale = 1): { stop(): void } {
    const proxy = new Mesh("missileTrailEmitter", this.scene);
    proxy.isPickable = false;
    proxy.position.copyFrom(emitter.getAbsolutePosition());
    proxy.computeWorldMatrix(true);
    const flameSpec: Spec = {
        name: "missileFlame",
        texture: this.blob,
        capacity: Math.max(16, Math.round(120 * scale)),
        emitRate: 220 * scale,
        life: [0.08, 0.16],
        size: [0.5 * (0.4 + 0.6 * scale), 0.75 * (0.4 + 0.6 * scale)],
        power: [0.2, 1],
        additive: true,
        dir1: new Vector3(-0.1, -0.1, -0.1),
        dir2: new Vector3(0.1, 0.1, 0.1),
        colors: [
          [0, [1, 0.95, 0.75, 1]],
          [0.5, [1, 0.5, 0.12, 0.8]],
          [1, [0.6, 0.1, 0.02, 0]],
        ],
        sizeGradient: [
          [0, 1],
          [1, 0.2],
        ],
    };
    const smokeSpec: Spec = {
        name: "missileSmoke",
        texture: this.smoke,
        capacity: Math.max(24, Math.round(280 * scale)),
        emitRate: 160 * scale,
        life: [0.7, 1.2],
        size: [0.35 * (0.4 + 0.6 * scale), 0.55 * (0.4 + 0.6 * scale)],
        power: [0.2, 0.9],
        additive: false,
        gravity: new Vector3(0, 0.5, 0),
        dir1: new Vector3(-0.3, -0.1, -0.3),
        dir2: new Vector3(0.3, 0.4, 0.3),
        colors: [
          [0, [0.85, 0.85, 0.85, 0.0]],
          [0.1, [0.8, 0.8, 0.8, 0.4]],
          [1, [0.6, 0.6, 0.62, 0]],
        ],
        sizeGradient: [
          [0, 0.7],
          [1, 3],
        ],
        angularSpeed: [-1, 1],
        initialRotation: [0, 6.28],
    };
    const flame = this.build(flameSpec, proxy);
    const smoke = this.build(smokeSpec, proxy);
    flame.start();
    smoke.start();
    const trail: Trail = { systems: [flame, smoke], emitter, proxy, stopped: false, disposeAt: 0 };
    this.trails.push(trail);
    return { stop: () => this.stopTrail(trail) };
  }

  pickupBurst(position: Vector3): void {
    this.burst(this.pickupSpec(), position.clone(), 45);
  }

  /** A repair kit taken: green sparks rising off the car, with a few white glints. */
  repairBurst(position: Vector3): void {
    this.burst(this.repairSpec(), position.clone(), 60);
  }

  private repairSpec(): Spec {
    return {
      name: "repairBurst",
      texture: this.spark,
      capacity: 80,
      emitRate: 0,
      life: [0.5, 1.1],
      size: [0.14, 0.34],
      power: [2, 6],
      additive: true,
      gravity: new Vector3(0, 2.5, 0),
      dir1: new Vector3(-0.8, 0.3, -0.8),
      dir2: new Vector3(0.8, 1.6, 0.8),
      sphere: [0.8, 1.6],
      colors: [
        [0, [0.9, 1, 0.9, 1]],
        [0.4, [0.25, 1, 0.45, 0.95]],
        [1, [0.05, 0.5, 0.15, 0]],
      ],
      velocityGradient: [
        [0, 1],
        [1, 0.25],
      ],
    };
  }

  private pickupSpec(): Spec {
    return {
        name: "pickupBurst",
        texture: this.spark,
        capacity: 80,
        emitRate: 0,
        life: [0.45, 0.9],
        size: [0.18, 0.4],
        power: [3, 8],
        additive: true,
        gravity: new Vector3(0, -3, 0),
        dir1: new Vector3(-1, -0.2, -1),
        dir2: new Vector3(1, 1.2, 1),
        sphere: [0.4, 1],
        colors: [
          [0, [0.8, 1, 1, 1]],
          [0.5, [0.3, 0.8, 1, 0.9]],
          [1, [0.1, 0.3, 1, 0]],
        ],
        velocityGradient: [
          [0, 1],
          [1, 0.2],
        ],
      };
  }

  /** The ice breaking open (docs/PLAN-v8-snow.md WP2b): pale ice shards thrown up and a low puff of mist over a hole of `radius`. */
  iceBurst(position: Vector3, radius: number): void {
    const p = position.clone();
    p.y += 0.15;
    const r = Math.max(0.5, radius);
    this.burst(
      {
        name: "iceShards",
        texture: this.spark,
        capacity: 60,
        emitRate: 0,
        life: [0.5, 1.1],
        size: [0.1, 0.28],
        power: [3, 7 + r],
        additive: false,
        gravity: new Vector3(0, -9, 0),
        dir1: new Vector3(-1, 1.2, -1),
        dir2: new Vector3(1, 2.6, 1),
        box: [new Vector3(-r * 0.6, 0, -r * 0.6), new Vector3(r * 0.6, 0.1, r * 0.6)],
        colors: [
          [0, [0.8, 0.92, 1, 1]],
          [1, [0.7, 0.85, 0.95, 0]],
        ],
      },
      p,
      Math.round(24 + 6 * r),
    );
    this.burst(
      {
        name: "iceMist",
        texture: this.smoke,
        capacity: 30,
        emitRate: 0,
        life: [1.2, 2.2],
        size: [1.2, 2.4],
        power: [0.6, 1.8],
        additive: false,
        gravity: new Vector3(0, 0.15, 0),
        dir1: new Vector3(-1, 0.1, -1),
        dir2: new Vector3(1, 0.5, 1),
        box: [new Vector3(-r * 0.7, 0, -r * 0.7), new Vector3(r * 0.7, 0.2, r * 0.7)],
        colors: [
          [0, [0.82, 0.9, 0.96, 0.5]],
          [1, [0.82, 0.9, 0.96, 0]],
        ],
        sizeGradient: [
          [0, 0.7],
          [1, 1.8],
        ],
      },
      p,
      Math.round(10 + 3 * r),
    );
  }

  /** Water spray at the surface point `position` (`power` ~ 1 for a car at 90 km/h). */
  splash(position: Vector3, power: number, count: number): void {
    this.burst(this.splashSpec(power), position.clone(), count);
  }

  private splashSpec(power: number): Spec {
    return {
      name: "waterSplash",
      texture: this.blob,
      capacity: 60,
      emitRate: 0,
      life: [0.6, 1.1],
      size: [0.25, 0.5],
      power: [2 + 3 * power, 4 + 6 * power],
      additive: false,
      gravity: new Vector3(0, -9, 0),
      dir1: new Vector3(-0.7, 1, -0.7),
      dir2: new Vector3(0.7, 1.8, 0.7),
      box: [new Vector3(-0.8, 0, -1.2), new Vector3(0.8, 0.1, 1.2)],
      colors: [
        [0, [0.85, 0.93, 1, 0.75]],
        [0.6, [0.75, 0.88, 0.98, 0.45]],
        [1, [0.7, 0.85, 0.95, 0]],
      ],
      sizeGradient: [
        [0, 0.8],
        [1, 2.2],
      ],
    };
  }

  sparks(position: Vector3, normal: Vector3): void {
    this.burst(this.sparkSpec(normal), position.clone(), 28);
  }

  private sparkSpec(normal: Vector3): Spec {
    const n = normal.lengthSquared() > 1e-6 ? normal.normalizeToNew() : TMP_UP;
    return {
        name: "impactSparks",
        texture: this.spark,
        capacity: 60,
        emitRate: 0,
        life: [0.25, 0.55],
        size: [0.07, 0.14],
        power: [6, 15],
        additive: true,
        gravity: new Vector3(0, -14, 0),
        dir1: new Vector3(n.x - 0.5, n.y - 0.2, n.z - 0.5),
        dir2: new Vector3(n.x + 0.5, n.y + 0.7, n.z + 0.5),
        colors: [
          [0, [1, 0.95, 0.7, 1]],
          [0.5, [1, 0.6, 0.15, 1]],
          [1, [0.7, 0.2, 0.05, 0]],
        ],
      };
  }

  dispose(): void {
    this.scene.onBeforeRenderObservable.remove(this.multiRenderObserver);
    this.multiRenderObserver = null;
    for (const fx of this.cars) {
      fx.exhaust.ps.dispose(false);
      fx.exhaust.emitterMesh.dispose();
      for (const t of [...fx.flames, ...fx.drift, ...fx.dust, ...fx.fire, fx.hoodSmoke, fx.steam]) {
        t.ps.dispose(false);
        t.emitterMesh.dispose();
      }
    }
    this.cars.length = 0;
    for (const o of this.oneShots) for (const s of o.systems) s.dispose(false);
    this.oneShots.length = 0;
    for (const t of this.trails) {
      for (const s of t.systems) s.dispose(false);
      t.proxy.dispose();
    }
    this.trails.length = 0;
    this.light.dispose();
    this.blob.dispose();
    this.smoke.dispose();
    this.spark.dispose();
  }

  // ------------------------------------------------------------------ internals

  private stopTrail(t: Trail): void {
    if (t.stopped) return;
    t.stopped = true;
    for (const s of t.systems) s.stop();
    t.disposeAt = this.time + 3.5; // longest particle life is ~1.2 s; generous margin
  }

  /** One-shot: emits `count` particles at `position`, then stops and disposes itself. */
  private burst(spec: Spec, position: Vector3, count: number): void {
    const ps = this.build(spec, position);
    const isCpu = !this.useGpu || ps instanceof ParticleSystem;
    let emitFor: number;
    if (isCpu && ps instanceof ParticleSystem) {
      ps.manualEmitCount = count; // all at once
      emitFor = 0.05;
    } else {
      emitFor = 0.08; // GPU: emit at count / emitFor per second for a short window
      ps.emitRate = count / emitFor;
    }
    ps.start();
    this.oneShots.push({
      systems: [ps],
      emitFor,
      life: spec.life[1],
      born: this.time,
      stopAt: -1,
      disposeAt: 0,
      stopped: false,
    });
  }

  /** Builds a system (GPU if enabled/supported, else CPU) from a spec. Not started. */
  private build(spec: Spec, emitter: AbstractMesh | Vector3): IParticleSystem {
    let ps: IParticleSystem;
    if (this.useGpu) {
      try {
        ps = new GPUParticleSystem(spec.name, { capacity: spec.capacity, emitRateControl: true }, this.scene);
      } catch (e) {
        console.warn("[Particles] GPU particle system failed, using CPU", e);
        ps = new ParticleSystem(spec.name, spec.capacity, this.scene);
      }
    } else {
      ps = new ParticleSystem(spec.name, spec.capacity, this.scene);
    }

    ps.isLocal = !!spec.local; // before first use: it changes the GPU shader defines
    ps.particleTexture = spec.texture;
    ps.emitter = emitter;
    ps.updateSpeed = 1 / 60;
    ps.blendMode = spec.additive ? ParticleSystem.BLENDMODE_ADD : ParticleSystem.BLENDMODE_STANDARD;
    ps.emitRate = spec.emitRate;
    ps.minLifeTime = spec.life[0];
    ps.maxLifeTime = spec.life[1];
    ps.minSize = spec.size[0];
    ps.maxSize = spec.size[1];
    ps.minEmitPower = spec.power[0];
    ps.maxEmitPower = spec.power[1];
    ps.gravity = spec.gravity ?? Vector3.Zero();
    if (spec.angularSpeed) {
      ps.minAngularSpeed = spec.angularSpeed[0];
      ps.maxAngularSpeed = spec.angularSpeed[1];
    }
    if (spec.initialRotation) {
      ps.minInitialRotation = spec.initialRotation[0];
      ps.maxInitialRotation = spec.initialRotation[1];
    }

    if (spec.sphere) {
      const e = ps.createSphereEmitter(spec.sphere[0], spec.sphere[1]);
      e.directionRandomizer = 0.3;
    } else {
      const [minBox, maxBox] = spec.box ?? [Vector3.Zero(), Vector3.Zero()];
      ps.createBoxEmitter(spec.dir1, spec.dir2, minBox, maxBox);
    }

    for (const [t, c] of spec.colors) ps.addColorGradient(t, new Color4(c[0], c[1], c[2], c[3]));
    if (spec.sizeGradient) for (const [t, f] of spec.sizeGradient) ps.addSizeGradient(t, f);
    if (spec.velocityGradient) for (const [t, f] of spec.velocityGradient) ps.addVelocityGradient(t, f);

    ps.disposeOnStop = false;
    this.built.set(ps, { spec, emitter });
    return ps;
  }

  private makeBlobTexture(name: string, lumpy: boolean): Texture {
    const s = 128;
    const tex = new DynamicTexture(name, { width: s, height: s }, this.scene, false);
    const ctx = tex.getContext() as CanvasRenderingContext2D;
    ctx.clearRect(0, 0, s, s);
    const blob = (cx: number, cy: number, r: number, a: number): void => {
      const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
      g.addColorStop(0, `rgba(255,255,255,${a})`);
      g.addColorStop(0.35, `rgba(255,255,255,${a * 0.55})`);
      g.addColorStop(0.7, `rgba(255,255,255,${a * 0.14})`);
      g.addColorStop(1, "rgba(255,255,255,0)");
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, s, s);
    };
    if (lumpy) {
      blob(s / 2, s / 2, s * 0.42, 0.55);
      for (let i = 0; i < 7; i++) {
        const ang = Math.random() * Math.PI * 2;
        const d = s * (0.1 + Math.random() * 0.18);
        blob(s / 2 + Math.cos(ang) * d, s / 2 + Math.sin(ang) * d, s * (0.18 + Math.random() * 0.12), 0.45);
      }
    } else {
      blob(s / 2, s / 2, s / 2, 1);
    }
    tex.update();
    tex.hasAlpha = true;
    tex.wrapU = Texture.CLAMP_ADDRESSMODE;
    tex.wrapV = Texture.CLAMP_ADDRESSMODE;
    return tex;
  }

  private makeSparkTexture(): Texture {
    const s = 64;
    const tex = new DynamicTexture("pSpark", { width: s, height: s }, this.scene, false);
    const ctx = tex.getContext() as CanvasRenderingContext2D;
    ctx.clearRect(0, 0, s, s);
    const g = ctx.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
    g.addColorStop(0, "rgba(255,255,255,1)");
    g.addColorStop(0.18, "rgba(255,255,255,1)");
    g.addColorStop(0.45, "rgba(255,255,255,0.28)");
    g.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, s, s);
    tex.update();
    tex.hasAlpha = true;
    tex.wrapU = Texture.CLAMP_ADDRESSMODE;
    tex.wrapV = Texture.CLAMP_ADDRESSMODE;
    return tex;
  }
}
