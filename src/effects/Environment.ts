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
import { HDRFiltering } from "@babylonjs/core/Materials/Textures/Filtering/hdrFiltering";
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { ReflectionProbe } from "@babylonjs/core/Probes/reflectionProbe";
import { RenderTargetTexture } from "@babylonjs/core/Materials/Textures/renderTargetTexture";
import { Scene } from "@babylonjs/core/scene";
import { ShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer";
import { TUNING } from "../config/tuning";

export interface Environment {
  sun: DirectionalLight;
  shadows: ShadowGenerator | null;
  addShadowCasters(meshes: AbstractMesh[]): void;
  /** Resolves once the image-based lighting is final (prefiltered probe or .env file). */
  ready: Promise<void>;
  /** Which source ended up as scene.environmentTexture ("none" until `ready`, and in headless). */
  envSource(): "none" | "file" | "procedural";
  /**
   * Dev tool: bakes the prefiltered procedural sky to .env bytes (RGBD PNG mips + spherical
   * harmonics). Save the result as public/assets/env/environment.env and it is used from then on.
   * Returns null when the procedural probe is not the active source (headless, or a file is in use).
   */
  bakeEnvironment(): Promise<ArrayBuffer | null>;
  dispose(): void;
}

// ---- look constants (authored as sRGB-ish display colours, converted to linear for the sky) ----
/** Direction the sunlight travels (sun sits at the opposite side, low over the horizon). */
const SUN_DIRECTION = new Vector3(-0.55, -0.4, -0.73).normalize();
const SKY_RADIUS = 900; // must stay below camera.maxZ and above the ground half-size
const HAZE: [number, number, number] = [0.93, 0.8, 0.68]; // horizon colour, also the fog colour
const MID: [number, number, number] = [0.66, 0.78, 0.92];
const ZENITH: [number, number, number] = [0.38, 0.56, 0.82];
const SUN_COLOR: [number, number, number] = [1.0, 0.8, 0.55];

// IBL source. If /assets/env/environment.env exists (a prefiltered Babylon .env, see
// Environment.bakeEnvironment) it is loaded with CubeTexture.CreateFromPrefilteredData; otherwise
// the procedural sky is rendered once into a ReflectionProbe cube and prefiltered on the GPU
// (HDRFiltering, the same GGX filtering HDRCubeTexture uses) so rough surfaces reflect blurred sky
// and smooth ones a sharp sky. The sky mesh is always used as the visible background.
const ENV_FILE_URL = "/assets/env/environment.env";
const ENV_MAGIC = [0x86, 0x16, 0x87, 0x96, 0xf6, 0xd6, 0x96, 0x36];
const PROBE_SIZE = 256;
const PREFILTER_SAMPLES = 1024;

const toLinear = (c: number): number => Math.pow(Math.max(c, 0), 2.2);
const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
const smooth = (t: number): number => {
  const x = Math.min(Math.max(t, 0), 1);
  return x * x * (3 - 2 * x);
};

function createSky(scene: Scene, sunToward: Vector3): Mesh {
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

const nextRender = (scene: Scene): Promise<void> =>
  new Promise((resolve) => {
    scene.onAfterRenderObservable.addOnce(() => resolve());
  });

/**
 * Renders the sky into the probe until it has certainly been drawn (WebGPU creates pipelines
 * asynchronously and skips draws until they exist; a RENDER_ONCE probe would capture an empty cube),
 * then freezes it, computes the diffuse spherical harmonics and prefilters the specular mips.
 */
async function buildProceduralEnvironment(scene: Scene, sky: Mesh, probe: ReflectionProbe, isDisposed: () => boolean): Promise<BaseTexture | null> {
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
          for (let y = 0; y < width; y++) out.set(data.subarray(y * rowLen, (y + 1) * rowLen), (width - 1 - y) * rowLen);
          return out;
        };
      }
      const value = Reflect.get(target, prop, target) as unknown;
      return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });
  return await EnvironmentTextureTools.CreateEnvTextureAsync(flipped);
}

