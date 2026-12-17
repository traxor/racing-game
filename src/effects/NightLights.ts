// NightLights (WP6b, package C): the few real dynamic lights of a night map, browser only (one per RaceSession; a
// headless session and every day map never builds it).
//   * Budget: NIGHT_LIGHT_SLOTS dynamic lights besides the moon and the fill (WebGPU: 12 uniform buffers per stage, see
//     GraphicsConfig.ts). `nightCarLights` of them are headlight spots, the rest an effect pool of point lights that
//     reuses Particles' explosionLight. All are created once, never shadowed, always enabled, intensity 0 when idle:
//     adding or removing a light at runtime recompiles every material.
//   * Effect pool: explosions, gatling muzzle flickers, projectile launch flashes and the exhaust glow of the missiles
//     nearest to the camera. A flash has a priority; a busy light is recycled only by an equal or higher priority.
//   * Headlights: a spot per car nearest to the camera (the view car first), crossfaded when the assignment changes.
//     Every car also gets a fake light pool on the road in front of it (additive ground quad), weaker where a real
//     spot already lights the road.
//   * `maxSimultaneousLights` of every material in the scene is raised to the real light count (default 4).
//   * Tunnel mode (WP4, `opts.tunnel`): a DAY map with tunnels builds the same pool, but its own lights are only ENABLED
//     while the caller says so (`setActive`: the view car is within ~80 m of a tunnel). A disabled light costs nothing in
//     any shader (the material light lists skip it), so the open road and the other day maps pay nothing; toggling
//     switches between two compiled shader variants (RaceSession's warm-up compiles both). Inactive: no sink on
//     Particles' explosion light, no spots, no pools, update() returns at once.
// Render only: the sim never reads any of this. update() allocates nothing per frame.
import { Constants } from "@babylonjs/core/Engines/constants";
import { Light } from "@babylonjs/core/Lights/light";
import { PointLight } from "@babylonjs/core/Lights/pointLight";
import { SpotLight } from "@babylonjs/core/Lights/spotLight";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { Material } from "@babylonjs/core/Materials/material";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { DynamicTexture } from "@babylonjs/core/Materials/Textures/dynamicTexture";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import type { Observer } from "@babylonjs/core/Misc/observable";
import type { Scene } from "@babylonjs/core/scene";
import { NIGHT_LIGHT_SLOTS } from "../app/GraphicsConfig";
import type { GraphicsConfig } from "../app/GraphicsConfig";
import type { Car } from "../vehicle/Car";
import { headlightBeam } from "../vehicle/surfaceWear";
import { projectileLook } from "../weapons/MissileVisual";
import type { Particles } from "./Particles";
import { blastLight, blastLightLife, blastLightScale } from "./blastFlash";
import type { BlastLight } from "./blastFlash";
import { gunFlashActive } from "./gunFxMath";

/** Tuning of the night lights (render only, so it lives here, not in config/tuning.ts). */
const NL = {
  spotRange: 45,
  spotAngle: (70 * Math.PI) / 180,
  spotExponent: 1.6,
  /** Tunnel mode: Babylon cuts a spot off hard at its cone angle (the lit value there is cos(angle/2)^exponent), which showed as
   *  an arch-shaped edge on the tube walls and cliffs. A wide cone with a high exponent leaves ~2% at the edge: no visible edge. */
  tunnelSpotAngle: (84 * Math.PI) / 180,
  tunnelSpotExponent: 16,
  spotColor: [1, 0.92, 0.76] as const,
  /** Spot intensity of the view car / of the other cars. */
  spotViewIntensity: 7,
  spotOtherIntensity: 5,
  /** Headlight height above the road, tilt (y added to the forward vector) and distance from the car centre as a share of its length. */
  spotHeight: 0.62,
  spotTilt: -0.1,
  spotAhead: 0.5,
  /** Seconds to fade a headlight in or out when its car enters or leaves the nearest set. */
  fade: 0.2,
  /** A car further from the camera than this gets no spot. */
  spotMaxDist: 110,
  poolWidth: 6,
  poolLength: 12,
  /** Fake pool strength (mesh visibility) without a real spot / with one, and the camera distance where it fades out. */
  poolAlone: 0.6,
  poolWithSpot: 0.4,
  poolFadeStart: 50,
  poolFadeEnd: 120,
  effectAttack: 0.03,
  /** Peak intensity of an explosion's flash at the Seeker's scale. */
  blastPeak: 11,
  /** Projectile glow: at most this many nearest projectiles get one, within this camera distance. */
  exhaustMax: 2,
  exhaustDist: 120,
  muzzleEvery: 0.07,
  muzzleDist: 90,
} as const;

