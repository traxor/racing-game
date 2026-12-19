// CarModel: procedural sports-coupe visuals (no assets, no earcut: lofted ribbons, convex solids and lathes).
// Materials, assembly and the CarModel contract live here; the geometry comes from vehicle/carBody/ (a data profile per
// car class + generators for the shell, wheels and details). Built in a "ground-up" frame (y = 0 is the road,
// +z = front, x = right) and parented to a node that sits at the chassis-space height of the road, so the model lines
// up with the collider and wheels.
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Matrix } from "@babylonjs/core/Maths/math.vector";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { RenderTargetTexture } from "@babylonjs/core/Materials/Textures/renderTargetTexture";
import type { Scene } from "@babylonjs/core/scene";
import type { CarSpec } from "./CarClass";
import { CarPaintPlugin } from "./CarPaintPlugin";
import { FINISH_PARAMS, LIVERY_SHADER_ID, defaultCarLook } from "./carLook";
import type { CarLook } from "./carLook";
import { CarLensPlugin } from "./CarLensPlugin";
import {
  GLASS_IDS,
  WEAR_FLOATS,
  buildWearProfile,
  crackCentre,
  glassCracked,
  lampOutput,
  lampStates,
  packWear,
} from "./surfaceWear";
import type { LampState, WearProfile } from "./surfaceWear";
import { buildBody, makeCtx } from "./carBody/body";
import { BoundingInfo } from "@babylonjs/core/Culling/boundingInfo";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer";
import { buildDamageMeshes } from "./carBody/damageBuild";
import type { DamageGeometry, DamageMode } from "./carBody/damageBuild";
import { deformDimsOf, prepareDeform } from "./carBody/deform";
import { buildFollow, followOffset } from "./damageFollow";
import type { FollowTarget } from "./damageFollow";
import { buildDetails } from "./carBody/details";
import { merge } from "./carBody/geom";
import { NO_BUMPERS, buildBumperMounts } from "./carBody/bumpers";
import type { ShieldView } from "./carBody/bumpers";
import { NO_WEAPON_MOUNTS, buildWeaponMounts } from "./carBody/weaponMounts";
import type { MountItem } from "./carBody/weaponMounts";
import { createMountMaterial } from "../weapons/models/weaponMesh";
import { carProfile, exhaustAnchor, mountPoints, weaponPlacement } from "./carBody/profiles";
import { wheelGeometry } from "./carBody/wheel";

/** Cars inside a tunnel (render only): how far the env reflections (all materials) and the direct lights (sun, fill) drop
 *  at full tunnel depth. The headlights and the dynamic reflection probe still light the car. */
const TUNNEL_CAR = { env: 0.88, direct: 0.6 } as const;

export { exhaustAnchor } from "./carBody/profiles";

export interface WheelParts {
  /** position + steer */
  pivot: TransformNode;
  /** rotation.x = spin angle */
  spin: TransformNode;
}

/** v35: the shape of a body built with damage geometry (see CarModel `bodyShape`). */
export interface BodyShape {
  /** Draws the body with these 10 levels (0..7): rewrites the vertex buffers in place (never updateVerticesData: it re-prepares every material) and moves the mounts. */
  apply(levels: ArrayLike<number>): void;
  /** `apply` spread over frames: `begin`, then `step(budgetMs)` per frame until it returns true. The body changes only in that last step. */
  begin(levels: ArrayLike<number>): void;
  step(budgetMs: number): boolean;
  /** The undamaged body (the buffers it was built with). */
  restore(): void;
  /** What the buffers hold now (the rest buffers when the body was last drawn undamaged); read-only, valid until the next apply. */
  shown(rest: boolean): readonly BodyBuffers[];
  /** How far the crushed tail has moved the exhaust tips (x y z, model frame, m): where Particles puts the exhaust and boost flame emitters. Live: updated by apply / restore. */
  readonly exhaustOffset: readonly number[];
}
/** Positions and normals of one body mesh (x y z per vertex, the model frame). */
export interface BodyBuffers {
  positions: Float32Array;
  normals: Float32Array;
}

/** v35 WP4: the paint wear, the lights and the cracked glass of a car built with damage geometry (all uniforms, never a recompile). */
export interface SurfaceView {
  /** What the surface shows for the levels the body is drawn with (null = undamaged); `wrecked` puts the lights out and burns the paint. */
  set(levels: ArrayLike<number> | null, wrecked: boolean): void;
  /** Paint wear on or off (the setting: high only); lights and glass cracks do not depend on it. */
  setWear(on: boolean): void;
  /** Per frame: a cracked lamp flickers gently, a wreck flag that changed redraws the surface. */
  tick(dt: number, wrecked: boolean): void;
  /** The four lamps as shown: head L, head R, tail L, tail R. */
  readonly lamps: readonly LampState[];
}

