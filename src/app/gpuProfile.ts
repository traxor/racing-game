// Reads the GpuProfile (app/gpuQuirks.ts) from the browser. Browser only: main.ts calls it before the engine exists
// (WebGPU adapter) and after (WebGL context strings).
import type { GpuProfile } from "./gpuQuirks";
import { parseBrowser } from "./gpuQuirks";

interface AdapterLike {
  info?: { vendor?: string; architecture?: string; device?: string; description?: string };
  features?: Iterable<string>;
  limits?: object;
}

/** `?gpu=<vendor>/<architecture>` overrides the two fields (testing rules without the hardware). */
function applyGpuFlag(p: GpuProfile, flag: string | null | undefined): GpuProfile {
  if (!flag) return p;
  const [vendor, architecture = ""] = flag.split("/");
  return { ...p, vendor: (vendor ?? "").toLowerCase(), architecture: architecture.toLowerCase() };
}

const ua = (): string => (typeof navigator === "undefined" ? "" : navigator.userAgent);

/** WebGPU: the adapter's info, features and limits. null when WebGPU or an adapter is unavailable. */
export async function readWebGpuProfile(flag?: string | null): Promise<GpuProfile | null> {
  try {
    const gpu = (navigator as unknown as { gpu?: { requestAdapter(): Promise<AdapterLike | null> } }).gpu;
    const adapter = await gpu?.requestAdapter();
    if (!adapter) return null;
    const limits: Record<string, number> = {};
    // GPUSupportedLimits exposes its values as prototype getters: for..in walks them
    if (adapter.limits)
      for (const k in adapter.limits) {
        const v = (adapter.limits as Record<string, unknown>)[k];
        if (typeof v === "number") limits[k] = v;
      }
    const info = adapter.info ?? {};
    return applyGpuFlag(
      {
        api: "webgpu",
        vendor: info.vendor ?? "",
        architecture: info.architecture ?? "",
        device: info.device ?? "",
        description: info.description ?? "",
        features: adapter.features ? [...adapter.features].sort() : [],
        limits,
        browser: parseBrowser(ua()),
      },
      flag,
    );
  } catch (e) {
    console.warn("[gpu] could not read the WebGPU adapter", e);
    return null;
  }
}

interface GlEngineLike {
  getGlInfo(): { vendor: string; renderer: string; version: string };
  getCaps(): {
    maxTextureSize: number;
    maxCubemapTextureSize: number;
    maxRenderTextureSize: number;
    maxVertexAttribs: number;
    maxVaryingVectors: number;
    maxFragmentUniformVectors: number;
    maxVertexUniformVectors: number;
    maxCombinedTexturesImageUnits: number;
    maxTexturesImageUnits: number;
    maxSamples?: number;
  };
}

/** WebGL2: the unmasked renderer strings (vendor / description) and a few engine caps as limits. */
export function readWebGlProfile(engine: GlEngineLike, flag?: string | null): GpuProfile {
  const info = engine.getGlInfo();
  const c = engine.getCaps();
  const limits: Record<string, number> = {
    maxTextureSize: c.maxTextureSize,
    maxCubemapTextureSize: c.maxCubemapTextureSize,
    maxRenderTextureSize: c.maxRenderTextureSize,
    maxVertexAttribs: c.maxVertexAttribs,
    maxVaryingVectors: c.maxVaryingVectors,
    maxFragmentUniformVectors: c.maxFragmentUniformVectors,
    maxVertexUniformVectors: c.maxVertexUniformVectors,
    maxTextureImageUnits: c.maxTexturesImageUnits,
    maxSamples: c.maxSamples ?? 0,
  };
  return applyGpuFlag(
    {
      api: "webgl2",
      vendor: (info.vendor ?? "").toLowerCase(),
      architecture: "",
      device: "",
      description: info.renderer ?? "",
      features: [],
      limits,
      browser: parseBrowser(ua()),
    },
    flag,
  );
}
