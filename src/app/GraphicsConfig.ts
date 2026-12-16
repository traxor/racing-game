// GraphicsConfig: the resolved graphics flags for one race/scene. Built from a preset, the user's
// overrides (Settings) and debug URL flags; passed into Environment / PostProcessing / Particles /
// Scenery / Water. Nothing reads graphics flags from a global. Every key must change the rendering;
// the menu (ui/menu/settingsView.ts) shows all of them except preset/post.

export type GraphicsPreset = "low" | "medium" | "high" | "ultra";
export type ShadowQuality = "off" | "low" | "medium" | "high" | "ultra";
export type AntiAliasing = "off" | "fxaa" | "msaa" | "taa";
/** low: static environment (IBL) reflections only; medium: + a dynamic cube probe on the cars (road, trees, other
 *  cars in the paint; 128 px, every 3rd frame); high: probe at 256 px every frame + screen-space reflections. */
export type ReflectionQuality = "low" | "medium" | "high";

/** Car reflection probe (src/effects/CarReflectionProbe.ts) per reflection quality; low has none. */
export const CAR_PROBE_SETTINGS: Record<Exclude<ReflectionQuality, "low">, { size: number; every: number }> = {
  medium: { size: 128, every: 3 },
  high: { size: 256, every: 1 },
};
/** low: IBL + depth tint; high: planar mirror reflection (resolution ratio: WATER_REFLECTION_RATIO). */
export type WaterQuality = "low" | "high";
export type TextureQuality = "low" | "high";
/** Snow maps (theme.weather.snow): screen-space snow overlay (effects/Snowfall.ts), layer counts in TUNING.weather.snow.layers. */
export type SnowfallQuality = "off" | "low" | "high";
/** Rain maps (theme.weather.rain, v31 WP5): the rain overlay (effects/Rainfall.ts, layer counts in TUNING.weather.rain.layers) and the
 *  tyre spray. low: light streaks, light spray, no lens; medium / high: more layers and spray (the lens droplets are `rainLens`). */
export type RainQuality = "off" | "low" | "medium" | "high";
/** Visible body damage on the race cars (v35, docs/PLAN-v35-car-damage.md). off: undamaged cars, no damage geometry; low:
 *  the car's own vertices only (no added vertices, no paint wear, fewer flying parts); high: added vertices for crisper folds.
 *  The toggle applies live; the vertex density from the next race. Touch devices always use the low geometry. */
export type CarDamageQuality = "off" | "low" | "high";

export interface GraphicsConfig {
  preset: GraphicsPreset;
  shadows: ShadowQuality;
  antiAliasing: AntiAliasing;
  ssao: boolean;
  reflections: ReflectionQuality;
  waterQuality: WaterQuality;
  bloom: boolean;
  motionBlur: boolean;
  /** Sun light shafts (volumetric light scattering). */
  lightShafts: boolean;
  /** Depth-based aerial perspective + height fog post-process (otherwise flat scene fog). */
  atmosphere: boolean;
  gpuParticles: boolean;
  /** Tyre skid marks on the road. */
  skidMarks: boolean;
  /** Decorative trees/bushes/rocks multiplier, 0..1.5 (solid obstacles inside the boundary always exist). */
  foliageDensity: number;
  /** Grass/flowers/ferns multiplier, 0..1.5; 0 = no grass. Also scales the grass draw distance. */
  grassDensity: number;
  /** Draw-distance multiplier, 0.5..1.5: scenery visible distances, LOD switch, camera far plane. */
  drawDistance: number;
  /** Hardware scaling: 1 = native, 0.5 = half resolution (upscaled with FSR1 below 1). */
  renderScale: number;
  /** Dynamic resolution: a governor lowers the render scale (down to 0.7x of it) while frames miss vsync and
   *  restores it with headroom (app/dynamicResolution.ts). Live toggle, purely visual. */
  dynamicResolution: boolean;
  /** Texture filtering (anisotropy) and generated atlas resolution. */
  textureQuality: TextureQuality;
  /** Night maps only (theme.night): real spot lights for the headlights of the cars nearest the camera, 0..4 (the
   *  player car first). The rest show emissive lenses and a fake light pool. See NIGHT_LIGHT_SLOTS. */
  nightCarLights: number;
  /** Snow maps only: the snow overlay (depth layers per setting; "off" builds no pass). */
  snowfall: SnowfallQuality;
  /** Snow maps only: whitens the upward faces of trees, rocks and logs (scenery/SnowCoverPlugin.ts). Live toggle. */
  snowCover: boolean;
  /** Rain maps only: the rain overlay, tyre spray and mist ("off" builds no pass; the wet road look stays). */
  rain: RainQuality;
  /** Rain maps only: droplets on the lens that build up at low speed and blow off at speed (needs `rain` above "low"). */
  rainLens: boolean;
  /** v35: visible body damage on the race cars (see CarDamageQuality). */
  carDamage: CarDamageQuality;
  /** Post-processing pipeline at all (debug ?off=post). */
  post: boolean;
}