export interface CarModel {
  /** The deformable body (v35): null unless built with `damage`. */
  bodyShape: BodyShape | null;
  /** The surface of the deformable body (wear, lights, glass): null when `bodyShape` is. */
  surface: SurfaceView | null;
  meshes: Mesh[];
  /** The meshes that make the car's outline (body shell, glass, trim, tyres), for the motion mask's merged proxy. */
  maskOutline: Mesh[];
  /** The meshes that come and go during a race (weapon mounts, bumper shields): the motion mask draws them one by one. */
  maskDynamic: Mesh[];
  /** The body's damage geometry (part ranges, rest buffers, inner structure); null unless built with `damage`. */
  damageGeometry: DamageGeometry | null;
  nodes: TransformNode[];
  wheels: WheelParts[];
  materials: PBRMaterial[];
  /** Shows the mounted items (roof / nose / tail) with their loaded rounds; null or a shield item = nothing on that mount. */
  setWeapons(roof: MountItem | null, front: MountItem | null, rear: MountItem | null): void;
  /** Far (reduced) weapon models for a distant car or the low preset; near ones otherwise. */
  setWeaponsFar(far: boolean): void;
  /** Hides the brake discs and calipers (a distant car). Idempotent. */
  setWheelsFar(far: boolean): void;
  /** The gatling turret pose: yaw relative to the car (rad), barrel angle (rad), muzzle flash lit. */
  setGun(yaw: number, barrel: number): void;
  /** World muzzle position and turret axes of the roof gatling (false: none mounted). */
  gunMuzzle(pos: Vector3, dir: Vector3, right: Vector3, up: Vector3): boolean;
  /** Shows the front / rear bumper shield (null = none mounted) by item and hit point fraction; `dt` fades the hit flashes. */
  setShields(front: ShieldView | null, rear: ShieldView | null, dt: number): void;
  /** A short hit flash on a bumper shield. */
  flashShield(slot: "front" | "rear"): void;
  /** Brake lights on/off; `dt` (s) eases the glow (omitted: jump). */
  setBraking(on: boolean, dt?: number): void;
  /** Night maps (WP6b): headlight lenses blaze (bloom), tail lights glow dimly and brighter on the brake. Day: off. */
  setNight(on: boolean): void;
  /** Multiplies the paint's HDR reflection strength (per-map look, see Environment.paintEnvScale). */
  setPaintEnvScale(scale: number): void;
  /** Tunnel maps: 0 = in daylight .. 1 = deep inside a tunnel (env reflections and direct light drop, see TUNNEL_CAR). */
  setTunnelDark(k: number): void;
  /** Spawn-protection shimmer on the paint, 0 = off .. 1 = full (a uniform: never recompiles). */
  setShield(k: number): void;
  /**
   * v37 WP5: the player's look (carLook.ts): paint colour, finish, second colour, livery, rim colour, window tint. Colours, finish
   * numbers and the livery are uniforms and material values: no mesh and no shader recompile. Cosmetic only.
   */
  setLook(look: CarLook): void;
  /** Reflection source of the paint, glass and rims: a dynamic cube (CarReflectionProbe), or null for the
   *  environment texture below. */
  setReflectionTexture(tex: BaseTexture | null): void;
  /**
   * The static environment as a reflection map (Environment.reflectionEnv()): every car material without the probe
   * reflects it. Null falls back to scene.environmentTexture, which for an HDR sky is in SKYBOX_MODE and samples by
   * local vertex position: the reflections then stick to the car and turn with it.
   */
  setEnvironmentTexture(tex: BaseTexture | null): void;
  /**
   * Probe feedback guard: while `rt` (the probe cube) renders, this car's paint / glass / rim meshes are drawn with
   * stand-in materials that reflect `standIn` instead of the cube (a texture cannot be sampled and rendered to in one
   * pass), through RenderTargetTexture.setMaterialForRendering. The live materials are never touched per frame. Null
   * removes the overrides and disposes the stand-ins.
   */
  setProbeOverride(rt: RenderTargetTexture | null, standIn: BaseTexture | null): void;
}

/** Local bounds [minX, maxX, minY, maxY, minZ, maxZ] of the paint meshes' vertices (null when there are none). Read once at build. */
function paintBounds(ms: readonly Mesh[]): [number, number, number, number, number, number] | null {
  const o: [number, number, number, number, number, number] = [1e9, -1e9, 1e9, -1e9, 1e9, -1e9];
  let any = false;
  for (const m of ms) {
    const p = m.getVerticesData("position");
    if (!p) continue;
    for (let i = 0; i + 2 < p.length; i += 3) {
      any = true;
      o[0] = Math.min(o[0], p[i]!);
      o[1] = Math.max(o[1], p[i]!);
      o[2] = Math.min(o[2], p[i + 1]!);
      o[3] = Math.max(o[3], p[i + 1]!);
      o[4] = Math.min(o[4], p[i + 2]!);
      o[5] = Math.max(o[5], p[i + 2]!);
    }
  }
  return any ? o : null;
}

/** Assigns only when the value changed (material properties mark sub-meshes dirty and re-prepare the effect). */
function put<T extends object, K extends keyof T>(o: T, k: K, val: T[K]): void {
  if (o[k] !== val) o[k] = val;
}

/** Mesh.metadata flag: the mesh is too small to be worth a shadow-map draw (Environment.addShadowCasters skips it). */
export const NO_SHADOW_CASTER = { noShadowCaster: true } as const;

/** Ambient / reflection gain of the mounted weapons at night (they would be nearly black; their colours stay true). */
const WEAPON_NIGHT_ENV = 5;