/** Seconds a round lights its surroundings (a flicker, not a lamp). */
const MUZZLE_LIGHT_S = 0.05;
/** Priorities of a flash: a busy light is only taken by an equal or higher one. */
const PRIO_HOLD = 0;
const PRIO_MUZZLE = 1;
const PRIO_LAUNCH = 2;
const PRIO_BOOM = 3;

const MAX_PROJ = 16;

interface EffectSlot {
  light: PointLight;
  age: number;
  life: number;
  peak: number;
  prio: number;
  /** An explosion: the flash curve of blastFlash.ts (white pop, orange glow) instead of the plain fade. */
  blast: boolean;
  /** Non-negative: a held light (exhaust) of this owner, refreshed every frame. */
  owner: number;
}

interface SpotSlot {
  light: SpotLight;
  car: number;
  level: number;
}

export class NightLights {
  private readonly scene: Scene;
  private readonly particles: Particles | null;
  private readonly heightAt: (x: number, z: number, nearY?: number) => number;
  private readonly racers: readonly Car[];

  private readonly effects: EffectSlot[] = [];
  private readonly spots: SpotSlot[] = [];
  private readonly ownLights: Light[] = [];
  private readonly pools: Mesh[] = [];
  private poolMat: StandardMaterial | null = null;
  private poolTex: DynamicTexture | null = null;
  private readonly total: number;
  private disposed = false;
  private readonly tunnelMode: boolean;
  private active = true;
  private readonly sink = (p: Vector3, scale: number): void => this.explosion(p, scale);

  private readonly materialObserver: Observer<Material>;
  private readonly pendingMaterials: Material[] = [];

  // per-frame scratch (no allocation in update)
  private readonly d2: Float64Array;
  private readonly want: Uint8Array;
  private readonly assigned: Uint8Array;
  private readonly spotLevel: Float32Array;
  private readonly muzzleCd: Float32Array;
  /** v35 WP4: what the car's headlamps leave of its beam (scratch for `beamOf`). */
  private readonly beam = { k: 1, side: 0 };
  private readonly tmpA = new Vector3();
  private readonly tmpTip = new Vector3();
  private readonly tmpDir = new Vector3();
  private readonly tmpRight = new Vector3();
  private readonly tmpUp = new Vector3();
  private readonly projPos = new Float32Array(MAX_PROJ * 3);
  private readonly projKind: string[] = new Array<string>(MAX_PROJ).fill("");
  private projCount = 0;
  private readonly blastOut: BlastLight = { k: 0, r: 1, g: 1, b: 1 };
  private readonly projSeen = new WeakSet<object>();
  private readonly projPicked = new Uint8Array(MAX_PROJ);
  private readonly projD2 = new Float64Array(MAX_PROJ);

