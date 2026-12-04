// GraphicsConfig: the resolved graphics flags for one race/scene. Built from a preset, the user's
// overrides (Settings) and debug URL flags; passed into Environment / PostProcessing / Particles /
// Scenery. Nothing reads graphics flags from a global.

export type GraphicsPreset = "low" | "medium" | "high" | "ultra";
export type ShadowQuality = "off" | "low" | "medium" | "high";
export type AntiAliasing = "off" | "fxaa" | "msaa";

export interface GraphicsConfig {
  preset: GraphicsPreset;
  shadows: ShadowQuality;
  ssao: boolean;
  bloom: boolean;
  motionBlur: boolean;
  antiAliasing: AntiAliasing;
  gpuParticles: boolean;
  /** Scenery instance multiplier, 0..1.5. */
  sceneryDensity: number;
  /** Grass tufts near the road. */
  grass: boolean;
  /** Hardware scaling: 1 = native, 0.5 = half resolution. */
  renderScale: number;
  /** Tyre skid marks on the road. */
  skidMarks: boolean;
  /** Post-processing pipeline at all (debug ?off=post). */
  post: boolean;
}

export const GRAPHICS_PRESETS: Record<GraphicsPreset, GraphicsConfig> = {
  low: {
    preset: "low", shadows: "low", ssao: false, bloom: false, motionBlur: false, antiAliasing: "fxaa",
    gpuParticles: false, sceneryDensity: 0.4, grass: false, renderScale: 0.75, skidMarks: false, post: true,
  },
  medium: {
    preset: "medium", shadows: "medium", ssao: false, bloom: true, motionBlur: false, antiAliasing: "fxaa",
    gpuParticles: true, sceneryDensity: 0.7, grass: true, renderScale: 1, skidMarks: true, post: true,
  },
  high: {
    preset: "high", shadows: "high", ssao: true, bloom: true, motionBlur: true, antiAliasing: "msaa",
    gpuParticles: true, sceneryDensity: 1, grass: true, renderScale: 1, skidMarks: true, post: true,
  },
  ultra: {
    preset: "ultra", shadows: "high", ssao: true, bloom: true, motionBlur: true, antiAliasing: "msaa",
    gpuParticles: true, sceneryDensity: 1.5, grass: true, renderScale: 1, skidMarks: true, post: true,
  },
};

/** Shadow map size and cascade count per quality. */
export const SHADOW_SETTINGS: Record<Exclude<ShadowQuality, "off">, { mapSize: number; cascades: number }> = {
  low: { mapSize: 1024, cascades: 2 },
  medium: { mapSize: 2048, cascades: 3 },
  high: { mapSize: 2048, cascades: 4 },
};

/** Debug URL flags (?off=ssao,bloom,...) turn individual features off on top of everything. */
export function applyOffFlags(cfg: GraphicsConfig, off: readonly string[]): GraphicsConfig {
  const out: GraphicsConfig = { ...cfg };
  for (const key of off) {
    if (key === "shadows") out.shadows = "off";
    else if (key === "antiAliasing" || key === "msaa") out.antiAliasing = "fxaa";
    else if (key === "sceneryDensity" || key === "scenery") out.sceneryDensity = 0;
    else if (key in out && typeof (out as unknown as Record<string, unknown>)[key] === "boolean") {
      (out as unknown as Record<string, boolean>)[key] = false;
    }
  }
  return out;
}

/** Headless sim: nothing visual. */
export const HEADLESS_GRAPHICS: GraphicsConfig = {
  ...GRAPHICS_PRESETS.low,
  shadows: "off", bloom: false, gpuParticles: false, sceneryDensity: 0, grass: false, post: false,
};