export interface CarModelOptions {
  /** Build the weapon mounts (default true: the garage showroom never shows any). */
  weapons?: boolean;
  /** Start with the far (reduced) weapon models. */
  weaponsFar?: boolean;
  /**
   * Damage geometry of the static body (carBody/damageBuild.ts): "off" (default; the sim, the server and the garage) builds
   * exactly the meshes of an undamaged car; "base" adds panels, part ranges and collapsed inner structure; "dense" also
   * splits the paint triangles.
   */
  damage?: "off" | DamageMode;
  /** The car's look (default: the plain `color` given to buildCarModel, metallic, no livery). */
  look?: CarLook;
}

export function buildCarModel(
  scene: Scene,
  parent: TransformNode,
  name: string,
  spec: CarSpec,
  color: Color3,
  groundY: number,
  wheelAnchors: Vector3[],
  options: CarModelOptions = {},
): CarModel {
  const c = spec;
  const v = c.visual;
  const n = name;
  const profile = carProfile(c.classId);
  const root = new TransformNode(`${n}_model`, scene);
  root.parent = parent;
  root.position.y = groundY;

  // ---------------------------------------------------------------- materials
  const paint = new PBRMaterial(`${n}_paint`, scene);
  paint.albedoColor = color.clone();
  paint.metallic = v.paintMetallic;
  paint.roughness = v.paintRoughness;
  paint.environmentIntensity = v.paintEnvIntensity;
  paint.clearCoat.isEnabled = true;
  paint.clearCoat.intensity = v.clearCoatIntensity;
  paint.clearCoat.roughness = v.clearCoatRoughness;
  paint.clearCoat.indexOfRefraction = v.clearCoatIor;
  let paintPlugin: CarPaintPlugin | null = null;
  try {
    paintPlugin = new CarPaintPlugin(
      paint,
      {
        size: v.flakeSize,
        normal: v.flakeNormal,
        sparkle: v.flakeSparkle,
        fadeStart: v.flakeFadeStart,
        fadeEnd: v.flakeFadeEnd,
      },
      (options.damage ?? "off") !== "off", // the wear block is compiled in for every car with damage geometry
    );
  } catch (e) {
    console.warn("[car] flake paint unavailable", e);
  }
  const glass = new PBRMaterial(`${n}_glass`, scene);
  glass.albedoColor = new Color3(...v.glassTint);
  glass.metallic = 0;
  glass.roughness = v.glassRoughness;
  glass.environmentIntensity = v.glassEnvIntensity;
  glass.clearCoat.isEnabled = true; // a second, sharper reflection layer: glossy dark glass
  glass.clearCoat.intensity = 0.5;
  glass.clearCoat.roughness = 0.02;
  const trim = new PBRMaterial(`${n}_trim`, scene);
  trim.albedoColor = new Color3(0.03, 0.03, 0.035);
  trim.metallic = 0.1;
  trim.roughness = 0.55;
  const rubber = new PBRMaterial(`${n}_rubber`, scene);
  rubber.albedoColor = new Color3(0.035, 0.035, 0.04);
  rubber.metallic = 0;
  rubber.roughness = v.tyreRoughness;
  const metal = new PBRMaterial(`${n}_rim`, scene);
  metal.albedoColor = new Color3(...profile.wheel.rim.albedo);
  metal.metallic = profile.wheel.rim.metallic ?? v.rimMetallic;
  metal.roughness = profile.wheel.rim.roughness ?? v.rimRoughness;
  if (v.rimAnisotropy > 0) {
    metal.anisotropy.isEnabled = true;
    metal.anisotropy.intensity = v.rimAnisotropy;
  }
  // the wheel rims get their own copy (v37: the player's rim colour recolours only the rims, not the bright-metal trim)
  const rimMat = metal.clone(`${n}_rimWheel`);
  // light lenses: emissive HDR colour (bloom picks up what is above the threshold)
  const tail = new PBRMaterial(`${n}_tail`, scene);
  tail.albedoColor = new Color3(0.1, 0.004, 0.004);
  tail.metallic = 0;
  tail.roughness = 0.2;
  const head = new PBRMaterial(`${n}_head`, scene);
  head.albedoColor = new Color3(0.8, 0.8, 0.75);
  head.metallic = 0;
  head.roughness = 0.12;
  head.emissiveColor = new Color3(1, 0.95, 0.8).scale(v.headEmissive);
  const tailLens = new PBRMaterial(`${n}_lens`, scene); // smoked deep-red lens body of the tail lights (not emissive)
  tailLens.albedoColor = new Color3(0.1, 0.004, 0.004);
  tailLens.metallic = 0;
  tailLens.roughness = 0.12;
  const caliperMat = new PBRMaterial(`${n}_caliper`, scene);
  caliperMat.albedoColor = new Color3(...profile.wheel.caliperColor);
  caliperMat.metallic = 0.25;
  caliperMat.roughness = 0.38;
  const materials = [paint, glass, trim, rubber, metal, rimMat, tail, head, tailLens, caliperMat];
  // v35 WP4: cracked glass and lights (plugins compiled in for every car with damage geometry; their numbers are uniforms)
  let lensPlugins: { glass: CarLensPlugin; head: CarLensPlugin; tail: CarLensPlugin; lens: CarLensPlugin } | null =
    null;
  if ((options.damage ?? "off") !== "off") {
    try {
      lensPlugins = {
        glass: new CarLensPlugin(glass, "glass"),
        head: new CarLensPlugin(head, "lamp"),
        tail: new CarLensPlugin(tail, "lamp"),
        lens: new CarLensPlugin(tailLens, "lamp"),
      };
    } catch (e) {
      console.warn("[car] lens damage unavailable", e);
    }
  }
  // the weapons' own material (vertex-coloured PBR, one per car so reflections, night and the tunnel dark reach it)
  const withWeapons = (options.weapons ?? true) && !!scene.getEngine().getRenderingCanvas();
  const weaponMat = withWeapons ? createMountMaterial(scene, `${n}_weapons`) : null;
  if (weaponMat) materials.push(weaponMat);
  let tailGlow = v.tailIdle;
  let night = false;
  let weaponEnv = 1;
  const setBraking = (on: boolean, dt = 1): void => {
    const target = night ? (on ? v.tailBrake * 1.3 : v.tailIdle * 1.7) : on ? v.tailBrake : v.tailIdle;
    tailGlow += (target - tailGlow) * Math.min(1, dt * v.tailFade);
    tail.emissiveColor.set(tailGlow, tailGlow * 0.07, tailGlow * 0.05);
  };
  setBraking(false);
  const setNight = (on: boolean): void => {
    night = on;
    head.emissiveColor.set(1, 0.95, 0.8).scaleInPlace(v.headEmissive * (on ? 5 : 1));
    // night: the mounted weapons are lifted out of the dark (a faint cool self-light plus more ambient / reflection)
    if (weaponMat) {
      // (the self-light is not tinted by the vertex colours: more of it turns the black parts milky)
      weaponMat.emissiveColor.set(on ? 0.006 : 0, on ? 0.007 : 0, on ? 0.009 : 0);
      weaponEnv = on ? WEAPON_NIGHT_ENV : 1;
      put(weaponMat, "environmentIntensity", weaponEnv * (1 - TUNNEL_CAR.env * dark));
    }
  };

  const meshes: Mesh[] = [];
  const sx = c.width / profile.nomWidth;
  const sz = c.length / profile.nomLength;
  const maskOutline: Mesh[] = [];
  const finishStatic = (m: Mesh | null, mat: PBRMaterial, small = false, baked = false, outline = false): void => {
    if (!m) return;
    // the shell is built for the profile's nominal size; arches and wheels already follow the spec
    if (!baked && (Math.abs(sx - 1) > 1e-3 || Math.abs(sz - 1) > 1e-3))
      m.bakeTransformIntoVertices(Matrix.Scaling(sx, 1, sz));
    m.material = mat;
    m.parent = root;
    m.isPickable = false;
    if (small) m.metadata = NO_SHADOW_CASTER;
    meshes.push(m);
    if (outline) maskOutline.push(m);
  };

  // ---------------------------------------------------------------- static body: one merged mesh per material
  const ctx = makeCtx(c, profile);
  const body = buildBody(scene, n, ctx);
  const det = buildDetails(scene, n, ctx);
  let damageGeometry: DamageGeometry | null = null;
  const damageMode = options.damage ?? "off";
  if (damageMode === "off") {
    finishStatic(merge(`${n}_paintMesh`, [...body.paint, ...det.paint]), paint, false, false, true);
    finishStatic(merge(`${n}_glassMesh`, [...body.glass, ...det.glass]), glass, true, false, true);
    finishStatic(merge(`${n}_trimMesh`, [...body.trim, ...det.trim]), trim, false, false, true);
    finishStatic(merge(`${n}_metalMesh`, det.metal), metal, true);
    finishStatic(merge(`${n}_lensMesh`, det.lens), tailLens, true);
    finishStatic(merge(`${n}_headMesh`, det.head), head, true);
    finishStatic(merge(`${n}_tailMesh`, det.tail), tail, true);
  } else {
    const built = buildDamageMeshes(scene, n, ctx, body, det, damageMode, sx, sz);
    damageGeometry = built.data;
    const mats = { paint, glass, trim, metal, lens: tailLens, head, tail };
    const small = { paint: false, glass: true, trim: false, metal: true, lens: true, head: true, tail: true };
    for (const d of built.data.meshes)
      finishStatic(d.mesh, mats[d.key], small[d.key], true, d.key === "paint" || d.key === "glass" || d.key === "trim");
  }

  // ---------------------------------------------------------------- wheels
  // tyre + rim spin; the brake disc and caliper hang on the steer pivot (they steer but do not spin)
  const wheels: WheelParts[] = [];
  const brakes: Mesh[] = [];
  let wheelsFar = false;
  const nodes: TransformNode[] = [root];
  for (let i = 0; i < 4; i++) {
    const side = wheelAnchors[i]!.x > 0 ? 1 : -1;
    const pivot = new TransformNode(`${n}_wheel${i}`, scene);
    pivot.parent = parent;
    pivot.position.copyFrom(wheelAnchors[i]!);
    const spin = new TransformNode(`${n}_spin${i}`, scene);
    spin.parent = pivot;
    const wg = wheelGeometry(scene, `${n}_w${i}`, side, c.wheelRadius, profile);
    for (const [m, mat, node] of [
      [wg.tyre, rubber, spin],
      [wg.rim, rimMat, spin],
      [wg.disc, trim, pivot],
      [wg.caliper, caliperMat, pivot],
    ] as const) {
      m.material = mat;
      m.parent = node;
      m.isPickable = false;
      if (mat !== rubber) m.metadata = NO_SHADOW_CASTER; // rim, disc, caliper: hidden inside the tyre / arch
      meshes.push(m);
      if (mat === rubber) maskOutline.push(m);
      if (node === pivot) brakes.push(m);
    }
    nodes.push(pivot, spin);
    wheels.push({ pivot, spin });
  }
  // ---------------------------------------------------------------- weapon mounts (hidden until an item is mounted)
  // browser only: a headless (NullEngine) session draws nothing, so it builds no mount meshes (the sim never reads them)
  const mp = mountPoints(c);
  const weaponMounts = weaponMat
    ? buildWeaponMounts(scene, n, root, weaponPlacement(c), weaponMat, options.weaponsFar ?? false)
    : NO_WEAPON_MOUNTS;
  meshes.push(...weaponMounts.meshes);
  nodes.push(...weaponMounts.nodes);
  const bumpers = scene.getEngine().getRenderingCanvas()
    ? buildBumperMounts(scene, n, root, c.width, mp.front, mp.rear, trim, metal)
    : NO_BUMPERS;
  meshes.push(...bumpers.meshes);
  nodes.push(...bumpers.nodes);
  const maskDynamic = [...weaponMounts.meshes, ...bumpers.meshes];
  const bodyShape = damageGeometry
    ? makeBodyShape(damageGeometry, c, weaponMounts, bumpers.nodes, `${n}_`, weaponMat !== null)
    : null;
  // With the dynamic probe or the environment reflection map the reflections are real (the reflected direction, not
  // the old sky look-up by vertex position that the base values were tuned for), so the paint and glass get the
  // probe* multipliers from tuning.ts. The base values only apply before the environment is ready.
  let envScale = 1;
  let probe = false;
  let probeTex: BaseTexture | null = null;
  let envTex: BaseTexture | null = null;
  let dark = 0;
  /** Probe stand-ins (see setProbeOverride): copies of the probe materials that the live ones are mirrored into. */
  let alts: { src: PBRMaterial; alt: PBRMaterial }[] = [];
  let altRt: RenderTargetTexture | null = null;
  let altOverridden: Mesh[] = [];
  const syncAlt = (src: PBRMaterial, a: PBRMaterial): void => {
    put(a, "metallic", src.metallic);
    put(a, "roughness", src.roughness);
    put(a, "environmentIntensity", src.environmentIntensity);
    put(a, "directIntensity", src.directIntensity);
    put(a.clearCoat, "isEnabled", src.clearCoat.isEnabled);
    put(a.clearCoat, "intensity", src.clearCoat.intensity);
    put(a.clearCoat, "roughness", src.clearCoat.roughness);
    put(a.clearCoat, "indexOfRefraction", src.clearCoat.indexOfRefraction);
    put(a.anisotropy, "isEnabled", src.anisotropy.isEnabled);
    put(a.anisotropy, "intensity", src.anisotropy.intensity);
  };
  const syncAlts = (): void => {
    for (const { src, alt } of alts) syncAlt(src, alt);
  };
  let finish = FINISH_PARAMS.metallic;
  const applyEnv = (): void => {
    const lit = 1 - TUNNEL_CAR.env * dark;
    put(paint, "environmentIntensity", v.paintEnvIntensity * envScale * lit * (probe ? v.probePaintEnv : 1));
    put(
      paint.clearCoat,
      "intensity",
      v.clearCoatIntensity * finish.coat * envScale * lit * (probe ? v.probeClearCoat : 1),
    );
    put(paint.clearCoat, "indexOfRefraction", probe ? v.probeClearCoatIor : v.clearCoatIor);
    put(
      paint,
      "roughness",
      Math.max(finish.roughMin, (probe ? v.probePaintRoughness : v.paintRoughness) * finish.rough),
    );
    put(paint, "metallic", v.paintMetallic * finish.metallic);
    put(glass, "environmentIntensity", v.glassEnvIntensity * lit * (probe ? v.probeGlassEnv : 1));
    syncAlts();
  };
  const setTunnelDark = (k: number): void => {
    if (Math.abs(k - dark) < 0.004) return;
    dark = k;
    applyEnv();
    for (const m of materials) {
      put(m, "directIntensity", 1 - TUNNEL_CAR.direct * dark);
      if (m !== paint && m !== glass)
        put(m, "environmentIntensity", (m === weaponMat ? weaponEnv : 1) * (1 - TUNNEL_CAR.env * dark));
    }
    syncAlts();
  };
  const setPaintEnvScale = (scale: number): void => {
    envScale = scale;
    applyEnv();
  };
  const probeMats: PBRMaterial[] = [paint, glass, metal, rimMat];
  const applyReflections = (): void => {
    const back: PBRMaterial[] = [];
    for (const m of materials) {
      const tex = probeMats.includes(m) ? (probeTex ?? envTex) : envTex;
      if (m.reflectionTexture === tex) continue;
      if (!tex) back.push(m);
      m.reflectionTexture = tex;
    }
    probe = (probeTex ?? envTex) !== null;
    applyEnv();
    if (back.length === 0) return;
    // Back to the scene environment (a SKYBOX_MODE texture): Babylon only resets the spherical-harmonics defines
    // of a cube lookup when the texture is not in skybox mode, so the stale USESPHERICALINVERTEX would add a
    // 17th varying to the prepass pipeline (WebGPU limit 16). A fresh defines object per submesh avoids that.
    for (const mesh of meshes) {
      if (!mesh.material || !back.includes(mesh.material as PBRMaterial)) continue;
      for (const sm of mesh.subMeshes ?? []) sm.materialDefines = null;
    }
  };
  const setReflectionTexture = (tex: BaseTexture | null): void => {
    probeTex = tex;
    applyReflections();
  };
  const setEnvironmentTexture = (tex: BaseTexture | null): void => {
    envTex = tex;
    applyReflections();
  };
  const setProbeOverride = (rt: RenderTargetTexture | null, standIn: BaseTexture | null): void => {
    if (altRt) for (const m of altOverridden) if (!m.isDisposed()) altRt.setMaterialForRendering(m, undefined);
    altOverridden = [];
    altRt = null;
    for (const { alt } of alts) alt.dispose();
    alts = [];
    if (!rt || !standIn) return;
    altRt = rt;
    for (const src of probeMats) {
      const alt = new PBRMaterial(`${src.name}_probeAlt`, scene);
      alt.albedoColor = src.albedoColor; // the same Color3: a repaint follows
      alt.reflectionTexture = standIn;
      syncAlt(src, alt);
      alts.push({ src, alt });
    }
    for (const m of meshes) {
      const a = alts.find((x) => x.src === m.material);
      if (!a) continue;
      rt.setMaterialForRendering(m, a.alt);
      altOverridden.push(m);
    }
  };
  // v37 WP5: the look. The paint's local bounds frame the livery (browser only: the sim and the server never draw one).
  if (paintPlugin && scene.getEngine().getRenderingCanvas()) {
    const b = paintBounds(meshes.filter((m) => m.material === paint));
    if (b) paintPlugin.setBounds(b[0], b[1], b[2], b[3], b[4], b[5]);
  }
  const rimStock = profile.wheel.rim.albedo;
  const glassStock = v.glassTint;
  const setLook = (look: CarLook): void => {
    paint.albedoColor.copyFromFloats(look.paint[0], look.paint[1], look.paint[2]);
    finish = FINISH_PARAMS[look.finish];
    paintPlugin?.setLook(LIVERY_SHADER_ID[look.livery], look.number, look.secondary, finish.flake, finish.pearl);
    const rim = look.rim ?? rimStock;
    rimMat.albedoColor.copyFromFloats(rim[0], rim[1], rim[2]);
    // tint 0.5 = the stock glass; 0 = clear glass (about 7x lighter), 1 = near black
    const k = Math.pow(7, 1 - 2 * look.tint);
    glass.albedoColor.copyFromFloats(glassStock[0] * k, glassStock[1] * k, glassStock[2] * k);
    applyEnv();
  };
  setLook(options.look ?? { ...defaultCarLook(), paint: [color.r, color.g, color.b] });
  const surface = damageGeometry
    ? makeSurface(damageGeometry, c.classId, paintPlugin, lensPlugins, c.width / profile.nomWidth)
    : null;
  return {
    bodyShape,
    surface,
    meshes,
    maskOutline,
    maskDynamic,
    damageGeometry,
    nodes,
    wheels,
    materials,
    setWeapons: (r, f, b) => weaponMounts.set(r, f, b),
    setWeaponsFar: (far) => weaponMounts.setFar(far),
    setWheelsFar: (far) => {
      if (far === wheelsFar) return;
      wheelsFar = far;
      for (const m of brakes) m.setEnabled(!far);
    },
    setGun: (yaw, barrel) => weaponMounts.setGun(yaw, barrel),
    gunMuzzle: (pos, dir, right, up) => weaponMounts.gunMuzzle(pos, dir, right, up),
    setShields: (f, r, dt) => bumpers.set(f, r, dt),
    flashShield: (slot) => bumpers.flash(slot),
    setBraking,
    setNight,
    setPaintEnvScale,
    setTunnelDark,
    setShield: (k) => {
      if (paintPlugin) paintPlugin.shield = k;
    },
    setLook,
    setReflectionTexture,
    setEnvironmentTexture,
    setProbeOverride,
  };
}