  constructor(
    scene: Scene,
    graphics: GraphicsConfig,
    particles: Particles | null,
    racers: readonly Car[],
    heightAt: (x: number, z: number, nearY?: number) => number,
    opts: { tunnel?: boolean; active?: boolean } = {},
  ) {
    this.tunnelMode = opts.tunnel === true;
    this.scene = scene;
    this.particles = particles;
    this.racers = racers;
    this.heightAt = heightAt;
    const n = racers.length;
    this.d2 = new Float64Array(n);
    this.want = new Uint8Array(n);
    this.assigned = new Uint8Array(n);
    this.spotLevel = new Float32Array(n);
    this.muzzleCd = new Float32Array(n);

    const carSpots = Math.max(0, Math.min(4, Math.round(graphics.nightCarLights)));
    // low (no car spots): light map + emissive only, the single day explosion light stays
    const effectCount = carSpots === 0 ? 1 : Math.min(4, Math.max(1, NIGHT_LIGHT_SLOTS - carSpots));

    // effect pool: Particles' explosionLight first, then new point lights
    const first = particles?.setFlashSink(this.sink) ?? null;
    for (let i = 0; i < effectCount; i++) {
      let light = i === 0 ? first : null;
      if (!light) {
        light = new PointLight(`nightFx${i}`, new Vector3(0, -100, 0), scene);
        this.ownLights.push(light);
      }
      light.falloffType = Light.FALLOFF_STANDARD;
      light.shadowEnabled = false;
      light.intensity = 0;
      this.effects.push({ light, age: 99, life: 1, peak: 0, prio: 0, blast: false, owner: -1 });
    }
    // headlights
    for (let i = 0; i < carSpots; i++) {
      const light = new SpotLight(
        `nightSpot${i}`,
        new Vector3(0, -100, 0),
        new Vector3(0, 0, 1),
        this.tunnelMode ? NL.tunnelSpotAngle : NL.spotAngle,
        this.tunnelMode ? NL.tunnelSpotExponent : NL.spotExponent,
        scene,
      );
      light.diffuse = new Color3(...NL.spotColor);
      light.specular = new Color3(...NL.spotColor);
      light.falloffType = Light.FALLOFF_STANDARD;
      light.range = NL.spotRange;
      light.shadowEnabled = false;
      light.intensity = 0;
      this.ownLights.push(light);
      this.spots.push({ light, car: -1, level: 0 });
    }
    if (n > 0) this.buildPools(n);

    // every material may use all the lights (the default is 4); materials created later (scenery rebuilds) are
    // queued by the observer and fixed in update(), because a subclass field initialiser runs after the observer fires
    this.total = scene.lights.length;
    for (const m of scene.materials) this.raiseLights(m);
    this.materialObserver = scene.onNewMaterialAddedObservable.add((m) => {
      this.pendingMaterials.push(m);
    });
    if (this.tunnelMode && opts.active === false) this.setActive(false);
  }

  /** Tunnel mode: switches the lights on / off (see the header). A no-op in night mode, where the lights always run. */
  setActive(on: boolean): void {
    if (!this.tunnelMode || this.disposed || this.active === on) return;
    this.active = on;
    // The lights stay enabled: Light.setEnabled re-syncs every mesh's light list and marks all of them light-dirty
    // (~9600 marks, a ~50 ms frame at each tunnel approach on Thames Reach). Off = intensity 0 and the pools hidden
    // (below), so the shader variant never changes (measured: no fps cost for the idle lights).
    if (on) this.particles?.setFlashSink(this.sink);
    else {
      this.particles?.setFlashSink(null);
      for (const e of this.effects) {
        e.light.intensity = 0;
        e.age = 99;
        e.owner = -1;
      }
      for (const sp of this.spots) {
        sp.light.intensity = 0;
        sp.car = -1;
        sp.level = 0;
      }
      for (const m of this.pools) m.isVisible = false;
      this.projCount = 0;
    }
  }

  get isActive(): boolean {
    return this.active;
  }

  /**
   * Raises the light limit of the materials created since the last call. update() does it every frame; the shader
   * warm-up calls it first, or every material built after this (track, scenery, city, car probe stand-ins) compiles
   * with 4 lights at load and again with all of them in the first race frames (Skyline: ~20 PBR compiles mid-race).
   */
  flushMaterials(): void {
    const pend = this.pendingMaterials;
    if (pend.length === 0) return;
    for (const m of pend) this.raiseLights(m);
    pend.length = 0;
  }

