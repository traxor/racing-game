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
import type { BoxParticleEmitter } from "@babylonjs/core/Particles/EmitterTypes/boxParticleEmitter";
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
import { PROJECTILE_LOOKS } from "../weapons/MissileVisual";
import { smokeTrailing } from "../weapons/smokeItem";
import { blastLight, blastLightLife, blastLightScale } from "./blastFlash";
import type { BlastLight } from "./blastFlash";
import { violentScale } from "./debrisMath";
import { mistAlpha, sprayRate, sprayStrength } from "./rainMath";
import type { RainQuality } from "../app/GraphicsConfig";
import { MAX_CLOUDS, setAtmosphereClouds } from "./Atmosphere";

/** Blasts at or above this scale add the Skyhammer's own big dust ring (RaceSession.explosionAt) instead of the small one. */
const SKY_RING_MIN = 1.5;
/** A struck car's velocity (Car.velocity): what an explosion's cloud and debris are carried along with. */
export interface Carry {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}
/** Share of the struck car's velocity the black cloud starts with. */
const CLOUD_CARRY = 0.9;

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
  /**
   * Babylon takes a size gradient's values as the particle size in metres (minSize / maxSize are then ignored). true = the
   * gradient values are factors of the mean of `size`. Only the
   * Smoke item uses it; the older effects were tuned with the absolute values.
   */
  sizeGradientScaled?: boolean;
  /** Always a CPU ParticleSystem (exact burst counts: a GPU burst emits count / window, so 1 can come out 0 or 2). */
  cpu?: boolean;
  velocityGradient?: [number, number][];
  angularSpeed?: [number, number];
  initialRotation?: [number, number];
  /** Simulate in emitter-local space: particles move with the emitter (used for exhaust flames). */
  local?: boolean;
}

/** A pooled one-shot kind: one spec, built into systems that are reused (finished systems are parked out of the scene). */
interface Kind {
  spec: Spec;
  free: OneShot[];
  /** Systems warm-up builds ahead (concurrent bursts of the kind within its hold time, about life + 0.6 s). */
  prefill: number;
}

/** A pooled burst system. The record is reused together with its system: no allocation per burst. */
interface OneShot {
  kind: Kind;
  ps: IParticleSystem;
  /** The system's emitter (a Vector3 owned by this record, moved on every use). */
  at: Vector3;
  /** The box emitter (it owns copies of the spec vectors; direction and extents are set per use); null for sphere emitters. */
  box: BoxParticleEmitter | null;
  /** Seconds to keep emitting once ready. */
  emitFor: number;
  /** Seconds the last particle lives after emission stops. */
  life: number;
  born: number;
  /** -1 until every system's effect has compiled (first use compiles shaders asynchronously). */
  stopAt: number;
  disposeAt: number;
  stopped: boolean;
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
  /** Rain maps (v31 WP5): the tyre spray rooster tails from the rear wheels, and a mist cloud behind the car. */
  spray?: Tracked[];
  mist?: Tracked;
  /** Smoke item: the puffs of a held trail, from behind the rear bumper (world space). */
  smokeTrail: Tracked;
  /** v35 WP4: the exhaust and boost flame emitters with their rest positions (car root frame), and the offset they sit at (a crushed tail moves them). */
  exhaustMeshes: { mesh: Mesh; x: number; y: number; z: number }[];
  exhaustAt: [number, number, number];
  boostOn: boolean;
  driftOn: boolean;
  wasInWater: boolean;
  /** this.time of the last wake-spray burst. */
  sprayAt: number;
}

/** Missile trail systems of one scale (their capacity depends on it); finished trails are parked here. */
interface TrailKind {
  scale: number;
  flame: Kind;
  smoke: Kind;
  free: Trail[];
}

interface Trail {
  kind: TrailKind;
  systems: IParticleSystem[];
  /** Emit rate of each system while the trail is live (parked and warm-up trails emit nothing). */
  rates: number[];
  emitter: AbstractMesh | null;
  /** Our own emitter that follows `emitter`. Babylon disposes (WITH textures) every particle
   *  system whose emitter mesh is disposed, which would destroy our shared textures. */
  proxy: Mesh;
  stopped: boolean;
  disposeAt: number;
  /** The handle given to the owner (one per record). */
  handle: { stop(): void; boost(): void };
}

/** Trail records built ahead (warm-up) per projectile kind's trail scale, so a launch finds one ready. Sized for a
 *  pack of 8 in combat (a record is held for the flight + 1.4 s): with half these, every race still built ~40 GPU
 *  systems mid-race (each one creates its own textures). */
const TRAIL_PREFILL: Record<string, number> = { missile: 8, tailgunner: 6, hornet: 24, dart: 12, skyhammer: 2 };

const TMP_UP = new Vector3(0, 1, 0);
const AWAY = new Vector3(0, -500, 0);
/** The deploy puff tints RaceSession passes (oil, mine, the rest): their kinds are built up front. */
const DEPLOY_TINTS: [number, number, number][] = [
  [0.05, 0.05, 0.06],
  [0.35, 0.33, 0.25],
  [0.5, 0.46, 0.4],
];
const DEFAULT_TINT: [number, number, number] = [0.5, 0.45, 0.4];