export const GRAPHICS_PRESETS: Record<GraphicsPreset, GraphicsConfig> = {
  low: {
    preset: "low",
    shadows: "low",
    antiAliasing: "fxaa",
    ssao: false,
    reflections: "low",
    waterQuality: "low",
    bloom: false,
    motionBlur: false,
    lightShafts: false,
    atmosphere: false,
    gpuParticles: false,
    skidMarks: false,
    foliageDensity: 0.35,
    grassDensity: 0,
    drawDistance: 0.6,
    renderScale: 0.7,
    dynamicResolution: true,
    textureQuality: "low",
    nightCarLights: 0,
    snowfall: "low",
    snowCover: false,
    rain: "low",
    rainLens: false,
    carDamage: "low",
    post: true,
  },
  medium: {
    preset: "medium",
    shadows: "medium",
    antiAliasing: "fxaa",
    ssao: false,
    reflections: "medium",
    waterQuality: "low",
    bloom: true,
    motionBlur: false,
    lightShafts: false,
    atmosphere: true,
    gpuParticles: true,
    skidMarks: true,
    foliageDensity: 0.7,
    grassDensity: 0.5,
    drawDistance: 0.85,
    renderScale: 1,
    dynamicResolution: true,
    textureQuality: "high",
    nightCarLights: 2,
    snowfall: "high",
    snowCover: true,
    rain: "medium",
    rainLens: true,
    carDamage: "high",
    post: true,
  },
  high: {
    preset: "high",
    shadows: "high",
    antiAliasing: "taa",
    ssao: true,
    reflections: "medium",
    waterQuality: "high",
    bloom: true,
    motionBlur: true,
    lightShafts: true,
    atmosphere: true,
    gpuParticles: true,
    skidMarks: true,
    foliageDensity: 1,
    grassDensity: 1,
    drawDistance: 1,
    renderScale: 1,
    dynamicResolution: false,
    textureQuality: "high",
    nightCarLights: 3,
    snowfall: "high",
    snowCover: true,
    rain: "high",
    rainLens: true,
    carDamage: "high",
    post: true,
  },
  ultra: {
    preset: "ultra",
    shadows: "ultra",
    antiAliasing: "taa",
    ssao: true,
    reflections: "high",
    waterQuality: "high",
    bloom: true,
    motionBlur: true,
    lightShafts: true,
    atmosphere: true,
    gpuParticles: true,
    skidMarks: true,
    foliageDensity: 1.4,
    grassDensity: 1.4,
    drawDistance: 1.3,
    renderScale: 1,
    dynamicResolution: false,
    textureQuality: "high",
    nightCarLights: 3,
    snowfall: "high",
    snowCover: true,
    rain: "high",
    rainLens: true,
    carDamage: "high",
    post: true,
  },
};

/** Option lists of the enum keys (Settings sanitising and the menu). */
export const GRAPHICS_ENUMS = {
  shadows: ["off", "low", "medium", "high", "ultra"],
  antiAliasing: ["off", "fxaa", "msaa", "taa"],
  reflections: ["low", "medium", "high"],
  waterQuality: ["low", "high"],
  textureQuality: ["low", "high"],
  snowfall: ["off", "low", "high"],
  rain: ["off", "low", "medium", "high"],
  carDamage: ["off", "low", "high"],
} as const satisfies Partial<Record<keyof GraphicsConfig, readonly string[]>>;

/** Ranges of the numeric keys (Settings clamps stored values into them; the menu sliders use them). */
export const GRAPHICS_RANGES = {
  foliageDensity: [0, 1.5],
  grassDensity: [0, 1.5],
  drawDistance: [0.5, 1.5],
  renderScale: [0.5, 1],
  nightCarLights: [0, 4],
} as const satisfies Partial<Record<keyof GraphicsConfig, readonly [number, number]>>;