  private raiseLights(m: Material): void {
    const mm = m as Material & { maxSimultaneousLights?: number };
    if (typeof mm.maxSimultaneousLights === "number" && mm.maxSimultaneousLights < this.total)
      mm.maxSimultaneousLights = this.total;
  }

  /** One soft ellipse texture and one ground quad per car, sharing a single additive material. */
  private buildPools(count: number): void {
    const tex = new DynamicTexture("nightPoolTex", { width: 128, height: 256 }, this.scene, true);
    const ctx = tex.getContext() as CanvasRenderingContext2D;
    ctx.clearRect(0, 0, 128, 256);
    ctx.save();
    ctx.translate(64, 128);
    ctx.scale(1, 2);
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 64);
    g.addColorStop(0, "rgba(255,255,255,0.5)");
    g.addColorStop(0.25, "rgba(255,255,255,0.34)");
    g.addColorStop(0.5, "rgba(255,255,255,0.15)");
    g.addColorStop(0.75, "rgba(255,255,255,0.04)");
    g.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = g;
    ctx.fillRect(-64, -64, 128, 128);
    ctx.restore();
    tex.hasAlpha = true;
    tex.wrapU = tex.wrapV = DynamicTexture.CLAMP_ADDRESSMODE;
    tex.update();
    this.poolTex = tex;

