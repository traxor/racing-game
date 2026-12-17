// Environment: procedural late-afternoon sky, sun + shadows, fill light, fog and a sky-derived
// reflection cube for PBR car paint. No asset files are needed (see the HOOK note below).
import { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import { CascadedShadowGenerator } from "@babylonjs/core/Lights/Shadows/cascadedShadowGenerator";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Color4 } from "@babylonjs/core/Maths/math.color";
import { Constants } from "@babylonjs/core/Engines/constants";
import { CubeTexture } from "@babylonjs/core/Materials/Textures/cubeTexture";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight";
import { EnvironmentTextureTools } from "@babylonjs/core/Misc/environmentTextureTools";
import { HDRCubeTexture } from "@babylonjs/core/Materials/Textures/hdrCubeTexture";
import { HDRFiltering } from "@babylonjs/core/Materials/Textures/Filtering/hdrFiltering";
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight";
import { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture";
import type { Matrix } from "@babylonjs/core/Maths/math.vector";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { ReflectionProbe } from "@babylonjs/core/Probes/reflectionProbe";
import { RenderTargetTexture } from "@babylonjs/core/Materials/Textures/renderTargetTexture";
import { Scene } from "@babylonjs/core/scene";
import { ShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer";
import { SHADOW_SETTINGS } from "../app/GraphicsConfig";
import type { GraphicsConfig, ShadowQuality } from "../app/GraphicsConfig";
import { TUNING } from "../config/tuning";
import type { EnvironmentTheme, NightTheme } from "../maps/types";
import { installCascadeCulling, type CascadeCulling } from "./shadowCulling";

export interface Environment {
  /** The map's night theme (WP6b), null on day maps. At night `sun` is the weak cool moon. */
  readonly night: NightTheme | null;
  sun: DirectionalLight;
  shadows: ShadowGenerator | null;
  addShadowCasters(meshes: AbstractMesh[]): void;
  /** Moves the sun light (direction it travels, colour, intensity): the time-of-day sweep (effects/timeOfDay.ts). No material or
   *  post-process changes, so nothing recompiles; the sky image and the sun sprite stay. Not used on night maps. */
  setSun(
    direction: readonly [number, number, number],
    color: readonly [number, number, number],
    intensity: number,
  ): void;
  /** Rebuilds the shadow generator at another quality (live settings change): the old one is disposed, every
   *  caster added so far is re-added, `shadows` / `shadowCasterRange` are updated. Callers holding the old
   *  generator (scenery) must release it first and re-bind the new one. */
  setShadowQuality(quality: ShadowQuality): void;
  /** Per-cascade caster culling of the CSM (effects/shadowCulling.ts): each cascade draws only the casters that touch its box. Off
   *  until switched on (keep it off while warming up so every shader variant compiles); kept over `setShadowQuality`. */
  setShadowCulling(on: boolean): void;
  /** Scenery chunks within this horizontal distance of the camera should cast shadows, metres (0 = shadows off). */
  shadowCasterRange: number;
  /** Multiplier for the car paint's HDR reflection + clear coat (per-map look, 1 = TUNING.car.visual as is). */
  paintEnvScale: number;
  /** Resolves once the image-based lighting is final (prefiltered probe or .env file). */
  ready: Promise<void>;
  /** Which source ended up as scene.environmentTexture ("none" until `ready`, and in headless). */
  envSource(): "none" | "file" | "procedural";
  /**
   * The environment as a reflection map for a material's own `reflectionTexture` (looked up by the reflected view
   * direction), or null until `ready`. An HDR sky is also the skybox texture, in SKYBOX_MODE: a material that
   * falls back to scene.environmentTexture then samples it by its local vertex position, so the reflection is
   * glued to the mesh and turns with it. This is a CUBIC_MODE view sharing the same GPU texture and rotation.
   */
  reflectionEnv(): BaseTexture | null;
  /**
   * Dev tool: bakes the prefiltered procedural sky to .env bytes (RGBD PNG mips + spherical
   * harmonics). Save the result as public/assets/env/environment.env and it is used from then on.
   * Returns null when the procedural probe is not the active source (headless, or a file is in use).
   */
  bakeEnvironment(): Promise<ArrayBuffer | null>;
  dispose(): void;
}

/**
 * A second texture object over another cube's GPU texture (no copy, no reload) with its own coordinates mode; its
 * rotation follows the source's (HDRCubeTexture.rotationY). Used for every sky, the procedural probe's cube too. It is shared by every car, and a car disposes its
 * materials with their textures (`root.dispose(false, true)`), so dispose() only acts for the owner (`destroy()`) or
 * when the whole scene is torn down; otherwise one disposed car would blank the reflections of every other car.
 */
export class CubeView extends BaseTexture {
  private owned = false;
  constructor(
    private readonly source: BaseTexture,
    scene: Scene,
    mode: number,
  ) {
    const internal = source.getInternalTexture();
    internal?.incrementReferences(); // released again by dispose()
    super(scene, internal);
    this.name = `${source.name}_view`;
    this.isCube = true;
    this.gammaSpace = source.gammaSpace;
    this.invertZ = source.invertZ;
    this.coordinatesMode = mode;
  }
  override getReflectionTextureMatrix(): Matrix {
    return this.source.getReflectionTextureMatrix();
  }
  /** Disposes the view (Environment.dispose). */
  destroy(): void {
    this.owned = true;
    this.dispose();
  }
  override dispose(): void {
    const sceneGoing = (this.getScene() as { _isDisposing?: boolean } | null)?._isDisposing === true;
    if (!this.owned && !sceneGoing) return; // a material dispose with forceDisposeTextures: not its texture to free
    super.dispose();
  }
}

// ---- look: comes from the map's EnvironmentTheme (colours are sRGB-ish display values) ----
/** Original late-afternoon look; used when no theme is passed (and by the test oval). */
export const DEFAULT_THEME: EnvironmentTheme = {
  sunDirection: [-0.55, -0.4, -0.73],
  sunColor: [1.0, 0.8, 0.58],
  sunIntensity: 2.0,
  skyZenith: [0.38, 0.56, 0.82],
  skyHorizon: [0.66, 0.78, 0.92],
  haze: [0.93, 0.8, 0.68],
  fogDensity: 0.0013,
  fillIntensity: 0.55,
};
const SKY_RADIUS = 500; // depth write is off, only the far plane matters: the HDR box corner (~1.73 x) must stay below camera.maxZ (min 900)

/**
 * Per shipped HDR: where its sun is, as (lon, lat) in degrees of the equirectangular image (lon from
 * the image centre, + to the right, lat = elevation), measured by `node scripts/hdr-sun.mjs <file>`
 * (centroid of the pixels within 3% of the peak), plus its look:
 *  - envIntensity: scene.environmentIntensity (IBL strength on every PBR material);
 *  - paintEnv: extra scale on the car paint's reflection + clear coat. A bright sky reflected in the
 *    clear coat washes the blue paint out to near white on the dusk HDR, so it gets less.
 * Alignment (calibrated by rendering the sky, see docs/PLAN-v2.md): with rotationY = 0 the sun at image
 * longitude L shows up at world azimuth L (azimuth = atan2(x, z), clockwise from +Z). HDRCubeTexture
 * rotates the other way round, so rotationY = hdrAzimuth - themeAzimuth. The sun's elevation can not
 * be rotated: map themes set sunDirection to the HDR's elevation (pinewood 48.3, canyon 11.4 degrees).
 */
const HDR_LOOKS: Record<string, { lon: number; lat: number; envIntensity: number; paintEnv: number }> = {
  "kloofendal_48d_partly_cloudy_puresky_2k.hdr": { lon: 33.79, lat: 48.29, envIntensity: 0.6, paintEnv: 1 },
  "qwantani_dusk_2_puresky_2k.hdr": { lon: 36.03, lat: 11.37, envIntensity: 0.6, paintEnv: 0.45 },
  "hilly_terrain_01_puresky_2k.hdr": { lon: 35.95, lat: 11.43, envIntensity: 0.6, paintEnv: 0.55 },
  // night (WP6b): overcast with urban sky glow; the brightest pixel (a star / lamp glint) is only a reference azimuth
  "kloppenheim_07_puresky_2k.hdr": { lon: 35.77, lat: 38.23, envIntensity: 0.15, paintEnv: 0.8 },
  // Frostline Pass (WP5): a soft overcast snow morning; the "sun" is a muted glow behind the cloud (peak 3.9, no disc)
  "snow_field_2k.hdr": { lon: 43.05, lat: 16.82, envIntensity: 0.7, paintEnv: 0.8 },
};
const DEFAULT_HDR_LOOK = { envIntensity: 0.6, paintEnv: 0.7 };

const hdrLook = (envFile: string | undefined): { envIntensity: number; paintEnv: number } =>
  (envFile && HDR_LOOKS[envFile.split("/").pop() ?? ""]) || DEFAULT_HDR_LOOK;

// IBL source. If /assets/env/environment.env exists (a prefiltered Babylon .env, see
// Environment.bakeEnvironment) it is loaded with CubeTexture.CreateFromPrefilteredData; otherwise
// the procedural sky is rendered once into a ReflectionProbe cube and prefiltered on the GPU
// (HDRFiltering, the same GGX filtering HDRCubeTexture uses) so rough surfaces reflect blurred sky
// and smooth ones a sharp sky. The sky mesh is always used as the visible background.
const ENV_FILE_URL = "/assets/env/environment.env";
const ENV_MAGIC = [0x86, 0x16, 0x87, 0x96, 0xf6, 0xd6, 0x96, 0x36];
const PROBE_SIZE = 256;
const PREFILTER_SAMPLES = 1024;

/** Cascaded shadow tuning per cascade count: split blend (lambda), depth bias, normal bias (acne vs peter-panning). */
const CSM_TUNING: Record<number, { lambda: number; bias: number; normalBias: number }> = {
  2: { lambda: 0.65, bias: 0.0016, normalBias: 0.03 },
  3: { lambda: 0.78, bias: 0.0012, normalBias: 0.025 },
  4: { lambda: 0.9, bias: 0.0009, normalBias: 0.02 },
};
const FILTERING = [ShadowGenerator.QUALITY_LOW, ShadowGenerator.QUALITY_MEDIUM, ShadowGenerator.QUALITY_HIGH] as const;

const toLinear = (c: number): number => Math.pow(Math.max(c, 0), 2.2);
const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
const smooth = (t: number): number => {
  const x = Math.min(Math.max(t, 0), 1);
  return x * x * (3 - 2 * x);
};

function createSky(scene: Scene, sunToward: Vector3, theme: EnvironmentTheme): Mesh {
  const HAZE = theme.haze;
  const MID = theme.skyHorizon;
  const ZENITH = theme.skyZenith;
  const SUN_COLOR = theme.sunColor;
  const sky = MeshBuilder.CreateSphere(
    "sky",
    { diameter: SKY_RADIUS * 2, segments: 48, sideOrientation: Mesh.BACKSIDE, updatable: true },
    scene,
  );
  const positions = sky.getVerticesData(VertexBuffer.PositionKind);
  if (!positions) throw new Error("sky sphere has no positions");
  const colors = new Float32Array((positions.length / 3) * 4);
  for (let i = 0, v = 0; i < positions.length; i += 3, v += 4) {
    const dx = positions[i] / SKY_RADIUS;
    const dy = positions[i + 1] / SKY_RADIUS;
    const dz = positions[i + 2] / SKY_RADIUS;
    const el = dy; // sin(elevation): -1 below .. +1 above
    // blue-to-haze gradient
    const up = smooth(el * 2.0);
    const high = smooth((el - 0.05) * 1.1);
    const sunDot = Math.max(dx * sunToward.x + dy * sunToward.y + dz * sunToward.z, 0);
    const glow = Math.pow(sunDot, 14) * 0.16 + Math.pow(sunDot, 90) * 0.35 + Math.pow(sunDot, 4000) * 2.2;
    const warm = Math.pow(sunDot, 3) * smooth(1 - Math.abs(el) * 2.5); // warm horizon band near sun
    const rgb: number[] = [0, 0, 0];
    for (let c = 0; c < 3; c++) {
      const lower = mix(HAZE[c], MID[c], up);
      let col = mix(lower, ZENITH[c], high);
      col = mix(col, HAZE[c], warm * 0.45);
      col += SUN_COLOR[c] * glow;
      if (el < 0) col = mix(col, HAZE[c] * 0.85, smooth(-el * 6)); // below horizon: fog colour
      rgb[c] = toLinear(Math.min(col, 1.3));
    }
    colors[v] = rgb[0];
    colors[v + 1] = rgb[1];
    colors[v + 2] = rgb[2];
    colors[v + 3] = 1;
  }
  sky.setVerticesData(VertexBuffer.ColorKind, colors);

  const mat = new StandardMaterial("skyMat", scene);
  mat.disableLighting = true;
  mat.emissiveColor = Color3.White(); // final = emissive * vertexColor
  mat.diffuseColor = Color3.Black();
  mat.specularColor = Color3.Black();
  mat.backFaceCulling = false;
  mat.disableDepthWrite = true;
  mat.fogEnabled = false;
  sky.material = mat;

  sky.applyFog = false;
  sky.infiniteDistance = true;
  sky.isPickable = false;
  sky.alwaysSelectAsActiveMesh = true;
  sky.receiveShadows = false;
  return sky;
}

/** Fetches the .env file if there is one (a dev server answers unknown paths with index.html, so
 *  the content type and the magic bytes are checked, not just the status). Browser only. */
async function fetchEnvFile(url: string): Promise<ArrayBuffer | null> {
  if (typeof fetch !== "function") return null;
  try {
    const head = await fetch(url, { method: "HEAD" });
    if (!head.ok || (head.headers.get("content-type") ?? "").includes("text/html")) return null;
    const res = await fetch(url);
    if (!res.ok) return null;
    const buf = await res.arrayBuffer();
    const bytes = new Uint8Array(buf, 0, Math.min(8, buf.byteLength));
    return ENV_MAGIC.every((v, i) => bytes[i] === v) ? buf : null;
  } catch {
    return null;
  }
}

export async function fetchOk(url: string): Promise<boolean> {
  if (typeof fetch !== "function") return false;
  try {
    const head = await fetch(url, { method: "HEAD" });
    return head.ok && !(head.headers.get("content-type") ?? "").includes("text/html");
  } catch {
    return false;
  }
}

/** Cube size and flags the game (and the bake tool, `debug/bakeSkies.ts`) load an equirectangular sky with. */
export const HDR_SIZE = 512;

/** The game's HDR sky texture: prefiltered on load, spherical harmonics, linear space. Same args at runtime and bake. */
export function createHdrSky(url: string, scene: Scene): HDRCubeTexture {
  return new HDRCubeTexture(url, scene, HDR_SIZE, false, true, false, true);
}

/** The prebaked sibling of a theme's HDR (`x.hdr` -> `x.ibl`, Babylon .env bytes), or null for a non-.hdr name. */
export const skyEnvUrl = (hdrUrl: string): string | null =>
  /\.hdr$/i.test(hdrUrl) ? hdrUrl.replace(/\.hdr$/i, ".ibl") : null;

/** .env bytes of a loaded, prefiltered cube that was uploaded (not rendered), e.g. an HDRCubeTexture: no flip needed. */
export async function bakeUploadedCube(cube: BaseTexture): Promise<ArrayBuffer> {
  return await EnvironmentTextureTools.CreateEnvTextureAsync(cube);
}

const nextRender = (scene: Scene): Promise<void> =>
  new Promise((resolve) => {
    scene.onAfterRenderObservable.addOnce(() => resolve());
  });

/**
 * Renders the sky into the probe until it has certainly been drawn (WebGPU creates pipelines
 * asynchronously and skips draws until they exist; a RENDER_ONCE probe would capture an empty cube),
 * then freezes it, computes the diffuse spherical harmonics and prefilters the specular mips.
 */
async function buildProceduralEnvironment(
  scene: Scene,
  sky: Mesh,
  probe: ReflectionProbe,
  isDisposed: () => boolean,
): Promise<BaseTexture | null> {
  const engine = scene.getEngine();
  const cube = probe.cubeTexture;
  probe.refreshRate = 1;
  const t0 = performance.now();
  let renders = 0;
  for (;;) {
    await nextRender(scene);
    if (isDisposed()) return null;
    const lastWait = (engine as unknown as { _lastPipelineWaitFrameId?: number })._lastPipelineWaitFrameId ?? -1e9;
    const skyReady = sky.material?.isReady(sky) ?? true;
    renders = skyReady ? renders + 1 : 0;
    // engine.frameId does not advance in tight debug loops, so also accept a high render count
    if (renders >= 8 && performance.now() - t0 > 300 && (engine.frameId - lastWait >= 3 || renders >= 90)) break;
  }
  probe.refreshRate = RenderTargetTexture.REFRESHRATE_RENDER_ONCE; // keep the last render
  await nextRender(scene);
  if (isDisposed()) return null;
  engine.flushFramebuffer();

  // Diffuse ambient: spherical harmonics from the sharp cube (async readback on WebGPU).
  void cube.sphericalPolynomial;
  await cube.getInternalTexture()?._sphericalPolynomialPromise;
  if (isDisposed()) return null;

  await new HDRFiltering(engine, { quality: PREFILTER_SAMPLES }).prefilter(cube);
  return cube;
}

/**
 * .env export of a prefiltered cube that was rendered by a ReflectionProbe. A render-target cube
 * stores its rows the other way up from an uploaded cube, and EnvironmentTextureTools assumes the
 * uploaded convention, so the baked file would come out upside down. The texture is wrapped so
 * that readPixels returns row-flipped side faces and exchanged +Y/-Y faces (found empirically).
 * KNOWN ISSUE: orientation is right, but the sharpest mip of a loaded bake shows a small black
 * patch near the sun side (cause not found; the source data has no NaN/zero pixels and clamping
 * HDR values did not change it). Check the baked file before committing it.
 */
async function bakeEnvFile(cube: BaseTexture): Promise<ArrayBuffer> {
  const flipped = new Proxy(cube, {
    get(target, prop) {
      if (prop === "readPixels") {
        return async (...args: Parameters<BaseTexture["readPixels"]>) => {
          const face = args[0] ?? 0;
          const isY = face === 2 || face === 3;
          const mapped: Parameters<BaseTexture["readPixels"]> = [...args];
          if (isY) mapped[0] = face === 2 ? 3 : 2; // +Y/-Y are exchanged in a render-target cube
          const data = (await target.readPixels(...mapped)) as Float32Array | Uint16Array | Uint8Array | null;
          if (!data || isY) return data;
          const level = args[1] ?? 0;
          const width = Math.max(Math.round(target.getSize().width / 2 ** level), 1);
          const rowLen = data.length / width;
          const out = new (data.constructor as new (n: number) => NonNullable<typeof data>)(data.length);
          for (let y = 0; y < width; y++)
            out.set(data.subarray(y * rowLen, (y + 1) * rowLen), (width - 1 - y) * rowLen);
          return out;
        };
      }
      const value = Reflect.get(target, prop, target) as unknown;
      return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });
  return await EnvironmentTextureTools.CreateEnvTextureAsync(flipped);
}

export function createEnvironment(
  scene: Scene,
  graphics: GraphicsConfig,
  theme: EnvironmentTheme = DEFAULT_THEME,
): Environment {
  const SUN_DIRECTION = new Vector3(...theme.sunDirection).normalize();
  const HAZE = theme.haze;
  const sunToward = SUN_DIRECTION.scale(-1);
  const hazeLinear = new Color3(toLinear(HAZE[0]), toLinear(HAZE[1]), toLinear(HAZE[2]));
  const night = theme.night ?? null;
  const nightLook = TUNING.graphics.night;

  scene.clearColor = new Color4(hazeLinear.r, hazeLinear.g, hazeLinear.b, 1);

  // --- sky ---
  const sky = createSky(scene, sunToward, theme);

  // --- fog toward the horizon colour ---
  scene.fogMode = Scene.FOGMODE_EXP2;
  scene.fogColor = hazeLinear.clone();
  scene.fogDensity = theme.fogDensity;

  // --- lights ---
  const sun = new DirectionalLight("sun", SUN_DIRECTION.clone(), scene);
  sun.diffuse = new Color3(...theme.sunColor);
  sun.specular = new Color3(theme.sunColor[0] * 0.22, theme.sunColor[1] * 0.22, theme.sunColor[2] * 0.22);
  sun.intensity = night ? night.moonIntensity : theme.sunIntensity;
  sun.position = sunToward.scale(300);

  const fill = new HemisphericLight("fill", new Vector3(0, 1, 0), scene);
  const zMax = Math.max(...theme.skyZenith, 0.01);
  fill.diffuse = new Color3(...(theme.skyZenith.map((c) => (c / zMax) * 0.85 + 0.15) as [number, number, number]));
  fill.groundColor = new Color3(HAZE[0] * 0.45, HAZE[1] * 0.45, HAZE[2] * 0.45);
  fill.specular = Color3.Black();
  fill.intensity = theme.fillIntensity;
  if (night) {
    fill.diffuse = new Color3(...nightLook.fillSky);
    fill.groundColor = new Color3(...nightLook.fillGround);
    fill.intensity = night.ambient;
  }

  // --- shadows (rebuilt in place by setShadowQuality) ---
  let shadowCullingOn = false; // per-cascade caster culling (effects/shadowCulling.ts), off until the race is warmed up
  let cascadeCulling: CascadeCulling | null = null;
  const buildShadows = (q: ShadowQuality): ShadowGenerator | null => {
    cascadeCulling = null;
    if (q === "off") return null;
    const quality = SHADOW_SETTINGS[q];
    try {
      const csm = new CascadedShadowGenerator(quality.mapSize, sun);
      csm.numCascades = quality.cascades;
      const tune = CSM_TUNING[quality.cascades] ?? CSM_TUNING[4]!;
      csm.lambda = tune.lambda;
      csm.stabilizeCascades = true;
      csm.shadowMaxZ = quality.maxZ; // scenery casts only within shadowCasterRange of the camera; tighter cascades = sharper shadows near the car
      csm.cascadeBlendPercentage = 0.1;
      csm.depthClamp = true;
      csm.bias = tune.bias * (quality.mapSize >= 4096 ? 0.7 : 1);
      csm.normalBias = tune.normalBias;
      if (quality.contactHardening > 0) {
        // PCSS: soft with distance from the caster (Babylon turns depth clamping off for it, which it needs)
        csm.useContactHardeningShadow = true;
        csm.contactHardeningLightSizeUVRatio = quality.contactHardening;
        csm.penumbraDarkness = 1;
      } else csm.usePercentageCloserFiltering = true;
      csm.filteringQuality = FILTERING[quality.filtering];
      csm.darkness = 0.15;
      cascadeCulling = installCascadeCulling(csm, quality.mapSize);
      cascadeCulling.setEnabled(shadowCullingOn);
      // Babylon's CSM renders one layered map: no per-cascade refresh, and freezing the casters' bounding info would
      // need map-wide bounds (a deeper light-space range, softer depth precision). Low only: every other frame.
      if (q === "low") {
        const map = csm.getShadowMap();
        if (map) map.refreshRate = 2;
      }
      return csm;
    } catch (e) {
      console.warn("[Environment] CascadedShadowGenerator unavailable, using ShadowGenerator", e);
      try {
        const sg = new ShadowGenerator(quality.mapSize, sun);
        sg.usePercentageCloserFiltering = true;
        sg.filteringQuality = FILTERING[quality.filtering];
        sg.bias = 0.002;
        sg.normalBias = 0.02;
        sg.darkness = 0.15;
        return sg;
      } catch (e2) {
        console.warn("[Environment] shadows disabled", e2);
        return null;
      }
    }
  };
  const casterRangeOf = (q: ShadowQuality, sg: ShadowGenerator | null): number =>
    q === "off" || !sg ? 0 : SHADOW_SETTINGS[q].casterRange;
  let shadows = buildShadows(graphics.shadows);
  const casterMeshes: AbstractMesh[] = [];

  // --- image-based lighting for PBR (car paint) ---
  const engine = scene.getEngine();
  const headless = engine.getClassName() === "NullEngine"; // sim: nothing to render or load
  let disposed = false;
  let probe: ReflectionProbe | null = null;
  let envTexture: BaseTexture | null = null;
  let source: "none" | "file" | "procedural" = "none";
  let fileUrl: string | null = null;
  let bakedUrl: string | null = null;
  /** The sky cube (HDRCubeTexture, or a CubeTexture over a prebaked .env); both rotate with `rotationY`. */
  let hdr: (BaseTexture & { rotationY: number }) | null = null;
  let skybox: Mesh | null = null;
  let skyboxMat: PBRMaterial | null = null;
  let envView: CubeView | null = null;

  const useEnv = (tex: BaseTexture, src: "file" | "procedural"): void => {
    envTexture = tex;
    source = src;
    scene.environmentTexture = tex;
    scene.environmentIntensity = 0.5;
    scene.markAllMaterialsAsDirty(Constants.MATERIAL_TextureDirtyFlag); // spherical harmonics / lod info changed
  };

  /** Loads the prebaked `.env` next to an HDR (small, no decode/convert on the main thread); null if absent or broken. */
  const loadBakedSky = async (hdrUrl: string): Promise<(BaseTexture & { rotationY: number }) | null> => {
    const envUrl = skyEnvUrl(hdrUrl);
    if (!envUrl) return null;
    const bytes = await fetchEnvFile(envUrl);
    if (disposed || !bytes) return null;
    const blobUrl = URL.createObjectURL(new Blob([bytes]));
    bakedUrl = blobUrl; // revoked in dispose (a context restore re-reads it)
    try {
      const tex = CubeTexture.CreateFromPrefilteredData(blobUrl, scene, ".env");
      const ok = await new Promise<boolean>((resolve) => {
        tex.onLoadObservable.addOnce(() => resolve(true));
        setTimeout(() => resolve(false), 10000);
      });
      if (!ok || disposed) {
        tex.dispose();
        return null;
      }
      return tex;
    } catch (e) {
      console.warn(`[Environment] ${envUrl} failed to load, falling back to the HDR`, e);
      return null;
    }
  };

  /** Loads theme.envFile as prefiltered IBL + visible sky: its prebaked .env first, else the .hdr. Returns false on failure. */
  const loadHdr = async (url: string): Promise<boolean> => {
    let tex = await loadBakedSky(url);
    if (disposed) {
      tex?.dispose();
      return false;
    }
    if (!tex) {
      if (!(await fetchOk(url))) {
        console.warn(`[Environment] ${url} not found; using the procedural sky`);
        return false;
      }
      const hdrTex = createHdrSky(url, scene);
      const loaded = await new Promise<boolean>((resolve) => {
        hdrTex.onLoadObservable.addOnce(() => resolve(true));
        // HDRCubeTexture reports failures through its onError callback only; poll for a stuck load
        setTimeout(() => resolve(false), 20000);
      });
      if (disposed || !loaded) {
        hdrTex.dispose();
        if (!disposed) console.warn(`[Environment] failed to load ${url}; using the procedural sky`);
        return false;
      }
      tex = hdrTex;
    }
    const known = HDR_LOOKS[url.split("/").pop() ?? ""];
    if (known) {
      // Rotate the HDR so its sun sits at the theme's sun azimuth (rotationY turns it the opposite way).
      const hdrAz = (known.lon * Math.PI) / 180;
      const themeAz = Math.atan2(sunToward.x, sunToward.z);
      tex.rotationY = hdrAz - themeAz;
    }
    hdr = tex;
    sky.setEnabled(false);
    skybox = MeshBuilder.CreateBox("hdrSkybox", { size: SKY_RADIUS * 2 }, scene);
    const m = new PBRMaterial("hdrSkyMat", scene);
    m.backFaceCulling = false;
    m.reflectionTexture = tex;
    m.reflectionTexture.coordinatesMode = Texture.SKYBOX_MODE;
    m.microSurface = 1;
    m.disableLighting = true;
    m.fogEnabled = false;
    m.disableDepthWrite = true;
    if (night) m.environmentIntensity = nightLook.skyLevel / hdrLook(theme.envFile).envIntensity; // dim visible sky, IBL unchanged
    skyboxMat = m;
    skybox.material = m;
    skybox.infiniteDistance = true;
    skybox.applyFog = false;
    skybox.isPickable = false;
    skybox.alwaysSelectAsActiveMesh = true;
    skybox.receiveShadows = false;
    skybox.renderingGroupId = 0;
    useEnv(tex, "file");
    scene.environmentIntensity = hdrLook(theme.envFile).envIntensity * (theme.envIntensityScale ?? 1);
    return true;
  };

  const setup = async (): Promise<void> => {
    if (headless) return;
    try {
      if (theme.envFile && (await loadHdr(theme.envFile))) return;
      if (disposed) return;
      const file = await fetchEnvFile(ENV_FILE_URL);
      if (disposed) return;
      if (file) {
        fileUrl = URL.createObjectURL(new Blob([file]));
        const tex = CubeTexture.CreateFromPrefilteredData(fileUrl, scene, ".env");
        await new Promise<void>((resolve) => tex.onLoadObservable.addOnce(() => resolve()));
        if (disposed) {
          tex.dispose();
          return;
        }
        useEnv(tex, "file");
        return;
      }
      // The sky values are linear, so tell the probe it is a linear-space float texture.
      probe = new ReflectionProbe("skyProbe", PROBE_SIZE, scene, true, true, true);
      probe.renderList?.push(sky);
      probe.position.set(0, 2, 0);
      const cube = await buildProceduralEnvironment(scene, sky, probe, () => disposed);
      if (cube && !disposed) useEnv(cube, "procedural");
    } catch (e) {
      console.warn("[Environment] IBL setup failed, PBR falls back to light-only shading", e);
      probe?.dispose();
      probe = null;
      scene.ambientColor = new Color3(0.25, 0.28, 0.35);
    }
  };
  const ready = setup();

  const env: Environment = {
    night,
    sun,
    shadows,
    shadowCasterRange: casterRangeOf(graphics.shadows, shadows),
    paintEnvScale: hdrLook(theme.envFile).paintEnv,
    ready,
    envSource: () => source,
    reflectionEnv(): BaseTexture | null {
      if (disposed || !envTexture) return null;
      // Never the environment itself: a disposed car takes its textures along, and a scene whose environment is gone
      // throws in every frame (black screen). Only the HDR is in skybox mode; the others are already a cube lookup.
      envView ??= new CubeView(envTexture, scene, envTexture === hdr ? Texture.CUBIC_MODE : envTexture.coordinatesMode);
      return envView;
    },
    async bakeEnvironment(): Promise<ArrayBuffer | null> {
      if (source !== "procedural" || !envTexture) return null;
      return await bakeEnvFile(envTexture);
    },
    addShadowCasters(meshes: AbstractMesh[]): void {
      casterMeshes.push(...meshes);
      if (!shadows) return;
      for (const m of meshes) {
        // small car parts (rim, disc, caliper, glass, lights) are flagged out: they sit inside the body's shadow
        if (!(m.metadata as { noShadowCaster?: boolean } | null)?.noShadowCaster) shadows.addShadowCaster(m, true);
        m.receiveShadows = true; // cars/walls also receive; ground must be set by Track
      }
    },
    setSun(direction, color, intensity): void {
      if (night || disposed) return;
      sun.direction.set(direction[0], direction[1], direction[2]);
      sun.position.set(-direction[0] * 300, -direction[1] * 300, -direction[2] * 300);
      sun.diffuse.set(color[0], color[1], color[2]);
      sun.specular.set(color[0] * 0.22, color[1] * 0.22, color[2] * 0.22);
      sun.intensity = intensity;
    },
    setShadowCulling(on: boolean): void {
      shadowCullingOn = on;
      cascadeCulling?.setEnabled(on);
    },
    setShadowQuality(quality: ShadowQuality): void {
      shadows?.dispose();
      shadows = buildShadows(quality);
      env.shadows = shadows;
      env.shadowCasterRange = casterRangeOf(quality, shadows);
      if (!shadows) return;
      for (const m of casterMeshes) {
        if (m.isDisposed()) continue;
        if ((m.metadata as { noShadowCaster?: boolean } | null)?.noShadowCaster) continue;
        shadows.addShadowCaster(m, true);
      }
    },
    dispose(): void {
      disposed = true;
      shadows?.dispose();
      if (envTexture && scene.environmentTexture === envTexture) scene.environmentTexture = null;
      skybox?.dispose();
      skyboxMat?.dispose(false, false);
      envView?.destroy();
      envView = null;
      if (hdr) {
        if (scene.environmentTexture === hdr) scene.environmentTexture = null;
        hdr.dispose();
        envTexture = null;
      }
      probe?.dispose(); // also disposes the cube when it is the active environment
      if (envTexture && envTexture !== probe?.cubeTexture) envTexture.dispose();
      if (fileUrl) URL.revokeObjectURL(fileUrl);
      if (bakedUrl) URL.revokeObjectURL(bakedUrl);
      sky.material?.dispose();
      sky.dispose();
      fill.dispose();
      sun.dispose();
    },
  };
  return env;
}