export interface ShadowSettings {
  mapSize: number;
  cascades: number;
  /** ShadowGenerator.QUALITY_LOW/MEDIUM/HIGH as 0/1/2 (PCF taps). */
  filtering: 0 | 1 | 2;
  /** CSM shadowMaxZ, metres. */
  maxZ: number;
  /** Scenery chunks within this horizontal distance of the camera cast shadows, metres. */
  casterRange: number;
  /** Contact-hardening soft shadows (Babylon PCSS): sharp at the contact, softer with distance from the caster.
   *  Light size as a fraction of the shadow map (UV); 0 = plain PCF. Off everywhere: measured on ultra (Pinewood, 3200x1800,
   *  4096 map, 4 cascades) it cut WebGPU from 49.7 to 20.7 fps and WebGL from 35.7 to 10.3 fps (blocker search per pixel). */
  contactHardening: number;
}

/** Shadow map size, cascades, filtering and range per quality. */
export const SHADOW_SETTINGS: Record<Exclude<ShadowQuality, "off">, ShadowSettings> = {
  low: { mapSize: 1024, cascades: 2, filtering: 0, maxZ: 90, casterRange: 70, contactHardening: 0 },
  medium: { mapSize: 2048, cascades: 3, filtering: 1, maxZ: 130, casterRange: 100, contactHardening: 0 },
  high: { mapSize: 2048, cascades: 4, filtering: 1, maxZ: 150, casterRange: 110, contactHardening: 0 },
  ultra: { mapSize: 4096, cascades: 4, filtering: 2, maxZ: 220, casterRange: 170, contactHardening: 0 },
};

/** Planar water reflection: render-target size as a fraction of the screen, by preset (waterQuality "high"). */
export const WATER_REFLECTION_RATIO: Record<GraphicsPreset, number> = { low: 0.25, medium: 0.35, high: 0.5, ultra: 1 };

/** Texture anisotropy per textureQuality. */
export const ANISOTROPY: Record<TextureQuality, number> = { low: 2, high: 8 };

/**
 * Night maps: real (unshadowed) lights besides the moon (sun) and the fill, shared by the car headlight spots and the
 * effect point lights (explosions, muzzle flashes, missile exhaust). The cap is WebGPU's 12 uniform buffers per shader
 * stage: every PBR material already binds uniforms, internals, scene, mesh, cascades0 and one buffer per light, so 5
 * slots + sun + fill = 12. Clustered lights (one buffer for many lights) were ruled out: they add a varying to every PBR
 * material, and the kerb / line / wheel-rim materials already use all 16 on high/ultra (frame goes black).
 * Effect lights = max(1, NIGHT_LIGHT_SLOTS - nightCarLights), at most 4; the low preset keeps only the one day light.
 */
export const NIGHT_LIGHT_SLOTS = 5;

/** Debug URL flags (?off=ssao,bloom,...) turn individual features off on top of everything. */
export function applyOffFlags(cfg: GraphicsConfig, off: readonly string[]): GraphicsConfig {
  const out: GraphicsConfig = { ...cfg };
  for (const key of off) {
    if (key === "shadows") out.shadows = "off";
    else if (key === "antiAliasing" || key === "aa") out.antiAliasing = "off";
    else if (key === "msaa" || key === "taa") {
      if (out.antiAliasing === key) out.antiAliasing = "fxaa";
    } else if (key === "reflections" || key === "probe") out.reflections = "low";
    else if (key === "ssr") {
      if (out.reflections === "high") out.reflections = "medium";
    } else if (key === "water" || key === "waterQuality") out.waterQuality = "low";
    else if (key === "sceneryDensity" || key === "scenery" || key === "foliageDensity" || key === "foliage") {
      out.foliageDensity = 0;
      if (key === "scenery") out.grassDensity = 0;
    } else if (key === "grass" || key === "grassDensity") out.grassDensity = 0;
    else if (key === "textureQuality" || key === "textures") out.textureQuality = "low";
    else if (key === "renderScale" || key === "fsr") out.renderScale = 1;
    else if (key === "nightCarLights" || key === "carLights") out.nightCarLights = 0;
    else if (key === "dynres") out.dynamicResolution = false;
    else if (key === "snow" || key === "snowfall") out.snowfall = "off";
    else if (key === "rain") out.rain = "off";
    else if (key === "carDamage" || key === "damage") out.carDamage = "off";
    else if (key in out && typeof (out as unknown as Record<string, unknown>)[key] === "boolean") {
      (out as unknown as Record<string, boolean>)[key] = false;
    }
  }
  return out;
}

/** Headless sim: nothing visual. */
export const HEADLESS_GRAPHICS: GraphicsConfig = {
  ...GRAPHICS_PRESETS.low,
  shadows: "off",
  bloom: false,
  gpuParticles: false,
  foliageDensity: 0,
  grassDensity: 0,
  post: false,
  renderScale: 1,
  skidMarks: false,
  nightCarLights: 0,
  snowfall: "off",
  snowCover: false,
  rain: "off",
  rainLens: false,
  carDamage: "off",
};