/**
 * The deformable body of a damage build. The meshes were created updatable; every apply writes the deformer's arrays into
 * the position and normal vertex buffers directly (VertexBuffer.update), which does not touch a material. The bounding
 * boxes are widened once at build so culling stays right without a refresh per update. The weapon mounts and the bumper
 * shield mounts move with the panel under them (damageFollow.ts).
 */
function makeBodyShape(
  geo: DamageGeometry,
  spec: CarSpec,
  weaponMounts: ReturnType<typeof buildWeaponMounts>,
  bumperNodes: readonly TransformNode[],
  prefix: string,
  withMounts: boolean,
): BodyShape {
  const deformer = prepareDeform(geo, deformDimsOf(spec));
  const pos = geo.meshes.map((d) => d.mesh.getVertexBuffer(VertexBuffer.PositionKind)!);
  const nor = geo.meshes.map((d) => d.mesh.getVertexBuffer(VertexBuffer.NormalKind)!);
  // culling: the rest bounds of every vertex (inner structure unfolded) plus room for a hanging part
  for (const d of geo.meshes) {
    const lo = new Vector3(Infinity, Infinity, Infinity);
    const hi = new Vector3(-Infinity, -Infinity, -Infinity);
    for (let i = 0; i < d.rest.length; i += 3) {
      lo.x = Math.min(lo.x, d.rest[i]!);
      lo.y = Math.min(lo.y, d.rest[i + 1]!);
      lo.z = Math.min(lo.z, d.rest[i + 2]!);
      hi.x = Math.max(hi.x, d.rest[i]!);
      hi.y = Math.max(hi.y, d.rest[i + 1]!);
      hi.z = Math.max(hi.z, d.rest[i + 2]!);
    }
    const pad = 0.5;
    d.mesh.setBoundingInfo(
      new BoundingInfo(
        new Vector3(lo.x - pad, lo.y - pad, lo.z - pad),
        new Vector3(hi.x + pad, hi.y + pad, hi.z + pad),
      ),
    );
  }
  const place = weaponPlacement(spec);
  const mp = mountPoints(spec);
  const at = (p: { x: number; y: number; z: number }): [number, number, number] => [p.x, p.y, p.z];
  const targets: FollowTarget[] = [
    buildFollow(geo, at(place.roof), null),
    buildFollow(geo, at(place.front), "railF"),
    buildFollow(geo, at(place.rear), "railR"),
  ];
  const bumperTargets = [
    { node: bumperNodes.find((x) => x.name === `${prefix}frontMount`), t: buildFollow(geo, at(mp.front), null) },
    { node: bumperNodes.find((x) => x.name === `${prefix}rearMount`), t: buildFollow(geo, at(mp.rear), null) },
  ];
  const exhaustTarget = buildFollow(geo, at(exhaustAnchor(spec)), null);
  const exhaustOffset = [0, 0, 0];
  const bumperRest = bumperTargets.map((b) => b.node?.position.clone() ?? null);
  const o = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  const upload = (out: readonly { positions: Float32Array; normals: Float32Array }[]): void => {
    for (let i = 0; i < out.length; i++) {
      pos[i]!.update(out[i]!.positions);
      nor[i]!.update(out[i]!.normals);
    }
  };
  const follow = (
    levels: ArrayLike<number>,
    out: readonly { positions: Float32Array; normals: Float32Array }[],
  ): void => {
    if (withMounts) {
      for (let i = 0; i < 3; i++) followOffset(targets[i]!, geo, out, levels, o[i]!);
      weaponMounts.setOffsets(o[0]!, o[1]!, o[2]!);
    }
    followOffset(exhaustTarget, geo, out, levels, exhaustOffset);
    bumperTargets.forEach((b, i) => {
      if (!b.node) return;
      followOffset(b.t, geo, out, levels, o[0]!);
      const r = bumperRest[i]!;
      b.node.position.set(r.x + o[0]![0]!, r.y + o[0]![1]!, r.z + o[0]![2]!);
    });
  };
  const stepLevels: number[] = [...ZERO_LEVELS];
  return {
    exhaustOffset,
    apply: (levels) => {
      deformer.apply(levels);
      upload(deformer.out);
      follow(levels, deformer.out);
    },
    begin: (levels) => {
      for (let i = 0; i < stepLevels.length; i++) stepLevels[i] = levels[i]!;
      deformer.begin(levels);
    },
    step: (budgetMs) => {
      if (!deformer.step(budgetMs)) return false;
      upload(deformer.out);
      follow(stepLevels, deformer.out);
      return true;
    },
    restore: () => {
      upload(deformer.initial);
      follow(ZERO_LEVELS, deformer.initial);
    },
    shown: (rest) => (rest ? deformer.initial : deformer.out),
  };
}

