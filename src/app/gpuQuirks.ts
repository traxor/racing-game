// GPU quirks (pure): a plain description of the GPU the renderer runs on, static rules and learned workarounds that
// turn graphics features off on GPUs that cannot (or did not) run them. resolveGraphics (Settings.ts) layers the result
// between the preset and the user's explicit overrides. No DOM, no Babylon: the browser reads the profile in gpuProfile.ts.
import type { GraphicsConfig } from "./GraphicsConfig";

export interface GpuProfile {
  api: "webgpu" | "webgl2";
  vendor: string;
  architecture: string;
  device: string;
  description: string;
  features: string[];
  limits: Record<string, number>;
  /** "Chrome/143", "Safari/26": the browser and its major version, from the user agent. */
  browser: string;
}

export interface GpuQuirkMatch {
  api?: GpuProfile["api"];
  vendor?: RegExp;
  architecture?: RegExp;
  /** Every listed limit must be known AND below the value (an unknown limit never matches). */
  limitBelow?: Record<string, number>;
  /** The profile lacks this feature. */
  missingFeature?: string;
}

export interface GpuQuirkRule {
  id: string;
  match: GpuQuirkMatch;
  overrides: Partial<GraphicsConfig>;
  reason: string;
}

/** What the fallback learned for one GPU key (stored in UserSettings.gpuWorkarounds). */
export interface GpuWorkaround {
  key: string;
  overrides: Partial<GraphicsConfig>;
  /** WebGPU is broken on this GPU: the "auto" renderer picks WebGL. */
  webgl?: boolean;
  reason: string;
}

/**
 * Static rules. Only limit-based ones, justified by documented limits; vendor rules are added when a bug is confirmed
 * (the learned workarounds cover the unknown ones).
 */
export const GPU_QUIRK_RULES: readonly GpuQuirkRule[] = [
  {
    id: "few-uniform-buffers",
    match: { api: "webgpu", limitBelow: { maxUniformBuffersPerShaderStage: 12 } },
    overrides: { nightCarLights: 0 },
    reason: "Needs 12 uniform buffers per shader stage for the night lights (see NIGHT_LIGHT_SLOTS)",
  },
  {
    id: "few-varyings",
    match: { api: "webgpu", limitBelow: { maxInterStageShaderVariables: 16 } },
    overrides: { ssao: false, motionBlur: false },
    reason: "Needs 16 inter-stage variables for ambient occlusion and motion blur",
  },
];

export const MAX_WORKAROUNDS = 8;

/** "Chrome/143" style browser id (name + major version) from a user agent string. */
export function parseBrowser(ua: string): string {
  const pick = (re: RegExp, name: string): string | null => {
    const m = re.exec(ua);
    return m ? `${name}/${m[1]}` : null;
  };
  return (
    pick(/EdgA?\/(\d+)/, "Edge") ??
    pick(/Firefox\/(\d+)/, "Firefox") ??
    pick(/SamsungBrowser\/(\d+)/, "Samsung") ??
    pick(/(?:Chrome|CriOS)\/(\d+)/, "Chrome") ??
    pick(/Version\/(\d+)[^]*Safari/, "Safari") ??
    "unknown/0"
  );
}

/** The key learned workarounds are stored under: api | vendor | architecture | browser major, lowercased. */
export function gpuKey(p: GpuProfile): string {
  const major = /\/(\d+)/.exec(p.browser)?.[1] ?? "0";
  return `${p.api}|${p.vendor}|${p.architecture}|${major}`.toLowerCase();
}

export function ruleMatches(p: GpuProfile, m: GpuQuirkMatch): boolean {
  if (m.api && p.api !== m.api) return false;
  if (m.vendor && !m.vendor.test(p.vendor)) return false;
  if (m.architecture && !m.architecture.test(p.architecture)) return false;
  if (m.limitBelow) {
    for (const [k, v] of Object.entries(m.limitBelow)) {
      const have = p.limits[k];
      if (typeof have !== "number" || !(have < v)) return false;
    }
  }
  if (m.missingFeature && p.features.includes(m.missingFeature)) return false;
  return true;
}

export interface ResolvedQuirks {
  overrides: Partial<GraphicsConfig>;
  /** Why each key is overridden (the settings view shows it). */
  reasons: Partial<Record<keyof GraphicsConfig, string>>;
  /** A learned workaround says WebGPU is broken on this GPU. */
  webgl: boolean;
}

export const NO_QUIRKS: ResolvedQuirks = { overrides: {}, reasons: {}, webgl: false };

/** Static rules first, then the learned workarounds for this profile's key (later wins). No profile = no quirks. */
export function resolveQuirks(
  profile: GpuProfile | null,
  rules: readonly GpuQuirkRule[],
  learned: readonly GpuWorkaround[],
): ResolvedQuirks {
  if (!profile) return NO_QUIRKS;
  const overrides: Record<string, unknown> = {};
  const reasons: Record<string, string> = {};
  let webgl = false;
  const add = (o: Partial<GraphicsConfig>, reason: string): void => {
    for (const [k, v] of Object.entries(o)) {
      overrides[k] = v;
      reasons[k] = reason;
    }
  };
  for (const rule of rules) if (ruleMatches(profile, rule.match)) add(rule.overrides, rule.reason);
  const key = gpuKey(profile);
  for (const w of learned) {
    if (w.key !== key) continue;
    add(w.overrides, w.reason);
    if (w.webgl) webgl = true;
  }
  return { overrides: overrides as Partial<GraphicsConfig>, reasons: reasons as ResolvedQuirks["reasons"], webgl };
}

/** Adds / merges a learned workaround for `key` (overrides merge, webgl sticks); keeps the newest MAX_WORKAROUNDS. */
export function withWorkaround(
  list: readonly GpuWorkaround[],
  key: string,
  overrides: Partial<GraphicsConfig>,
  reason: string,
  webgl = false,
): GpuWorkaround[] {
  const prev = list.find((w) => w.key === key);
  const merged: GpuWorkaround = {
    key,
    overrides: { ...prev?.overrides, ...overrides },
    reason,
    ...(webgl || prev?.webgl ? { webgl: true } : {}),
  };
  return [...list.filter((w) => w.key !== key), merged].slice(-MAX_WORKAROUNDS);
}