function carSystems(fx: CarFx): Tracked[] {
  const { exhaust, flames, drift, dust, hoodSmoke, fire, steam, smokeTrail, spray, mist } = fx;
  return [
    exhaust,
    ...flames,
    ...drift,
    ...dust,
    hoodSmoke,
    ...fire,
    steam,
    smokeTrail,
    ...(spray ?? []),
    ...(mist ? [mist] : []),
  ];
}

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
  /** Bursts and trails in flight (their records return to the pools when they finish). */
  private readonly oneShots: OneShot[] = [];
  private readonly trails: Trail[] = [];

  // pools: see initKinds
  private readonly kinds: Kind[] = [];
  private readonly trailKinds: TrailKind[] = [];
  private readonly puffKinds = new Map<number, Kind>();
  private readonly kExplosion: { kind: Kind; count: number }[] = [];
  private kPickup!: Kind;
  private kRepair!: Kind;
  private kImpact!: Kind;
  private kSplash!: Kind;
  private kFlareSparks!: Kind;
  private kFlareGlow!: Kind;
  private kPunctureSparks!: Kind;
  private kPunctureHiss!: Kind;
  private kShieldChips!: Kind;
  private kShieldSparks!: Kind;
  private kShieldFlash!: Kind;
  private kIceShards!: Kind;
  private kIceMist!: Kind;
  private kSmokeBurst!: Kind;
  private kDustRing!: Kind;
  private readonly warmShots: OneShot[] = [];
  /** WP5: 1 = full, less on low / phones: scales the black smoke count (the overdraw-heavy layer). */
  private quality = 1;
  /** WP5: debris + shock shell (effects/Debris.ts), fed on every explosion (also the replica's). */
  private blastHook: ((position: Vector3, scale: number, carry: Carry | null) => void) | null = null;
  private readonly smokeDense: Texture;
  private readonly warmTrails: Trail[] = [];
  private readonly warmCar: { ps: IParticleSystem; rate: number }[] = [];
  /** this.time at which a warm-up started by setGpu parks its systems (-1: none pending). */
  private warmEndAt = -1;
  private readonly tmpV = new Vector3();
  private readonly tmpP = new Vector3();

  private multiRenderObserver: Observer<Scene> | null = null;

  private readonly light: PointLight;
  private lightAge = 99;
  private lightPeak = 0;
  /** Night maps: the explosion flash goes to NightLights' pool instead of the one light below (see setFlashSink). */
  private flashSink: ((position: Vector3, scale: number) => void) | null = null;
  private lightLife = 0.7;
  private readonly lightOut: BlastLight = { k: 0, r: 1, g: 1, b: 1 };
  /** Peak of the flash at the Seeker's scale on a day map (the sun outshines most of it; shade and tunnels show it). */
  private static readonly LIGHT_PEAK = 20;

  /** Alpine maps: the off-road wheels throw white snow (lighter, slower, brighter) instead of brown dust. */
  private readonly snow: boolean;
  /** Rain maps: every car gets spray and mist systems (built in attachCar). */
  private readonly rain: boolean;
  /** Rain state (RainWorld.update): the road's wetness 0..1, the graphics setting, and the camera position the mist fades by. */
  private rainWet = 0;
  private rainQuality: RainQuality = "off";
  private readonly viewer = new Vector3();
  private viewerCar: Car | null = null;

  constructor(scene: Scene, graphics: GraphicsConfig, opts: { snow?: boolean; rain?: boolean } = {}) {
    this.scene = scene;
    this.snow = opts.snow === true;
    this.rain = opts.rain === true;
    this.useGpu = graphics.gpuParticles && GPUParticleSystem.IsSupported;
    if (this.useGpu && scene.getEngine().isWebGPU) this.guardMultiRender();
    this.blob = this.makeBlobTexture("pBlob", false);
    this.smoke = this.makeBlobTexture("pSmoke", true);
    this.smokeDense = this.makeCloudTexture();
    // the haze post-process cannot see particles: it is told where the black clouds are (soft spheres), see Atmosphere
    setAtmosphereClouds(scene, (pos, alpha) => this.fillAtmosphereClouds(pos, alpha));
    this.spark = this.makeSparkTexture();

    // One pooled light, created up-front at intensity 0: adding/removing lights at runtime
    // would recompile every material's shader (a visible hitch).
    this.light = new PointLight("explosionLight", new Vector3(0, -100, 0), scene);
    this.light.diffuse = new Color3(1, 0.62, 0.25);
    this.light.specular = new Color3(1, 0.7, 0.4);
    this.light.falloffType = Light.FALLOFF_STANDARD;
    this.light.range = 42;
    this.light.intensity = 0;

    this.initKinds();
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

  /** WP5: black smoke count factor (1 full; 0.5 on the low preset / phones). */
  setQuality(q: number): void {
    this.quality = Math.min(1, Math.max(0.2, q));
  }

  /** WP5: called on every explosion with the blast point and scale (the debris and shock shell live in effects/Debris.ts). */
  setBlastHook(hook: ((position: Vector3, scale: number, carry: Carry | null) => void) | null): void {
    this.blastHook = hook;
  }

  /** The soft smoke blob (shared with Debris' trail puffs; owned and disposed here). */
  get smokeTexture(): Texture {
    return this.smoke;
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
   * Builds the one-shot kinds (the pooled specs; no system yet) once. Every burst afterwards takes a system of its kind
   * from the pool (building one only when the pool is empty) and sets just the per-use numbers, so nothing is built or
   * disposed per call. Shader effects compile on a system's first render: `warmAll` starts one of each kind at load.
   */
  private initKinds(): void {
    const blob = this.blob;
    const smoke = this.smoke;
    const spark = this.spark;
    const z = Vector3.Zero();
    // 12 per layer (v27, was 8): a Hornet salvo is 6 blasts at once, so a Seeker plus a salvo left 1 free; each extra
    // system built mid-race makes its own textures. The smokes live longest: 16.
    for (const [spec, count] of this.explosionSpecs())
      this.kExplosion.push({
        kind: this.mkKind(spec, spec.name === "boomSmoke" || spec.name === "boomBlack" ? 16 : 12),
        count,
      });
    this.kPickup = this.mkKind(this.pickupSpec());
    this.kRepair = this.mkKind(this.repairSpec());
    this.kImpact = this.mkKind(this.sparkSpec(TMP_UP), 6);
    this.kSplash = this.mkKind(this.splashSpec(1), 3);
    this.kFlareSparks = this.mkKind({
      name: "flareSparks",
      texture: spark,
      capacity: 80,
      emitRate: 0,
      life: [0.6, 1.2],
      size: [0.25, 0.55],
      power: [5, 13],
      additive: true,
      gravity: new Vector3(0, -2.5, 0),
      dir1: z,
      dir2: z,
      colors: [
        [0, [1, 1, 0.9, 1]],
        [0.35, [1, 0.8, 0.35, 1]],
        [1, [1, 0.35, 0.05, 0]],
      ],
      velocityGradient: [
        [0, 1],
        [1, 0.25],
      ],
    });
    this.kFlareGlow = this.mkKind({
      name: "flareGlow",
      texture: blob,
      capacity: 12,
      emitRate: 0,
      life: [0.25, 0.5],
      size: [1.6, 2.6],
      power: [0.5, 2],
      additive: true,
      dir1: z,
      dir2: z,
      colors: [
        [0, [1, 0.95, 0.8, 0.9]],
        [1, [1, 0.5, 0.15, 0]],
      ],
    });
    this.kPunctureSparks = this.mkKind({
      name: "punctureSparks",
      texture: spark,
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
    });
    this.kPunctureHiss = this.mkKind({
      name: "punctureHiss",
      texture: smoke,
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
    });
    this.kShieldChips = this.mkKind({
      name: "shieldChips",
      texture: spark,
      capacity: 40,
      emitRate: 0,
      life: [0.5, 1.1],
      size: [0.12, 0.3],
      power: [3, 9],
      additive: false,
      gravity: new Vector3(0, -9, 0),
      dir1: z,
      dir2: z,
      colors: [
        [0, [0.75, 0.78, 0.82, 1]],
        [0.7, [0.3, 0.32, 0.35, 1]],
        [1, [0.15, 0.15, 0.16, 0]],
      ],
    });
    this.kShieldSparks = this.mkKind({
      name: "shieldSparks",
      texture: spark,
      capacity: 40,
      emitRate: 0,
      life: [0.3, 0.7],
      size: [0.15, 0.35],
      power: [5, 12],
      additive: true,
      gravity: new Vector3(0, -3, 0),
      dir1: z,
      dir2: z,
      colors: [
        [0, [0.8, 1, 1, 1]],
        [0.4, [0.4, 0.8, 1, 1]],
        [1, [0.1, 0.4, 1, 0]],
      ],
    });
    this.kShieldFlash = this.mkKind({
      name: "shieldFlash",
      texture: blob,
      capacity: 8,
      emitRate: 0,
      life: [0.12, 0.25],
      size: [1.2, 2],
      power: [0.2, 1],
      additive: true,
      dir1: z,
      dir2: z,
      colors: [
        [0, [0.7, 0.95, 1, 0.9]],
        [1, [0.2, 0.5, 1, 0]],
      ],
    });
    this.kIceShards = this.mkKind({
      name: "iceShards",
      texture: spark,
      capacity: 60,
      emitRate: 0,
      life: [0.5, 1.1],
      size: [0.1, 0.28],
      power: [3, 8],
      additive: false,
      gravity: new Vector3(0, -9, 0),
      dir1: new Vector3(-1, 1.2, -1),
      dir2: new Vector3(1, 2.6, 1),
      box: [new Vector3(-0.6, 0, -0.6), new Vector3(0.6, 0.1, 0.6)],
      colors: [
        [0, [0.8, 0.92, 1, 1]],
        [1, [0.7, 0.85, 0.95, 0]],
      ],
    });
    this.kIceMist = this.mkKind({
      name: "iceMist",
      texture: smoke,
      capacity: 30,
      emitRate: 0,
      life: [1.2, 2.2],
      size: [1.2, 2.4],
      power: [0.6, 1.8],
      additive: false,
      gravity: new Vector3(0, 0.15, 0),
      dir1: new Vector3(-1, 0.1, -1),
      dir2: new Vector3(1, 0.5, 1),
      box: [new Vector3(-0.7, 0, -0.7), new Vector3(0.7, 0.2, 0.7)],
      colors: [
        [0, [0.82, 0.9, 0.96, 0.5]],
        [1, [0.82, 0.9, 0.96, 0]],
      ],
      sizeGradient: [
        [0, 0.7],
        [1, 1.8],
      ],
    });
    this.kShieldChips.prefill = 6; // v35: glass shards and paint chips of car damage share it
    this.kPunctureSparks.prefill = 4; // up to four wheels at once
    this.kPunctureHiss.prefill = 4;
    // Smoke item (v23): a burst cloud is one system of soft grey puffs over the sphere of its volume (per-use box and sizes,
    // see smokeBurst); `life` matches TUNING.weapons.smoke.burstTtlS so the puffs fade as the volume thins
    const SM = TUNING.weapons.smoke;
    this.kSmokeBurst = this.mkKind(
      {
        name: "smokeBurst",
        texture: smoke,
        capacity: 140,
        emitRate: 0,
        life: [SM.burstTtlS * 0.8, SM.burstTtlS],
        size: [7, 10.5],
        power: [0.4, 1.4],
        additive: false,
        gravity: new Vector3(0, 0.05, 0),
        dir1: new Vector3(-1, 0.05, -1),
        dir2: new Vector3(1, 0.35, 1),
        box: [new Vector3(-3, 0, -3), new Vector3(3, 2, 3)],
        colors: [
          [0, [0.74, 0.75, 0.77, 0]],
          [0.06, [0.74, 0.75, 0.77, 0.92]],
          [0.65, [0.72, 0.73, 0.75, 0.85]],
          [1, [0.7, 0.71, 0.73, 0]],
        ],
        sizeGradient: [
          [0, 0.75],
          [1, 1.2],
        ],
        sizeGradientScaled: true,
        angularSpeed: [-0.4, 0.4],
        initialRotation: [0, 6.28],
      },
      4,
    );
    // Skyhammer impact (v26): a flat ring of dust thrown outward over the ground (horizontal directions, a fast start)
    this.kDustRing = this.mkKind({
      name: "dustRing",
      texture: smoke,
      capacity: 70,
      emitRate: 0,
      life: [0.9, 1.6],
      size: [2.2, 3.6],
      power: [14, 22],
      additive: false,
      gravity: new Vector3(0, 0.3, 0),
      dir1: new Vector3(-1, 0.02, -1),
      dir2: new Vector3(1, 0.14, 1),
      box: [new Vector3(-0.5, 0, -0.5), new Vector3(0.5, 0.2, 0.5)],
      colors: [
        [0, [0.62, 0.55, 0.45, 0.0]],
        [0.08, [0.62, 0.55, 0.45, 0.55]],
        [1, [0.55, 0.5, 0.44, 0]],
      ],
      sizeGradient: [
        [0, 0.5],
        [1, 2.2],
      ],
      velocityGradient: [
        [0, 1],
        [1, 0.05],
      ],
      angularSpeed: [-0.8, 0.8],
      initialRotation: [0, 6.28],
    });
    this.kDustRing.prefill = 8; // every blast throws a small ring now
    // deploy puffs: one kind per tint (the colour gradient is baked into a system); RaceSession's tints
    for (const t of DEPLOY_TINTS) this.puffKind(t[0], t[1], t[2]);
    for (const look of Object.values(PROJECTILE_LOOKS)) this.trailKind(look.trail);
  }

  private mkKind(spec: Spec, prefill = 2): Kind {
    const kind: Kind = { spec, free: [], prefill };
    this.kinds.push(kind);
    return kind;
  }

  /** The deploy-puff kind for a tint (linear rgb), made on first use. */
  private puffKind(r: number, g: number, b: number): Kind {
    const key = ((r * 255) | 0) * 65536 + ((g * 255) | 0) * 256 + ((b * 255) | 0);
    let kind = this.puffKinds.get(key);
    if (!kind) {
      kind = this.mkKind({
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
          [0, [r, g, b, 0.6]],
          [1, [r, g, b, 0]],
        ],
      });
      kind.prefill = 3;
      this.puffKinds.set(key, kind);
    }
    return kind;
  }

  /** The trail kind (flame + smoke specs) of a trail scale, made on first use. */
  private trailKind(scale: number): TrailKind {
    for (const k of this.trailKinds) if (k.scale === scale) return k;
    const sz = 0.4 + 0.6 * scale;
    // v26 Skyhammer (scale >= 2): a thick smoke column that lives ~3 s, so the launch and the cruise show from far away
    const heavy = scale >= 2;
    const flame: Kind = {
      free: [],
      prefill: 0,
      spec: {
        name: "missileFlame",
        texture: this.blob,
        capacity: Math.max(16, Math.round(120 * scale)),
        emitRate: 220 * scale,
        life: [0.08, 0.16],
        size: [0.5 * sz, 0.75 * sz],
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
      },
    };
    const smoke: Kind = {
      free: [],
      prefill: 0,
      spec: {
        name: "missileSmoke",
        texture: this.smoke,
        capacity: heavy ? 1100 : Math.max(24, Math.round(280 * scale)),
        emitRate: (heavy ? 130 : 160) * scale,
        life: heavy ? [2.4, 3.6] : [0.7, 1.2],
        size: heavy ? [0.8 * sz, 1.2 * sz] : [0.35 * sz, 0.55 * sz],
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
      },
    };
    const kind: TrailKind = { scale, flame, smoke, free: [] };
    this.trailKinds.push(kind);
    return kind;
  }

  // ------------------------------------------------------------------ pooling

  /** A system of `kind` ready for one burst: from the pool (put back into the scene) or newly built. Not started. */
  private take(kind: Kind): OneShot {
    const o = kind.free.pop();
    if (o) {
      this.scene.addParticleSystem(o.ps);
      const spec = kind.spec;
      o.ps.minSize = spec.size[0];
      o.ps.maxSize = spec.size[1];
      o.ps.minEmitPower = spec.power[0];
      o.ps.maxEmitPower = spec.power[1];
      o.ps.minScaleX = o.ps.maxScaleX = o.ps.minScaleY = o.ps.maxScaleY = 1; // a big blast scales them (boom)
      return o;
    }
    const at = new Vector3(0, -500, 0);
    const ps = this.build({ ...kind.spec, emitRate: 0 }, at);
    const box = kind.spec.sphere ? null : (ps.particleEmitterType as BoxParticleEmitter);
    return { kind, ps, at, box, emitFor: 0, life: kind.spec.life[1], born: 0, stopAt: -1, disposeAt: 0, stopped: true };
  }

  /** Starts a burst of `count` particles from the taken system (its `at` and per-use numbers are already set). */
  private fire(o: OneShot, count: number): void {
    const ps = o.ps;
    if (ps instanceof ParticleSystem) {
      ps.manualEmitCount = count; // all at once
      o.emitFor = 0.05;
    } else {
      o.emitFor = 0.08; // GPU: emit at count / emitFor per second for a short window
      ps.emitRate = count / o.emitFor;
    }
    ps.start();
    o.life = o.kind.spec.life[1];
    o.born = this.time;
    o.stopAt = -1;
    o.disposeAt = 0;
    o.stopped = false;
    this.oneShots.push(o);
  }

  /** Takes a finished (stopped, every particle dead) burst system out of the scene and back into its pool. */
  private park(o: OneShot): void {
    const ps = o.ps;
    ps.stop();
    ps.emitRate = 0;
    if (ps instanceof ParticleSystem) ps.manualEmitCount = -1;
    // drop leftovers: a warm-up burst is parked while its particle still lives (endWarm), and a parked system never ages,
    // so the next use would start with a stale particle 500 m down (the black cloud's depth stand-in followed it, v27)
    ps.reset();
    this.scene.removeParticleSystem(ps);
    o.kind.free.push(o);
  }

  /** The scratch point `position` + (0, dy, 0): callers' vectors are never kept. */
  private scratchAt(position: Vector3, dy = 0): Vector3 {
    return this.tmpP.copyFrom(position).addInPlaceFromFloats(0, dy, 0);
  }

  // ------------------------------------------------------------------ warm-up

  /**
   * Warm-up (RaceSession.warmUp, browser): starts one system of every pooled spec (each burst kind and each trail scale)
   * at `pos`, far below the world, emitting a few particles so the update and render shaders (and WebGPU pipelines)
   * compile now. They are the very systems the race reuses: `endWarm()` parks them in their pools. Builds synchronously
   * (about 25 systems): `prefillTrails` adds the extra trail records after a yield.
   */
  warmAll(pos: Vector3, withCar = false): void {
    for (const kind of this.kinds) {
      const o = this.take(kind);
      o.at.copyFrom(pos);
      const ps = o.ps;
      if (ps instanceof ParticleSystem) ps.manualEmitCount = 1;
      else ps.emitRate = 600;
      ps.start();
      this.warmShots.push(o);
    }
    for (const tk of this.trailKinds) this.warmTrail(tk, pos);
    // a car's own systems (boost flames, drift smoke, dust, fire, spray) run at rate 0 until needed, and a GPU system that never
    // emitted is not drawn: the first boost of a race built its pipelines. Every car's are alike: the first one's emit now.
    // Only behind the loading screen (`withCar`): they emit at the car, where a live settings change would show it.
    const fx = this.cars[0];
    if (!fx || !withCar) return;
    for (const t of carSystems(fx)) {
      this.warmCar.push({ ps: t.ps, rate: t.ps.emitRate });
      t.ps.emitRate = 600;
    }
  }

  /** Warm-up, after `warmAll`: builds the extra systems of every burst kind (Kind.prefill) and starts them too. */
  prefillShots(pos: Vector3): void {
    for (const kind of this.kinds) {
      let have = kind.free.length;
      for (const o of this.warmShots) if (o.kind === kind) have++;
      for (let i = have; i < kind.prefill; i++) {
        const o = this.take(kind);
        o.at.copyFrom(pos);
        const ps = o.ps;
        if (ps instanceof ParticleSystem) ps.manualEmitCount = 1;
        else ps.emitRate = 600;
        ps.start();
        this.warmShots.push(o);
      }
    }
  }

  /** Warm-up, after `warmAll`: builds the extra trail records a volley uses (see TRAIL_PREFILL) and starts them too. */
  prefillTrails(pos: Vector3): void {
    for (const kind of Object.keys(TRAIL_PREFILL)) {
      const tk = this.trailKind(PROJECTILE_LOOKS[kind as keyof typeof PROJECTILE_LOOKS].trail);
      let have = tk.free.length;
      for (const t of this.warmTrails) if (t.kind === tk) have++;
      for (let i = have; i < TRAIL_PREFILL[kind]!; i++) this.warmTrail(tk, pos);
    }
  }

  private warmTrail(tk: TrailKind, pos: Vector3): void {
    const t = this.takeTrail(tk);
    t.proxy.position.copyFrom(pos);
    t.proxy.computeWorldMatrix(true);
    for (const s of t.systems) {
      if (s instanceof ParticleSystem) s.manualEmitCount = 1;
      else s.emitRate = 600;
      s.start();
    }
    this.warmTrails.push(t);
  }

  /** Warm-up over: stops the warm-up systems and parks them in their pools (their few particles are far below the world). */
  endWarm(): void {
    for (const o of this.warmShots) this.park(o);
    this.warmShots.length = 0;
    for (const t of this.warmTrails) this.parkTrail(t);
    this.warmTrails.length = 0;
    for (const w of this.warmCar) {
      w.ps.emitRate = w.rate;
      w.ps.reset(); // they emitted at the car: nothing of it may show at the grid
    }
    this.warmCar.length = 0;
    this.warmEndAt = -1;
  }

  private takeTrail(tk: TrailKind): Trail {
    const t = tk.free.pop();
    if (t) {
      for (const s of t.systems) this.scene.addParticleSystem(s);
      t.stopped = false;
      return t;
    }
    const proxy = new Mesh("missileTrailEmitter", this.scene);
    proxy.isPickable = false;
    const trail: Trail = {
      kind: tk,
      systems: [this.build(tk.flame.spec, proxy), this.build(tk.smoke.spec, proxy)],
      rates: [tk.flame.spec.emitRate, tk.smoke.spec.emitRate],
      emitter: null,
      proxy,
      stopped: false,
      disposeAt: 0,
      handle: { stop: () => this.stopTrail(trail), boost: () => this.boostTrail(trail) },
    };
    return trail;
  }

  /** The missile's booster lit: a denser trail (it flies faster, so the same rate would thin out). Back to normal at the next take. */
  private boostTrail(t: Trail): void {
    if (t.stopped) return;
    for (let i = 0; i < t.systems.length; i++) t.systems[i]!.emitRate = t.rates[i]! * 1.6;
  }

  private parkTrail(t: Trail): void {
    for (const s of t.systems) {
      s.stop();
      s.emitRate = 0;
      if (s instanceof ParticleSystem) s.manualEmitCount = -1;
      this.scene.removeParticleSystem(s);
    }
    t.emitter = null;
    t.stopped = true;
    t.kind.free.push(t);
  }

  private disposeTrail(t: Trail): void {
    for (const s of t.systems) s.dispose(false);
    t.proxy.dispose();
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
      for (const t of carSystems(fx)) this.rebuild(t);
    }
    // pooled systems are of the old kind: drop them all (the pools refill lazily and by the warm-up below)
    for (const o of this.oneShots) o.ps.dispose(false);
    this.oneShots.length = 0;
    for (const o of this.warmShots) o.ps.dispose(false);
    this.warmShots.length = 0;
    for (const t of this.warmTrails) this.disposeTrail(t);
    this.warmTrails.length = 0;
    for (const k of this.kinds) {
      for (const o of k.free) o.ps.dispose(false);
      k.free.length = 0;
    }
    for (const tk of this.trailKinds) {
      for (const t of tk.free) this.disposeTrail(t);
      tk.free.length = 0;
    }
    for (let i = this.trails.length - 1; i >= 0; i--) {
      const t = this.trails[i]!;
      if (t.stopped) {
        this.disposeTrail(t);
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
    // compile the new kind now (live settings change): started at once, parked a second later by update()
    this.warmAll(AWAY);
    this.warmEndAt = this.time + 1;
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

    // Rain maps (v31 WP5): rooster tails of spray off the rear wheels and a mist cloud behind the car. Both emit nothing until
    // setRain says the road is wet (update drives the rates); started now so their shaders compile in the warm-up.
    let spray: Tracked[] | undefined;
    let mist: Tracked | undefined;
    if (this.rain) {
      const W = TUNING.weather.spray;
      spray = [];
      for (const sx of [-c.trackHalf, c.trackHalf]) {
        const m = mk("spray", sx, 0.12 - car.rideHeight, -c.wheelBaseHalf);
        const ps = this.build(
          {
            name: `${car.name}_spray`,
            texture: this.smoke,
            capacity: 140,
            emitRate: 0,
            life: [W.lifeS * 0.6, W.lifeS],
            size: [W.size * 0.7, W.size],
            power: [2.2, 4.4],
            additive: false,
            gravity: new Vector3(0, -2.2, 0),
            dir1: new Vector3(sx < 0 ? -0.35 : -0.05, W.up * 0.55, -1),
            dir2: new Vector3(sx < 0 ? 0.05 : 0.35, W.up, -0.55),
            box: [new Vector3(-0.1, 0, -0.15), new Vector3(0.1, 0.05, 0.15)],
            colors: [
              [0, [0.82, 0.86, 0.9, 0]],
              [0.12, [0.84, 0.88, 0.92, 0.2]],
              [1, [0.8, 0.84, 0.9, 0]],
            ],
            sizeGradient: [
              [0, 1],
              [1, W.growth],
            ],
            angularSpeed: [-1, 1],
            initialRotation: [0, 6.28],
          },
          m,
        );
        ps.start();
        spray.push({ ps, emitterMesh: m, rate: W.rate / 2 });
      }
      const mm = mk("mist", 0, 0.4 - car.rideHeight, -c.length * 0.5);
      const mps = this.build(
        {
          name: `${car.name}_mist`,
          texture: this.smoke,
          capacity: 90,
          emitRate: 0,
          life: [1.3, 2.2],
          size: [1.4, 2.2],
          power: [0.4, 1.2],
          additive: false,
          gravity: new Vector3(0, 0.05, 0),
          dir1: new Vector3(-0.5, 0.1, -1),
          dir2: new Vector3(0.5, 0.4, -0.6),
          box: [new Vector3(-0.6, 0, -0.1), new Vector3(0.6, 0.3, 0.1)],
          colors: [
            [0, [0.8, 0.84, 0.88, 0]],
            [0.2, [0.8, 0.84, 0.88, W.mistAlpha * 0.5]],
            [1, [0.78, 0.82, 0.87, 0]],
          ],
          sizeGradient: [
            [0, 1],
            [1, 2.6],
          ],
          angularSpeed: [-0.5, 0.5],
          initialRotation: [0, 6.28],
        },
        mm,
      );
      mps.start();
      mist = { ps: mps, emitterMesh: mm, rate: 26 };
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

    // Smoke item trail: big soft puffs from behind the bumper, in world space so they stay where they were dropped
    const SMK = TUNING.weapons.smoke;
    const trailMesh = mk("smokeTrail", 0, 0.7 - car.rideHeight, rearZ - SMK.dropBackM * 0.5);
    const smokeTrail = this.build(
      {
        name: `${car.name}_smokeTrail`,
        texture: this.smoke,
        capacity: 64,
        emitRate: 0,
        life: [SMK.puffTtlS * 0.85, SMK.puffTtlS],
        size: [SMK.puffRadiusM * 0.7, SMK.puffRadiusM * 1.1],
        power: [0.2, 0.9],
        additive: false,
        gravity: new Vector3(0, 0.08, 0),
        dir1: new Vector3(-0.6, 0.05, -0.4),
        dir2: new Vector3(0.6, 0.3, 0.2),
        box: [new Vector3(-2, 0, -0.5), new Vector3(2, 0.8, 0.5)],
        colors: [
          [0, [0.74, 0.75, 0.77, 0]],
          [0.1, [0.74, 0.75, 0.77, 0.85]],
          [0.55, [0.72, 0.73, 0.75, 0.78]],
          [1, [0.7, 0.71, 0.73, 0]],
        ],
        sizeGradient: [
          [0, 0.7],
          [1, 1.25],
        ],
        sizeGradientScaled: true,
        angularSpeed: [-0.5, 0.5],
        initialRotation: [0, 6.28],
      },
      trailMesh,
    );
    smokeTrail.start();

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
      smokeTrail: { ps: smokeTrail, emitterMesh: trailMesh, rate: Math.round(3 / SMK.puffEveryS) },
      exhaustMeshes: [exhaustMesh, ...flames.map((f) => f.emitterMesh)].map((m) => ({
        mesh: m,
        x: m.position.x,
        y: m.position.y,
        z: m.position.z,
      })),
      exhaustAt: [0, 0, 0],
      boostOn: false,
      driftOn: false,
      wasInWater: false,
      sprayAt: -1,
      spray,
      mist,
    });
  }

  /** Rain maps: the road's wetness (0..1), the rain setting and the camera the mist fades by. Once per frame (effects/RainWorld.ts). */
  setRain(wetness: number, quality: RainQuality, viewer: Vector3 | null, viewerCar: Car | null): void {
    this.rainWet = wetness;
    this.rainQuality = quality;
    if (viewer) this.viewer.copyFrom(viewer);
    this.viewerCar = viewerCar;
  }

  /** Call once per render frame. */
  update(dt: number): void {
    this.time += dt;

    for (const fx of this.cars) {
      const car = fx.car;
      // a crushed tail moves the exhaust tips (v35 WP4): the emitters follow the panel under them
      const eo = car.exhaustOffset;
      if (eo && (eo[0] !== fx.exhaustAt[0] || eo[1] !== fx.exhaustAt[1] || eo[2] !== fx.exhaustAt[2])) {
        fx.exhaustAt[0] = eo[0]!;
        fx.exhaustAt[1] = eo[1]!;
        fx.exhaustAt[2] = eo[2]!;
        for (const e of fx.exhaustMeshes) e.mesh.position.set(e.x + eo[0]!, e.y + eo[1]!, e.z + eo[2]!);
      }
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
      if (fx.spray) {
        // wet asphalt (not off-road, not in the air): rooster tails by speed and wetness, mist behind the cars ahead of the camera
        const wetK = offRoad || car.wheelsGrounded < 2 ? 0 : this.rainWet;
        const strength = sprayStrength(wetK, speed / 3.6);
        const rate = sprayRate(strength, this.rainQuality) / fx.spray.length;
        for (const s of fx.spray) s.ps.emitRate = rate;
        if (fx.mist) {
          const dist = Math.hypot(
            car.renderPosition.x - this.viewer.x,
            car.renderPosition.y - this.viewer.y,
            car.renderPosition.z - this.viewer.z,
          );
          const k =
            car === this.viewerCar || this.rainQuality === "off" || this.rainQuality === "low"
              ? 0
              : mistAlpha(strength, dist) / TUNING.weather.spray.mistAlpha;
          fx.mist.ps.emitRate = fx.mist.rate * k;
        }
      }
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
          this.splash(this.tmpV.set(car.renderPosition.x, level, car.renderPosition.z), Math.min(ms / 25, 1.4), 40);
          fx.sprayAt = this.time;
        } else if (inWater && ms > 5 && this.time - fx.sprayAt > 0.12) {
          this.splash(this.tmpV.set(car.renderPosition.x, level, car.renderPosition.z), Math.min(ms / 40, 1), 8);
          fx.sprayAt = this.time;
        }
      }
      fx.wasInWater = inWater;
      fx.steam.ps.emitRate = !car.wrecked && car.waterDepth > D.water.damageDepth ? 18 : 0;
      fx.smokeTrail.ps.emitRate = smokeTrailing(car) ? fx.smokeTrail.rate : 0;
    }

    // pooled explosion light
    if (!this.flashSink && this.lightAge < this.lightLife) {
      const b = blastLight(this.lightAge, this.lightLife, this.lightOut); // (read before ageing: one frame shows the full pop)
      this.light.diffuse.set(b.r, b.g, b.b);
      this.light.specular.set(b.r, b.g, b.b);
      this.light.intensity = this.lightPeak * b.k;
      this.lightAge += dt;
      if (this.lightAge >= this.lightLife) this.light.intensity = 0;
    }

    if (this.warmEndAt >= 0 && this.time >= this.warmEndAt) this.endWarm();

    // one-shot cleanup: finished systems go back to their pools
    for (let i = this.oneShots.length - 1; i >= 0; i--) {
      const o = this.oneShots[i]!;
      // Do not start the emission clock until the effect has compiled: a stopped CPU system never
      // flushes manualEmitCount, and a GPU one would burn its emit window invisibly.
      if (o.stopAt < 0) {
        if (o.ps.isReady()) {
          o.stopAt = this.time + o.emitFor;
          o.disposeAt = o.stopAt + o.life + 0.5;
        } else if (this.time - o.born > 8) {
          o.stopAt = o.disposeAt = this.time; // never became ready: give up
        } else continue;
      }
      if (!o.stopped && this.time >= o.stopAt) {
        o.ps.stop();
        o.stopped = true;
      }
      if (this.time >= o.disposeAt) {
        this.park(o);
        this.oneShots.splice(i, 1);
      }
    }

    // missile trails: stop if the emitter is gone (disposed or its visual parked), park a bit after stopping
    for (let i = this.trails.length - 1; i >= 0; i--) {
      const t = this.trails[i]!;
      if (!t.stopped) {
        const e = t.emitter!;
        if (e.isDisposed() || !e.isEnabled()) this.stopTrail(t);
        else {
          t.proxy.position.copyFrom(e.getAbsolutePosition());
          t.proxy.computeWorldMatrix(true);
        }
      }
      if (t.stopped && this.time >= t.disposeAt) {
        this.parkTrail(t);
        this.trails.splice(i, 1);
      }
    }
  }

  /** An explosion; `scale` 1 = the Seeker's, smaller for darts and hornets (fewer, smaller, slower particles; weaker light). */
  /**
   * `carry`: the velocity of the car the blast struck (null: a hit on the ground / scenery). The cloud and the debris keep part of
   * it for a moment: a world-fixed blast on a car at speed was behind the camera within half a second and never seen (v27).
   */
  explosion(position: Vector3, scale = 1, carry: Carry | null = null): void {
    const p = this.scratchAt(position, 0.4);

    if (this.flashSink) {
      this.flashSink(p, scale);
    } else {
      this.lightAge = 0;
      this.light.position.copyFrom(p);
      const k = blastLightScale(scale);
      this.light.position.y += 2 + 2 * k;
      this.light.range = 40 + 35 * k;
      this.lightLife = blastLightLife(scale);
      this.lightPeak = Particles.LIGHT_PEAK * k;
      this.light.intensity = this.lightPeak;
    }

    this.boom(p, scale, carry, 1);
    if (scale >= SKY_RING_MIN) {
      // the Skyhammer: two more bursts stacked over the first, so the fireball stands up as a column with a dark head
      const y = p.y;
      p.y = y + 2.6 * scale;
      this.boom(p, scale * 0.8, carry, 0.6);
      p.y = y + 4.8 * scale;
      this.boom(p, scale * 0.6, carry, 0.5);
      p.y = y;
    } else {
      // a fast flat ring of dust over the ground (the Skyhammer adds its own bigger one in RaceSession.explosionAt)
      const k = Math.min(1, Math.max(0.3, scale));
      this.dustRing(position, 0.45 * k, Math.round(26 * k * this.quality));
    }
    this.blastHook?.(p, scale, carry);
  }

  /** One burst of every explosion layer at `p`; `density` scales the particle counts. Above scale 1.3 the particles grow with it. */
  private boom(p: Vector3, scale: number, carry: Carry | null, density: number): void {
    const full = scale >= 0.999 && scale <= 1.3;
    const size = 0.35 + 0.65 * scale;
    const power = 0.45 + 0.55 * scale;
    for (const e of this.kExplosion) {
      const o = this.take(e.kind);
      o.at.copyFrom(p);
      const black = e.kind.spec.name === "boomBlack";
      if (black) {
        // one cloud: its size follows the blast (violentScale keeps a floor for Hornet / Darts / mine, the Skyhammer is
        // bigger) through the particle scale (the scaled size gradient ignores minSize); low / touch make it a bit smaller
        const k = Math.min(violentScale(scale), 2) * (0.85 + 0.15 * this.quality);
        o.ps.minScaleX = o.ps.maxScaleX = o.ps.minScaleY = o.ps.maxScaleY = k;
        o.at.y += 0.24 * e.kind.spec.size[0] * k; // centred above the road: a sprite cut by the road would show a hard line
        const box = o.box!;
        if (carry) {
          // carried along (horizontal), then the velocity gradient drags it to a hang
          box.direction1.set(carry.x * CLOUD_CARRY, 0, carry.z * CLOUD_CARRY);
          box.direction2.copyFrom(box.direction1);
          o.ps.minEmitPower = o.ps.maxEmitPower = 1;
        } else {
          box.direction1.setAll(0);
          box.direction2.setAll(0);
          o.ps.minEmitPower = o.ps.maxEmitPower = 0;
        }
        this.fire(o, 1);
        continue;
      }
      // (the counts stop at 1.3 x: a big blast has bigger particles, not a wall of overdraw; low / phones get fewer of them)
      const many = scale > 1.3 ? 1.3 * this.quality : Math.min(1, scale);
      const n = Math.max(3, Math.round(e.count * many * density));
      if (!full) {
        const sp = e.kind.spec;
        o.ps.minSize = sp.size[0] * size;
        o.ps.maxSize = sp.size[1] * size;
        o.ps.minEmitPower = sp.power[0] * power;
        o.ps.maxEmitPower = sp.power[1] * power;
        if (scale > 1.3 && sp.sizeGradient) {
          // a size gradient replaces min / maxSize (it is the size in metres): only the particle scale makes these bigger
          o.ps.minScaleX = o.ps.minScaleY = 1.1 * scale;
          o.ps.maxScaleX = o.ps.maxScaleY = 1.9 * scale;
        }
      }
      this.fire(o, n);
    }
  }

  /** The flare burst behind a car: bright sparks thrown backward (`back` = unit direction away from the car's nose) and a short glow. */
  flareBurst(position: Vector3, back: Vector3): void {
    const sparks = this.take(this.kFlareSparks);
    sparks.at.copyFrom(position);
    sparks.box!.direction1.set(back.x * 1 - 0.5, 0.1, back.z * 1 - 0.5);
    sparks.box!.direction2.set(back.x * 1 + 0.5, 0.9, back.z * 1 + 0.5);
    this.fire(sparks, 60);
    const glow = this.take(this.kFlareGlow);
    glow.at.copyFrom(position);
    glow.box!.direction1.copyFrom(sparks.box!.direction1);
    glow.box!.direction2.copyFrom(sparks.box!.direction2);
    this.fire(glow, 6);
  }

  /**
   * A smoke burst (the Smoke item's tap): a cloud of soft grey puffs filling a sphere of `radius` metres at `position`
   * (the volume of weapons/concealment.ts), fading over TUNING.weapons.smoke.burstTtlS.
   */
  smokeBurst(position: Vector3, radius: number): void {
    const o = this.take(this.kSmokeBurst);
    o.at.copyFrom(position);
    const s = radius / TUNING.weapons.smoke.burstRadiusM;
    const sp = o.kind.spec;
    o.ps.minEmitPower = sp.power[0] * s;
    o.ps.maxEmitPower = sp.power[1] * s;
    if (o.box) {
      const e = 0.6 * radius; // puffs over most of the sphere: one burst walls off the whole road width
      o.box.minEmitBox.set(-e, -0.05 * radius, -e);
      o.box.maxEmitBox.set(e, 0.45 * radius, e); // a tall wall: the puffs reach well over a car's roof
    }
    this.fire(o, Math.max(16, Math.round(130 * Math.min(1, s * s + 0.3))));
  }

  /** A ring of dust thrown outward along the ground at `position` (the Skyhammer's impact); `scale` 1 = the full ring. */
  dustRing(position: Vector3, scale = 1, count = 46): void {
    const o = this.take(this.kDustRing);
    o.at.copyFrom(position);
    o.at.y += 0.3;
    const sp = o.kind.spec;
    o.ps.minEmitPower = sp.power[0] * scale;
    o.ps.maxEmitPower = sp.power[1] * scale;
    this.fire(o, Math.max(4, count));
  }

  /** A short dust puff where a deployable (oil, spikes, barrier, mine) lands; `tint` = the puff colour (linear rgb). */
  deployPuff(position: Vector3, tint: [number, number, number] = DEFAULT_TINT): void {
    const o = this.take(this.puffKind(tint[0], tint[1], tint[2]));
    o.at.copyFrom(position);
    o.at.y += 0.2;
    this.fire(o, 14);
  }

  /** Sparks and a little rubber where a wheel hits a spike strip. */
  punctureBurst(position: Vector3): void {
    const sparks = this.take(this.kPunctureSparks);
    sparks.at.copyFrom(position);
    this.fire(sparks, 16);
    const hiss = this.take(this.kPunctureHiss);
    hiss.at.copyFrom(position);
    this.fire(hiss, 8);
  }

  /**
   * A bumper shield breaking or falling off: grey metal chips thrown outward (`out` = unit direction away from the
   * car, flat), cold sparks and a short cyan flash at the mount.
   */
  shieldBurst(position: Vector3, out: Vector3): void {
    const chips = this.take(this.kShieldChips);
    chips.at.copyFrom(position);
    chips.box!.direction1.set(out.x * 1 - 0.6, 0.2, out.z * 1 - 0.6);
    chips.box!.direction2.set(out.x * 1 + 0.6, 1.1, out.z * 1 + 0.6);
    this.fire(chips, 22);
    const sparks = this.take(this.kShieldSparks);
    sparks.at.copyFrom(position);
    sparks.box!.direction1.copyFrom(chips.box!.direction1);
    sparks.box!.direction2.copyFrom(chips.box!.direction2);
    this.fire(sparks, 18);
    const flash = this.take(this.kShieldFlash);
    flash.at.copyFrom(position);
    flash.box!.direction1.copyFrom(chips.box!.direction1);
    flash.box!.direction2.copyFrom(chips.box!.direction2);
    this.fire(flash, 4);
  }

  private explosionSpecs(): [Spec, number][] {
    return [
      [
        {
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
        },
        6,
      ],
      [
        {
          name: "boomSmoke",
          texture: this.smoke,
          capacity: 120,
          emitRate: 0,
          life: [2.2, 3.8],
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
        },
        60,
      ],
      [
        {
          name: "boomBlack",
          // after boomSmoke on purpose: systems draw in the order a blast takes them, and the grey puffs drawn over the cloud
          // turned it grey (v27 browser check)
          // v27: ONE big round cloud per blast (was 85 overlapping puffs: ~10 layers of sorted alpha over the screen). It swells
          // out fast (the burst), then hangs and lifts a little; the billowy look is in the texture (makeCloudTexture).
          texture: this.smokeDense,
          capacity: 2,
          cpu: true,
          emitRate: 0,
          life: [3.2, 3.8],
          size: [10, 11], // m across at full size, Seeker scale 1 (per blast: the particle scale, see explosion())
          power: [0, 0],
          additive: false,
          gravity: new Vector3(0, 0.35, 0),
          dir1: Vector3.Zero(),
          dir2: Vector3.Zero(),
          colors: [
            [0, [0.11, 0.1, 0.1, 1]],
            [0.7, [0.12, 0.11, 0.11, 0.95]],
            [1, [0.14, 0.14, 0.14, 0]],
          ],
          sizeGradient: [
            [0, 0.3],
            [0.08, 0.85],
            [0.3, 1],
            [1, 1.2],
          ],
          sizeGradientScaled: true,
          velocityGradient: [
            [0, 1],
            [0.3, 0.55],
            [1, 0.04],
          ],
        },
        1,
      ],
      [
        {
          name: "boomFire",
          texture: this.blob,
          capacity: 220,
          emitRate: 0,
          life: [0.45, 1.0],
          size: [3.4, 6.5],
          power: [4, 11],
          additive: true,
          gravity: new Vector3(0, 5, 0), // a brief upward fireball lobe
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
        },
        118,
      ],
      [
        {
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
        },
        80,
      ],
    ];
  }

  /** A rocket trail on `emitter`; `scale` 1 = the Seeker's, less for darts and hornets (thinner, fewer particles). */
  missileTrail(emitter: AbstractMesh, scale = 1): { stop(): void; boost(): void } {
    const t = this.takeTrail(this.trailKind(scale));
    t.emitter = emitter;
    // the emitter may have just been placed (a pooled visual): bring its world matrix up to date before reading it
    emitter.computeWorldMatrix(true);
    t.proxy.position.copyFrom(emitter.getAbsolutePosition());
    t.proxy.computeWorldMatrix(true);
    for (let i = 0; i < t.systems.length; i++) {
      const s = t.systems[i]!;
      s.emitRate = t.rates[i]!;
      s.start();
    }
    this.trails.push(t);
    return t.handle;
  }

  pickupBurst(position: Vector3): void {
    const o = this.take(this.kPickup);
    o.at.copyFrom(position);
    this.fire(o, 45);
  }

  /** A repair kit taken: green sparks rising off the car, with a few white glints. */
  repairBurst(position: Vector3): void {
    const o = this.take(this.kRepair);
    o.at.copyFrom(position);
    this.fire(o, 60);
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
    const r = Math.max(0.5, radius);
    const shards = this.take(this.kIceShards);
    shards.at.copyFrom(position);
    shards.at.y += 0.15;
    shards.ps.maxEmitPower = 7 + r;
    shards.box!.minEmitBox.set(-r * 0.6, 0, -r * 0.6);
    shards.box!.maxEmitBox.set(r * 0.6, 0.1, r * 0.6);
    this.fire(shards, Math.round(24 + 6 * r));
    const mist = this.take(this.kIceMist);
    mist.at.copyFrom(shards.at);
    mist.box!.minEmitBox.set(-r * 0.7, 0, -r * 0.7);
    mist.box!.maxEmitBox.set(r * 0.7, 0.2, r * 0.7);
    this.fire(mist, Math.round(10 + 3 * r));
  }

  /** Water spray at the surface point `position` (`power` ~ 1 for a car at 90 km/h). */
  splash(position: Vector3, power: number, count: number): void {
    const o = this.take(this.kSplash);
    o.at.copyFrom(position);
    o.ps.minEmitPower = 2 + 3 * power;
    o.ps.maxEmitPower = 4 + 6 * power;
    this.fire(o, count);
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
    const o = this.take(this.kImpact);
    o.at.copyFrom(position);
    const len2 = normal.lengthSquared();
    let nx = 0;
    let ny = 1;
    let nz = 0;
    if (len2 > 1e-6) {
      const len = Math.sqrt(normal.x * normal.x + normal.y * normal.y + normal.z * normal.z);
      nx = normal.x / len;
      ny = normal.y / len;
      nz = normal.z / len;
    }
    o.box!.direction1.set(nx - 0.5, ny - 0.2, nz - 0.5);
    o.box!.direction2.set(nx + 0.5, ny + 0.7, nz + 0.5);
    this.fire(o, 28);
  }

  /**
   * v35 car damage (effects/PartDebris.ts): impact sparks on a car, from the pool the other sparks use. Only from a spare system: a
   * burst never builds one during a race (false = none free, nothing drawn).
   */
  carSparks(position: Vector3, normal: Vector3): boolean {
    if (this.kImpact.free.length === 0) return false;
    this.sparks(position, normal);
    return true;
  }

  /** v35: a handful of grey chips (paint flakes, glass shards) thrown out along `out` (unit, flat) from the shield-chip pool; false when none is spare. */
  chipBurst(position: Vector3, out: Vector3, count: number): boolean {
    if (this.kShieldChips.free.length === 0) return false;
    const chips = this.take(this.kShieldChips);
    chips.at.copyFrom(position);
    chips.box!.direction1.set(out.x * 1 - 0.6, 0.2, out.z * 1 - 0.6);
    chips.box!.direction2.set(out.x * 1 + 0.6, 1.1, out.z * 1 + 0.6);
    this.fire(chips, count);
    return true;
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

  /** The live black clouds for the haze (Atmosphere): centre, the sprite's half width and its opacity; newest first. */
  private fillAtmosphereClouds(pos: number[], alpha: number[]): number {
    let n = 0;
    for (let i = this.oneShots.length - 1; i >= 0 && n < MAX_CLOUDS; i--) {
      const o = this.oneShots[i]!;
      if (o.kind.spec.name !== "boomBlack" || !(o.ps instanceof ParticleSystem)) continue;
      const pt = o.ps.particles[0];
      if (!pt || pt.color.a < 0.02) continue;
      pos[n * 4] = pt.position.x;
      pos[n * 4 + 1] = pt.position.y;
      pos[n * 4 + 2] = pt.position.z;
      pos[n * 4 + 3] = 0.5 * pt.size * pt.scale.x;
      alpha[n] = pt.color.a;
      n++;
    }
    return n;
  }

  dispose(): void {
    setAtmosphereClouds(this.scene, null);
    this.scene.onBeforeRenderObservable.remove(this.multiRenderObserver);
    this.multiRenderObserver = null;
    for (const fx of this.cars) {
      fx.exhaust.ps.dispose(false);
      fx.exhaust.emitterMesh.dispose();
      for (const t of [
        ...fx.flames,
        ...fx.drift,
        ...fx.dust,
        ...fx.fire,
        ...(fx.spray ?? []),
        ...(fx.mist ? [fx.mist] : []),
        fx.hoodSmoke,
        fx.steam,
        fx.smokeTrail,
      ]) {
        t.ps.dispose(false);
        t.emitterMesh.dispose();
      }
    }
    this.cars.length = 0;
    for (const o of this.oneShots) o.ps.dispose(false);
    this.oneShots.length = 0;
    for (const o of this.warmShots) o.ps.dispose(false);
    this.warmShots.length = 0;
    for (const k of this.kinds) {
      for (const o of k.free) o.ps.dispose(false);
      k.free.length = 0;
    }
    for (const t of this.trails) this.disposeTrail(t);
    this.trails.length = 0;
    for (const t of this.warmTrails) this.disposeTrail(t);
    this.warmTrails.length = 0;
    for (const tk of this.trailKinds) {
      for (const t of tk.free) this.disposeTrail(t);
      tk.free.length = 0;
    }
    this.light.dispose();
    this.blob.dispose();
    this.smoke.dispose();
    this.smokeDense.dispose();
    this.spark.dispose();
  }

  // ------------------------------------------------------------------ internals

  private stopTrail(t: Trail): void {
    if (t.stopped) return;
    t.stopped = true;
    for (const s of t.systems) s.stop();
    t.disposeAt = this.time + (t.kind.scale >= 2 ? 3.8 : 1.4); // longest particle life is ~1.2 s (the Skyhammer column: 3.6 s)
  }

  /** Builds a system (GPU if enabled/supported, else CPU) from a spec. Not started. */
  private build(spec: Spec, emitter: AbstractMesh | Vector3): IParticleSystem {
    let ps: IParticleSystem;
    if (this.useGpu && !spec.cpu) {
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
      // the emitter keeps these vectors by reference: give it its own copies (pooled systems set them per use)
      const [minBox, maxBox] = spec.box ?? [Vector3.Zero(), Vector3.Zero()];
      ps.createBoxEmitter(spec.dir1.clone(), spec.dir2.clone(), minBox.clone(), maxBox.clone());
    }

    for (const [t, c] of spec.colors) ps.addColorGradient(t, new Color4(c[0], c[1], c[2], c[3]));
    if (spec.sizeGradient)
      for (const [t, f] of spec.sizeGradient)
        if (spec.sizeGradientScaled)
          ps.addSizeGradient(t, (f * (spec.size[0] + spec.size[1])) / 2); // GPU systems take one factor
        else ps.addSizeGradient(t, f);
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

  /**
   * The black cloud (v27): a round billowy mass of overlapping lumps in one sprite, lit from above (lighter lumps on the
   * upper side, the particle colour multiplies it), with an opaque body and a soft lumpy outline.
   */
  private makeCloudTexture(): Texture {
    const s = 256;
    const tex = new DynamicTexture("pSmokeCloud", { width: s, height: s }, this.scene, false);
    const ctx = tex.getContext() as CanvasRenderingContext2D;
    ctx.clearRect(0, 0, s, s);
    const lump = (cx: number, cy: number, r: number, grey: number, a: number, hold: number): void => {
      const g = ctx.createRadialGradient(cx, cy - r * 0.25, 0, cx, cy, r);
      const hi = Math.round(255 * grey);
      const lo = Math.round(255 * grey * 0.6);
      g.addColorStop(0, `rgba(${hi},${hi},${hi},${a})`);
      g.addColorStop(hold * 0.7, `rgba(${lo},${lo},${lo},${a * 0.8})`);
      g.addColorStop(Math.min(0.95, hold * 0.7 + 0.25), `rgba(${lo},${lo},${lo},${a * 0.3})`);
      g.addColorStop(1, `rgba(${lo},${lo},${lo},0)`);
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();
    };
    const c = s / 2;
    const rnd = (lo: number, hi: number): number => lo + Math.random() * (hi - lo);
    // everything stays inside the sprite (distance + radius <= 0.48 s): a lump cut by the quad's edge shows a straight line
    const lumps: [number, number, number, number, number][] = []; // x, y, r, alpha, hold
    // outer wisps first (under the rest): a thin, ragged fringe so the outline is not a ring of equal bumps
    for (let i = 0; i < 12; i++) {
      const ang = rnd(0, Math.PI * 2);
      const r = s * rnd(0.05, 0.1);
      const d = Math.min(s * rnd(0.26, 0.38), s * 0.48 - r);
      lumps.push([c + Math.cos(ang) * d, c + Math.sin(ang) * d, r, rnd(0.25, 0.45), 0.3]);
    }
    // the rim: uneven lumps at uneven distances
    for (let i = 0; i < 13; i++) {
      const ang = (i / 13) * Math.PI * 2 + rnd(-0.35, 0.35);
      const r = s * rnd(0.08, 0.16);
      const d = Math.min(s * rnd(0.12, 0.27), s * 0.48 - r);
      lumps.push([c + Math.cos(ang) * d, c + Math.sin(ang) * d, r, rnd(0.9, 1), 0.5]);
    }
    // the body's inner billows
    for (let i = 0; i < 8; i++) {
      const ang = rnd(0, Math.PI * 2);
      const d = s * rnd(0, 0.13);
      lumps.push([c + Math.cos(ang) * d, c + Math.sin(ang) * d, s * rnd(0.1, 0.16), 1, 0.55]);
    }
    const draw = ([x, y, r, al, hold]: [number, number, number, number, number]): void =>
      lump(x, y, r, 0.4 + 0.6 * (1 - y / s), al, hold);
    for (const l of lumps.slice(0, 12)) draw(l); // the fringe, under everything
    lump(c, c + s * 0.02, s * 0.3, 0.4, 1, 0.75); // the dense core
    for (const l of lumps.slice(12).sort((p, q) => q[1] - p[1])) draw(l); // bottom to top: the lit upper lumps overlap
    // a round, soft silhouette: the lumps only shade the inside, the outline is one smooth falloff (no crisp bumps)
    ctx.globalCompositeOperation = "destination-in";
    const mask = ctx.createRadialGradient(c, c, 0, c, c, s * 0.5);
    mask.addColorStop(0, "rgba(0,0,0,1)");
    mask.addColorStop(0.5, "rgba(0,0,0,1)");
    mask.addColorStop(0.72, "rgba(0,0,0,0.75)");
    mask.addColorStop(0.88, "rgba(0,0,0,0.25)");
    mask.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = mask;
    ctx.fillRect(0, 0, s, s);
    ctx.globalCompositeOperation = "source-over";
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