const ZERO_LEVELS: readonly number[] = new Array<number>(10).fill(0);

/** Fold-model wear data per class and geometry mode (pure data of the class: every car of it shares one). */
const WEAR_PROFILES = new Map<string, WearProfile>();

/** Lamp reach for the crack drawn on a lens (m). */
const LENS_CRACK_R = 0.16;

/**
 * The surface of a damage build: wear uniforms for the paint plugin, lamp and crack numbers for the lens plugins. Everything it
 * writes is a uniform (surfaceWear.ts packs it), so a hit, a repair or the setting never compiles anything.
 */
function makeSurface(
  geo: DamageGeometry,
  classId: string,
  paintPlugin: CarPaintPlugin | null,
  lens: { glass: CarLensPlugin; head: CarLensPlugin; tail: CarLensPlugin; lens: CarLensPlugin } | null,
  _widthScale: number,
): SurfaceView {
  const key = `${classId}/${geo.mode}`;
  let profile = WEAR_PROFILES.get(key) ?? null;
  // Built with the car (the load, before raceReady), once per class: a first hit never builds anything.
  if (!profile && geo.mode === "dense" && paintPlugin) {
    profile = buildWearProfile(geo.meshes, classId, geo.mode);
    WEAR_PROFILES.set(key, profile);
  }
  const wearBuf = new Float32Array(WEAR_FLOATS);
  const levels = new Array<number>(10).fill(0);
  const lamps: LampState[] = [0, 0, 0, 0];
  let wrecked = false;
  let wearOn = false;
  let shown = false;
  let flickT = 0;
  const flick = { k: 1 };
  const boundsOf = (meshKey: string, id: string): { min: number[]; max: number[] } | null => {
    for (const d of geo.meshes) {
      if (d.key !== meshKey) continue;
      const b = (d.bounds as Record<string, { min: number[]; max: number[] } | undefined>)[id];
      if (b) return b;
    }
    return null;
  };
  const centre = (meshKey: string, id: string, fallbackX: number, y: number, z: number): [number, number, number] => {
    const b = boundsOf(meshKey, id);
    if (!b) return [fallbackX, y, z];
    return [(b.min[0]! + b.max[0]!) / 2, (b.min[1]! + b.max[1]!) / 2, (b.min[2]! + b.max[2]!) / 2];
  };
  const headC = [centre("head", "headL", -0.6, 0.65, 1.5), centre("head", "headR", 0.6, 0.65, 1.5)];
  const tailC = [centre("tail", "tailL", -0.6, 0.7, -1.5), centre("tail", "tailR", 0.6, 0.7, -1.5)];
  const paneC: [number, number, number][] = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  const paneB = GLASS_IDS.map((id) => boundsOf("glass", id));
  const writeLamp = (pl: CarLensPlugin, a: LampState, b: LampState, c: [number, number, number][]): void => {
    const d = pl.data;
    const out = (s: LampState): number => (s === 1 ? lampOutput(s) * flick.k : lampOutput(s));
    d[0] = out(a);
    d[1] = out(b);
    d[2] = a === 1 ? 1 : 0;
    d[3] = b === 1 ? 1 : 0;
    d[4] = c[0]![0];
    d[5] = c[0]![1];
    d[6] = c[0]![2];
    d[7] = a !== 0 || b !== 0 ? 1 : 0;
    d[8] = c[1]![0];
    d[9] = c[1]![1];
    d[10] = c[1]![2];
    d[11] = LENS_CRACK_R;
    pl.touch();
  };
  const writeLights = (): void => {
    if (!lens) return;
    writeLamp(lens.head, lamps[0]!, lamps[1]!, headC);
    writeLamp(lens.tail, lamps[2]!, lamps[3]!, tailC);
    writeLamp(lens.lens, lamps[2]!, lamps[3]!, tailC);
  };
  const writeGlass = (): void => {
    if (!lens) return;
    const d = lens.glass.data;
    let any = 0;
    GLASS_IDS.forEach((id, i) => {
      const cracked = glassCracked(id, levels);
      const b = paneB[i];
      if (cracked && b) crackCentre(id, b, levels, paneC[i]!);
      d[(1 + i) * 4] = paneC[i]![0];
      d[(1 + i) * 4 + 1] = paneC[i]![1];
      d[(1 + i) * 4 + 2] = paneC[i]![2];
      d[(1 + i) * 4 + 3] = cracked && b ? 1 : 0;
      if (cracked && b) any = 1;
    });
    d[0] = any;
    lens.glass.touch();
  };
  const writeWear = (): void => {
    if (!paintPlugin) return;
    if (!shown && !wrecked) {
      paintPlugin.clearWear();
      return;
    }
    profile ??= (() => {
      const p = buildWearProfile(geo.meshes, classId, geo.mode);
      WEAR_PROFILES.set(key, p);
      return p;
    })();
    packWear(profile, levels, wearOn, wrecked ? 1 : 0, wearBuf);
    paintPlugin.setWear(wearBuf);
  };
  const refresh = (): void => {
    lampStates(levels, wrecked, lamps);
    writeLights();
    writeGlass();
    writeWear();
  };
  return {
    lamps,
    set: (lv, w) => {
      shown = lv !== null;
      for (let i = 0; i < 10; i++) levels[i] = lv ? (lv[i] ?? 0) : 0;
      wrecked = w;
      refresh();
    },
    setWear: (on) => {
      if (on === wearOn) return;
      wearOn = on;
      writeWear();
    },
    tick: (dt, w) => {
      if (w !== wrecked) {
        wrecked = w;
        refresh();
        return;
      }
      if (lamps[0] !== 1 && lamps[1] !== 1 && lamps[2] !== 1 && lamps[3] !== 1) return;
      // a cracked lamp flickers gently: a slow wobble with a quick shiver, +-14% of its output
      flickT += dt;
      const k = 1 + 0.14 * Math.sin(flickT * 11.3) * Math.sin(flickT * 3.1 + 1.3);
      if (Math.abs(k - flick.k) < 0.004) return;
      flick.k = k;
      writeLights();
    },
  };
}