    const mat = new StandardMaterial("nightPoolMat", this.scene);
    mat.diffuseColor = Color3.Black();
    mat.specularColor = Color3.Black();
    mat.emissiveColor = new Color3(1, 0.88, 0.62);
    mat.diffuseTexture = tex;
    mat.useAlphaFromDiffuseTexture = true;
    mat.disableLighting = true;
    mat.disableDepthWrite = true;
    mat.alphaMode = Constants.ALPHA_ADD;
    mat.zOffset = -2;
    mat.backFaceCulling = false;
    this.poolMat = mat;
    for (let i = 0; i < count; i++) {
      const m = MeshBuilder.CreateGround(`nightPool${i}`, { width: NL.poolWidth, height: NL.poolLength }, this.scene);
      m.material = mat;
      m.isPickable = false;
      m.isVisible = false;
      m.alwaysSelectAsActiveMesh = true;
      m.rotationQuaternion = null;
      this.pools.push(m);
    }
  }

  // ------------------------------------------------------------------ effect pool

  /** A short point-light flash. `prio`: the busy light of a lower priority is recycled (the oldest first). */
  flash(
    x: number,
    y: number,
    z: number,
    r: number,
    g: number,
    b: number,
    intensity: number,
    range: number,
    life: number,
    prio = PRIO_LAUNCH,
  ): void {
    const s = this.acquire(prio, -1);
    if (!s) return;
    s.light.position.set(x, y, z);
    s.light.diffuse.set(r, g, b);
    s.light.specular.set(r, g, b);
    s.light.range = range;
    s.peak = intensity;
    s.life = life;
    s.age = 0;
    s.prio = prio;
    s.blast = prio === PRIO_BOOM;
    s.owner = -1;
  }

  /** An explosion (called by Particles.explosion at night): the street and the walls around it light up. */
  private explosion(p: Vector3, scale: number): void {
    const k = blastLightScale(scale);
    // well above the ground, so the light also reaches the road and the walls further out, not only the spot under it
    this.flash(p.x, p.y + 2 + 2 * k, p.z, 1, 0.92, 0.75, NL.blastPeak * k, 45 + 50 * k, blastLightLife(scale), PRIO_BOOM);
  }

  private acquire(prio: number, owner: number): EffectSlot | null {
    const fx = this.effects;
    if (owner >= 0) for (const s of fx) if (s.owner === owner && s.age < s.life) return s;
    let best: EffectSlot | null = null;
    for (const s of fx) {
      if (s.age >= s.life) return s;
      if (s.prio > prio) continue;
      if (!best || s.prio < best.prio || (s.prio === best.prio && s.age > best.age)) best = s;
    }
    return best;
  }

  /** Keeps a weak light on a moving source (a held light is refreshed every frame and dies out when it is not). */
  private hold(
    owner: number,
    x: number,
    y: number,
    z: number,
    r: number,
    g: number,
    b: number,
    intensity: number,
    range: number,
  ): void {
    const s = this.acquire(PRIO_HOLD, owner);
    if (!s) return;
    if (s.owner !== owner) {
      s.owner = owner;
      s.prio = PRIO_HOLD;
    }
    s.light.position.set(x, y, z);
    s.light.diffuse.set(r, g, b);
    s.light.specular.set(r, g, b);
    s.light.range = range;
    s.peak = intensity;
    s.blast = false;
    s.life = 0.12;
    s.age = NL.effectAttack;
  }

  private stepEffects(dt: number): void {
    for (const s of this.effects) {
      if (s.age >= s.life) {
        if (s.light.intensity !== 0) s.light.intensity = 0;
        s.owner = -1;
        continue;
      }
      s.age += dt;
      if (s.age >= s.life) {
        s.light.intensity = 0;
        s.owner = -1;
        continue;
      }
      if (s.blast) {
        const b = blastLight(s.age - dt, s.life, this.blastOut); // (the first frame shows the full pop)
        s.light.diffuse.set(b.r, b.g, b.b);
        s.light.specular.set(b.r, b.g, b.b);
        s.light.intensity = s.peak * b.k;
        continue;
      }
      const a =
        s.age < NL.effectAttack
          ? s.age / NL.effectAttack
          : (() => {
              const k = 1 - (s.age - NL.effectAttack) / Math.max(1e-3, s.life - NL.effectAttack);
              return k * k;
            })();
      s.light.intensity = s.peak * a;
    }
  }

  // ------------------------------------------------------------------ projectiles

  /** Registers a projectile in flight for this frame (call for every one before update()): its first sight gives a
   *  launch flash, the nearest few get a held exhaust glow. */
  addProjectile(key: object, x: number, y: number, z: number, kind: string): void {
    if (kind === "grapple" || kind === "chainshot") return; // no rocket motor: no launch flash, no exhaust glow (v27)
    const i = this.projCount;
    if (i >= MAX_PROJ) return;
    this.projCount++;
    this.projPos[i * 3] = x;
    this.projPos[i * 3 + 1] = y;
    this.projPos[i * 3 + 2] = z;
    this.projKind[i] = kind;
    if (!this.projSeen.has(key)) {
      this.projSeen.add(key);
      if (this.effects.length > 1) {
        const look = projectileLook(kind);
        this.flash(
          x,
          y,
          z,
          look.glow[0],
          look.glow[1],
          look.glow[2],
          6 * Math.max(0.5, look.scale),
          18,
          0.2,
          PRIO_LAUNCH,
        );
      }
    }
  }

  // ------------------------------------------------------------------ per frame

  /** After the cars' render poses are applied (and before scene.render()): moves and fades every light. */
  update(dt: number, viewCar: Car | null): void {
    if (this.disposed) return;
    this.flushMaterials();
    if (!this.active) {
      this.projCount = 0;
      return;
    }
    const cam = this.scene.activeCamera?.position;
    if (!cam) {
      this.projCount = 0;
      return;
    }
    this.stepEffects(dt);
    this.updateProjectiles(cam);
    this.updateMuzzles(dt, cam);
    this.updateSpots(dt, cam, viewCar);
    this.updatePools();
    this.projCount = 0;
  }

  private updateProjectiles(cam: Vector3): void {
    const n = this.projCount;
    if (n === 0 || this.effects.length < 2) return;
    const pp = this.projPos;
    const picked = this.projPicked;
    const d2 = this.projD2;
    for (let i = 0; i < n; i++) {
      const dx = pp[i * 3]! - cam.x;
      const dy = pp[i * 3 + 1]! - cam.y;
      const dz = pp[i * 3 + 2]! - cam.z;
      d2[i] = dx * dx + dy * dy + dz * dz;
      picked[i] = 0;
    }
    const max = Math.min(NL.exhaustMax, this.effects.length - 1);
    for (let k = 0; k < max; k++) {
      let best = -1;
      for (let i = 0; i < n; i++)
        if (!picked[i] && d2[i]! < NL.exhaustDist * NL.exhaustDist && (best < 0 || d2[i]! < d2[best]!)) best = i;
      if (best < 0) break;
      picked[best] = 1;
      const look = projectileLook(this.projKind[best]!);
      this.hold(
        k,
        pp[best * 3]!,
        pp[best * 3 + 1]!,
        pp[best * 3 + 2]!,
        look.glow[0],
        look.glow[1],
        look.glow[2],
        1.7 * Math.max(0.45, look.scale),
        15,
      );
    }
  }

  /** The gatling's muzzle flicker (the session lights `gun.flash` for every round), rate limited per gun. */
  private updateMuzzles(dt: number, cam: Vector3): void {
    if (this.effects.length < 2) return;
    const cars = this.racers;
    for (let i = 0; i < cars.length; i++) {
      const cd = this.muzzleCd[i]! - dt;
      this.muzzleCd[i] = cd;
      const car = cars[i]!;
      if (cd > 0 || !gunFlashActive(car.loadout.roof?.id, car.wrecked, car.gun.flash)) continue;
      const m = car.mountWorld("roof", this.tmpA);
      const dx = m.x - cam.x;
      const dz = m.z - cam.z;
      if (dx * dx + dz * dz > NL.muzzleDist * NL.muzzleDist) continue;
      this.muzzleCd[i] = NL.muzzleEvery;
      // at the barrel tips and a little up, so the light falls on the road and the hood, not as a hot spot on the roof
      const tip = car.gunMuzzleWorld(this.tmpTip, this.tmpDir, this.tmpRight, this.tmpUp) ? this.tmpTip : m;
      const ahead = tip === m ? 0 : 0.9;
      this.flash(
        tip.x + this.tmpDir.x * ahead,
        tip.y + 0.5,
        tip.z + this.tmpDir.z * ahead,
        1,
        0.8,
        0.45,
        2.2,
        16,
        MUZZLE_LIGHT_S,
        PRIO_MUZZLE,
      );
    }
  }

  /**
   * The beam a car's lamps give (v35 WP4, vehicle/surfaceWear.ts headlightBeam): the spot and the fake pool are one light per car
   * between the two lamps, so a lamp that is cracked or out lowers their INTENSITY (the light count never changes: that would
   * recompile every material) and with one lamp out the light moves to the lamp that works (`side`, in 0.28 car widths).
   */
  private beamOf(car: Car): { k: number; side: number } {
    const l = car.lampStates;
    if (!l) {
      this.beam.k = 1;
      this.beam.side = 0;
      return this.beam;
    }
    return headlightBeam(l[0]!, l[1]!, this.beam);
  }

  private updateSpots(dt: number, cam: Vector3, viewCar: Car | null): void {
    const cars = this.racers;
    const n = cars.length;
    const want = this.want;
    const assigned = this.assigned;
    const d2 = this.d2;
    const lvl = this.spotLevel;
    const maxD2 = NL.spotMaxDist * NL.spotMaxDist;
    for (let i = 0; i < n; i++) {
      const c = cars[i]!;
      const p = c.renderPosition;
      const dx = p.x - cam.x;
      const dy = p.y - cam.y;
      const dz = p.z - cam.z;
      d2[i] = c.wrecked ? Infinity : dx * dx + dy * dy + dz * dz;
      want[i] = 0;
      assigned[i] = 0;
      lvl[i] = 0;
    }
    // the cars that get a spot: the view car first, then the nearest
    let left = this.spots.length;
    if (viewCar && left > 0) {
      const vi = cars.indexOf(viewCar);
      if (vi >= 0 && d2[vi]! < Infinity) {
        want[vi] = 1;
        left--;
      }
    }
    while (left > 0) {
      let best = -1;
      for (let i = 0; i < n; i++) if (!want[i] && d2[i]! < maxD2 && (best < 0 || d2[i]! < d2[best]!)) best = i;
      if (best < 0) break;
      want[best] = 1;
      left--;
    }
    // slots: keep the cars they have, fade the others out, hand the free ones to the newcomers
    const step = dt / NL.fade;
    for (const s of this.spots) {
      if (s.car < 0) continue;
      if (want[s.car]) {
        s.level = Math.min(1, s.level + step);
        assigned[s.car] = 1;
      } else {
        s.level = Math.max(0, s.level - step);
        if (s.level <= 0) s.car = -1;
      }
    }
    for (let i = 0; i < n; i++) {
      if (!want[i] || assigned[i]) continue;
      for (const s of this.spots) {
        if (s.car >= 0) continue;
        s.car = i;
        s.level = 0;
        assigned[i] = 1;
        break;
      }
    }
    for (const s of this.spots) {
      if (s.car < 0) {
        if (s.light.intensity !== 0) s.light.intensity = 0;
        continue;
      }
      const car = cars[s.car]!;
      lvl[s.car] = s.level;
      const f = car.renderForward;
      const p = car.renderPosition;
      const ahead = car.spec.length * NL.spotAhead - 0.1;
      const l = s.light;
      const bm = this.beamOf(car);
      const lat = bm.side * car.spec.width * 0.28;
      l.position.set(
        p.x + f.x * ahead + f.z * lat,
        p.y - car.rideHeight + NL.spotHeight,
        p.z + f.z * ahead - f.x * lat,
      );
      l.direction.set(f.x, f.y + NL.spotTilt, f.z);
      l.intensity = (car === viewCar ? NL.spotViewIntensity : NL.spotOtherIntensity) * s.level * bm.k;
    }
  }

  private updatePools(): void {
    const cars = this.racers;
    const pools = this.pools;
    for (let i = 0; i < pools.length; i++) {
      const car = cars[i]!;
      const m = pools[i]!;
      const d = Math.sqrt(this.d2[i]!);
      const fade = (NL.poolFadeEnd - d) / (NL.poolFadeEnd - NL.poolFadeStart);
      const bm = this.beamOf(car);
      const k = car.wrecked
        ? 0
        : Math.min(1, fade) * (NL.poolAlone + (NL.poolWithSpot - NL.poolAlone) * this.spotLevel[i]!) * bm.k;
      if (k < 0.01) {
        if (m.isVisible) m.isVisible = false;
        continue;
      }
      const f = car.renderForward;
      const p = car.renderPosition;
      const hl = Math.hypot(f.x, f.z) || 1;
      const fx = f.x / hl;
      const fz = f.z / hl;
      const dist = car.spec.length * 0.5 + NL.poolLength * 0.5 - 0.5;
      const lat = bm.side * car.spec.width * 0.28;
      const x = p.x + fx * dist + fz * lat;
      const z = p.z + fz * dist - fx * lat;
      m.position.set(x, this.heightAt(x, z, p.y - car.rideHeight) + 0.06, z);
      m.rotation.y = Math.atan2(fx, fz);
      m.visibility = k;
      if (!m.isVisible) m.isVisible = true;
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.scene.onNewMaterialAddedObservable.remove(this.materialObserver);
    this.particles?.setFlashSink(null);
    for (const e of this.effects) e.light.intensity = 0;
    for (const l of this.ownLights) l.dispose();
    for (const m of this.pools) m.dispose();
    this.poolMat?.dispose();
    this.poolTex?.dispose();
  }
}