export function createEnvironment(scene: Scene): Environment {
  const sunToward = SUN_DIRECTION.scale(-1);
  const hazeLinear = new Color3(toLinear(HAZE[0]), toLinear(HAZE[1]), toLinear(HAZE[2]));

  scene.clearColor = new Color4(hazeLinear.r, hazeLinear.g, hazeLinear.b, 1);

  // --- sky ---
  const sky = createSky(scene, sunToward);

  // --- fog toward the horizon colour ---
  scene.fogMode = Scene.FOGMODE_EXP2;
  scene.fogColor = hazeLinear.clone();
  scene.fogDensity = 0.0013;

  // --- lights ---
  const sun = new DirectionalLight("sun", SUN_DIRECTION.clone(), scene);
  sun.diffuse = new Color3(1.0, 0.8, 0.58);
  sun.specular = new Color3(0.22, 0.18, 0.14);
  sun.intensity = 2.0;
  sun.position = sunToward.scale(300);

  const fill = new HemisphericLight("fill", new Vector3(0, 1, 0), scene);
  fill.diffuse = new Color3(0.55, 0.7, 1.0);
  fill.groundColor = new Color3(0.42, 0.34, 0.26);
  fill.specular = Color3.Black();
  fill.intensity = 0.55;

  // --- shadows ---
  let shadows: ShadowGenerator | null = null;
  if (TUNING.graphics.shadows) {
    try {
      const csm = new CascadedShadowGenerator(TUNING.graphics.shadowMapSize, sun);
      csm.numCascades = 4;
      csm.lambda = 0.85;
      csm.stabilizeCascades = true;
      csm.shadowMaxZ = 260;
      csm.cascadeBlendPercentage = 0.1;
      csm.depthClamp = true;
      csm.bias = 0.0015;
      csm.normalBias = 0.02;
      csm.usePercentageCloserFiltering = true;
      csm.filteringQuality = ShadowGenerator.QUALITY_MEDIUM;
      csm.darkness = 0.15;
      shadows = csm;
    } catch (e) {
      console.warn("[Environment] CascadedShadowGenerator unavailable, using ShadowGenerator", e);
      try {
        const sg = new ShadowGenerator(TUNING.graphics.shadowMapSize, sun);
        sg.usePercentageCloserFiltering = true;
        sg.bias = 0.002;
        sg.normalBias = 0.02;
        sg.darkness = 0.15;
        shadows = sg;
      } catch (e2) {
        console.warn("[Environment] shadows disabled", e2);
        shadows = null;
      }
    }
  }

  // --- image-based lighting for PBR (car paint) ---
  const engine = scene.getEngine();
  const headless = engine.getClassName() === "NullEngine"; // sim: nothing to render or load
  let disposed = false;
  let probe: ReflectionProbe | null = null;
  let envTexture: BaseTexture | null = null;
  let source: "none" | "file" | "procedural" = "none";
  let fileUrl: string | null = null;

  const useEnv = (tex: BaseTexture, src: "file" | "procedural"): void => {
    envTexture = tex;
    source = src;
    scene.environmentTexture = tex;
    scene.environmentIntensity = 0.5;
    scene.markAllMaterialsAsDirty(Constants.MATERIAL_TextureDirtyFlag); // spherical harmonics / lod info changed
  };

  const setup = async (): Promise<void> => {
    if (headless) return;
    try {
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

  return {
    sun,
    shadows,
    ready,
    envSource: () => source,
    async bakeEnvironment(): Promise<ArrayBuffer | null> {
      if (source !== "procedural" || !envTexture) return null;
      return await bakeEnvFile(envTexture);
    },
    addShadowCasters(meshes: AbstractMesh[]): void {
      if (!shadows) return;
      for (const m of meshes) {
        shadows.addShadowCaster(m, true);
        m.receiveShadows = true; // cars/walls also receive; ground must be set by Track
      }
    },
    dispose(): void {
      disposed = true;
      shadows?.dispose();
      if (envTexture && scene.environmentTexture === envTexture) scene.environmentTexture = null;
      probe?.dispose(); // also disposes the cube when it is the active environment
      if (envTexture && envTexture !== probe?.cubeTexture) envTexture.dispose();
      if (fileUrl) URL.revokeObjectURL(fileUrl);
      sky.material?.dispose();
      sky.dispose();
      fill.dispose();
      sun.dispose();
    },
  };
}
