// Settings: load/save UserSettings (localStorage, versioned) and resolve them, plus the debug
// URL flags, into the GraphicsConfig for a race.
import { accountStore, activeAccount, deviceStore } from "./playerStore";
import { deviceSettings } from "./settingScope";
import { DEFAULT_SETTINGS, DEFAULT_TOUCH_SETTINGS } from "./AppState";
import { isAvatarId, sanitizeAvatar } from "../race/avatars";
import { classDefaultLook, lookForClass, migrateCarColor, sameLook, sanitizeCarLook } from "../vehicle/carLook";
import type { CarLook } from "../vehicle/carLook";
import type { DamageNumbersSetting, MinimapSetting, TouchSettings, TrackSort, UserSettings } from "./AppState";
import { GRAPHICS_ENUMS, GRAPHICS_PRESETS, GRAPHICS_RANGES, applyOffFlags } from "./GraphicsConfig";
import type { GraphicsConfig, GraphicsPreset } from "./GraphicsConfig";
import { GPU_QUIRK_RULES, MAX_WORKAROUNDS, NO_QUIRKS, resolveQuirks } from "./gpuQuirks";
import type { GpuProfile, GpuWorkaround, ResolvedQuirks } from "./gpuQuirks";
import { sanitizeKeyBindings } from "../input/keymap";
import { sanitizeVibration } from "../input/rumbleSetting";
import { sanitizeBotCount, sanitizeBotDifficulty } from "../race/botField";
import { CAR_CLASSES, DEFAULT_CAR_CLASS, isCarClassId } from "../vehicle/CarClass";
import type { CarClassId } from "../vehicle/CarClass";
import { DEFAULT_CAR_COLOR, parseLinearColor } from "../vehicle/paintSwatches";

export const SETTINGS_STORAGE_KEY = "racing-game.settings";

function defaults(): UserSettings {
  return structuredClone(DEFAULT_SETTINGS);
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isUnit = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1;

/** Types of the overridable GraphicsConfig keys (everything but preset/post), from the presets. */
const OVERRIDE_KEYS = Object.keys(GRAPHICS_PRESETS.high).filter((k) => k !== "preset" && k !== "post");

const ENUMS: Record<string, readonly string[]> = GRAPHICS_ENUMS;
const RANGES: Record<string, readonly [number, number]> = GRAPHICS_RANGES;

/** Keys a learned workaround may set: the user-overridable ones plus `post`. */
const QUIRK_KEYS = [...OVERRIDE_KEYS, "post"];

function sanitizeKeys(raw: unknown, keys: readonly string[]): Record<string, unknown> | null {
  if (!isObject(raw)) return null;
  const out: Record<string, unknown> = {};
  const sample = GRAPHICS_PRESETS.high as unknown as Record<string, unknown>;
  for (const key of keys) {
    if (!(key in raw)) continue;
    const v = raw[key];
    const expected = sample[key];
    if (typeof expected === "boolean" && typeof v === "boolean") out[key] = v;
    else if (typeof expected === "number" && typeof v === "number" && Number.isFinite(v)) {
      const r = RANGES[key];
      const c = r ? Math.min(Math.max(v, r[0]), r[1]) : v;
      out[key] = key === "nightCarLights" ? Math.round(c) : c;
    } else if (key in ENUMS && typeof v === "string" && ENUMS[key]!.includes(v)) out[key] = v;
    // anything else (wrong type, unknown value) is dropped
  }
  return out;
}

function sanitizeOverrides(raw: unknown): UserSettings["graphicsOverrides"] | null {
  return sanitizeKeys(raw, OVERRIDE_KEYS) as UserSettings["graphicsOverrides"] | null;
}

/** Learned GPU workarounds: malformed entries are dropped, overrides keep only known keys with valid values, capped. */
export function sanitizeWorkarounds(raw: unknown): GpuWorkaround[] {
  if (!Array.isArray(raw)) return [];
  const out: GpuWorkaround[] = [];
  for (const e of raw) {
    if (!isObject(e) || typeof e.key !== "string" || e.key === "" || e.key.length > 200) continue;
    const overrides = sanitizeKeys(e.overrides, QUIRK_KEYS) as GpuWorkaround["overrides"] | null;
    if (!overrides) continue;
    const reason = typeof e.reason === "string" ? e.reason.slice(0, 200) : "";
    const webgl = e.webgl === true;
    if (Object.keys(overrides).length === 0 && !webgl) continue;
    if (out.some((w) => w.key === e.key)) continue;
    out.push({ key: e.key, overrides, reason, ...(webgl ? { webgl: true } : {}) });
  }
  return out.slice(-MAX_WORKAROUNDS);
}

const inRange = (v: unknown, lo: number, hi: number, fallback: number): number =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;

/** Touch settings: every field falls back on its own (a missing or invalid value never discards the rest). */
export function sanitizeTouch(raw: unknown): TouchSettings {
  const D = DEFAULT_TOUCH_SETTINGS;
  const o = isObject(raw) ? raw : {};
  const oneOf = <T extends string>(v: unknown, all: readonly T[], d: T): T => (all.includes(v as T) ? (v as T) : d);
  const bool = (v: unknown, d: boolean): boolean => (typeof v === "boolean" ? v : d);
  return {
    mode: oneOf(o.mode, ["auto", "on", "off"], D.mode),
    autoAccelerate: bool(o.autoAccelerate, D.autoAccelerate),
    sensitivity: inRange(o.sensitivity, 0.5, 1.5, D.sensitivity),
    scheme: oneOf(o.scheme, ["joystick", "pedals"], D.scheme),
    pedalDrift: oneOf(o.pedalDrift, ["brake", "button"], D.pedalDrift),
    buttonSize: oneOf(o.buttonSize, ["s", "m", "l"], D.buttonSize),
    opacity: inRange(o.opacity, 0.3, 1, D.opacity),
    leftHanded: bool(o.leftHanded, D.leftHanded),
    haptics: bool(o.haptics, D.haptics),
    coachSeen: bool(o.coachSeen, D.coachSeen),
  };
}

export function sanitizeFrameCap(v: unknown): 0 | 30 | 60 {
  return v === 30 || v === 60 ? v : 0;
}

export function sanitizeMinimap(v: unknown): MinimapSetting {
  return v === "rotating" || v === "fixed" ? v : "auto";
}

export function sanitizeTrackSort(v: unknown): TrackSort {
  return v === "difficulty" || v === "length" ? v : "default";
}

export function sanitizeDamageNumbers(v: unknown): DamageNumbersSetting {
  return v === "dealt" || v === "off" ? v : "all";
}

/**
 * The saved look of each class. A stored `carLooks` map keeps its valid entries (an unknown class or a non-object entry is dropped,
 * a damaged one is sanitised field by field). Settings from before per-class looks held ONE look (`carLook`, or only `carColor`):
 * it becomes the look of the stored `carClass` and every other class gets its own default style.
 */
function parseCarLooks(data: Record<string, unknown>, carClass: CarClassId): Partial<Record<CarClassId, CarLook>> {
  const out: Partial<Record<CarClassId, CarLook>> = {};
  if (isObject(data.carLooks)) {
    for (const id of CAR_CLASSES) {
      const v = (data.carLooks as Record<string, unknown>)[id];
      if (isObject(v)) out[id] = sanitizeCarLook(v, classDefaultLook(id).paint);
    }
  }
  if (out[carClass]) return out;
  // v37 WP5: the look supersedes the plain colour; a settings file from before it keeps its colour (metallic, no livery)
  const legacyColor = parseLinearColor(data.carColor) ?? DEFAULT_CAR_COLOR;
  const stored = data.carLook === undefined ? migrateCarColor(legacyColor) : sanitizeCarLook(data.carLook, legacyColor);
  // both fields were written together; if they differ an older build changed the plain colour last, and that wins
  const plain = parseLinearColor(data.carColor);
  const single = plain ? { ...stored, paint: plain } : stored;
  // the single look (or the mirror of the default class, which is that class's look) is the stored class's own; untouched
  // settings (no look, no colour) and a look equal to the class's default style pin nothing
  if ((data.carLook === undefined && !plain) || sameLook(single, classDefaultLook(carClass))) return out;
  out[carClass] = single;
  return out;
}

/** Parses stored settings; anything invalid (bad JSON, other version, wrong shape) gives the defaults. */
function fresh(rnd?: () => number): UserSettings {
  return { ...defaults(), avatar: sanitizeAvatar(null, rnd) };
}

export function parseSettings(raw: string | null, rnd?: () => number): UserSettings {
  if (!raw) return fresh(rnd);
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return fresh(rnd);
  }
  if (!isObject(data) || data.version !== DEFAULT_SETTINGS.version) return fresh(rnd);
  const { graphicsPreset, renderer, audio, lastMapId, lastLaps } = data;
  const overrides = sanitizeOverrides(data.graphicsOverrides);
  const carClass = isCarClassId(data.carClass) ? data.carClass : DEFAULT_CAR_CLASS;
  const carLooks = parseCarLooks(data, carClass);
  // `carLook` / `carColor` mirror the default class's look (older readers); the per-class map is the truth
  const carLook = lookForClass(carLooks, carClass);
  if (typeof graphicsPreset !== "string" || !Object.hasOwn(GRAPHICS_PRESETS, graphicsPreset)) return defaults();
  if (renderer !== "auto" && renderer !== "webgpu" && renderer !== "webgl") return defaults();
  if (!isObject(audio) || !isUnit(audio.master) || !isUnit(audio.music) || !isUnit(audio.effects)) return defaults();
  if (typeof lastMapId !== "string" || lastMapId === "") return defaults();
  if (typeof lastLaps !== "number" || !Number.isInteger(lastLaps) || lastLaps < 1 || lastLaps > 99) return defaults();
  if (!overrides) return defaults();
  return {
    version: DEFAULT_SETTINGS.version,
    graphicsPreset: graphicsPreset as GraphicsPreset,
    graphicsOverrides: overrides,
    renderer,
    audio: { master: audio.master, music: audio.music, effects: audio.effects },
    lastMapId,
    lastLaps,
    // the car fields are newer than version 2: a missing / unknown value falls back on its own, the rest is kept
    carClass,
    carColor: carLook.paint,
    carLook,
    carLooks,
    botCount: sanitizeBotCount(data.botCount),
    botDifficulty: sanitizeBotDifficulty(data.botDifficulty),
    upgrades: data.upgrades !== false,
    touch: sanitizeTouch(data.touch),
    frameCap: sanitizeFrameCap(data.frameCap),
    steadyFrames: data.steadyFrames !== false,
    minimap: sanitizeMinimap(data.minimap),
    trackSort: sanitizeTrackSort(data.trackSort),
    trackSortDesc: data.trackSortDesc === true,
    showFps: data.showFps === true,
    nametags: data.nametags !== false,
    avatar: sanitizeAvatar(data.avatar, rnd),
    resetConfirm: data.resetConfirm !== false,
    keyBindings: sanitizeKeyBindings(data.keyBindings),
    vibration: sanitizeVibration(data.vibration),
    damageNumbers: sanitizeDamageNumbers(data.damageNumbers),
    tutorialDone: data.tutorialDone === true,
    tutorialSeenVersion:
      typeof data.tutorialSeenVersion === "number" &&
      Number.isInteger(data.tutorialSeenVersion) &&
      data.tutorialSeenVersion >= 0 &&
      data.tutorialSeenVersion <= 1000
        ? data.tutorialSeenVersion
        : data.tutorialDone === true
          ? 1 // did the tutorial before it had versions: version 1
          : 0,
    gpuWorkarounds: sanitizeWorkarounds(data.gpuWorkarounds),
  };
}

/** True when the stored settings carry a valid avatar id (a player who never chose one has none). */
export function storedAvatarValid(raw: string | null): boolean {
  if (!raw) return false;
  try {
    return isAvatarId((JSON.parse(raw) as { avatar?: unknown } | null)?.avatar);
  } catch {
    return false;
  }
}

/**
 * Loads the settings. A player who never chose an avatar (none stored, or an old / invalid id) gets a random driver
 * from `rnd` and it is saved at once, so it stays the same on every later load.
 */
export function loadSettings(rnd: () => number = Math.random): UserSettings {
  try {
    const guest = deviceStore()?.getItem(SETTINGS_STORAGE_KEY) ?? null;
    const id = activeAccount();
    let raw = guest;
    if (id !== null) {
      // the account's settings with this device's own graphics and touch controls
      const mine = parseSettings(accountStore(id).getItem(SETTINGS_STORAGE_KEY), rnd);
      raw = JSON.stringify({ ...mine, ...deviceSettings(parseSettings(guest)) });
    }
    const s = parseSettings(raw, rnd);
    if (!storedAvatarValid(raw)) saveSettings(s);
    return s;
  } catch {
    return defaults();
  }
}

/** True when settings were stored before (the first run has none: main.ts then applies firstRunDefaults). */
export function hasSavedSettings(): boolean {
  try {
    return (deviceStore()?.getItem(SETTINGS_STORAGE_KEY) ?? null) !== null;
  } catch {
    return false;
  }
}

export function saveSettings(settings: UserSettings): void {
  try {
    const device = deviceStore();
    const id = activeAccount();
    if (id === null) {
      device?.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
      return;
    }
    accountStore(id).setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
    const guest = parseSettings(device?.getItem(SETTINGS_STORAGE_KEY) ?? null);
    device?.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ ...guest, ...deviceSettings(settings) }));
  } catch (e) {
    console.warn("[Settings] could not save", e);
  }
}

let gpuProfile: GpuProfile | null = null;

/** The GPU this page runs on, set once at startup by the app layer (main.ts). No profile (the sim, the server) = no quirks. */
export function setGpuProfile(p: GpuProfile | null): void {
  gpuProfile = p;
}
export const getGpuProfile = (): GpuProfile | null => gpuProfile;

/** Static rules plus this GPU's learned workarounds (settings.gpuWorkarounds). */
export function gpuQuirks(settings: Pick<UserSettings, "gpuWorkarounds">): ResolvedQuirks {
  return gpuProfile ? resolveQuirks(gpuProfile, GPU_QUIRK_RULES, settings.gpuWorkarounds) : NO_QUIRKS;
}

/** preset, then the GPU quirks, then the user's per-key overrides (an explicit choice beats a quirk), then the debug ?off= flags. */
export function resolveGraphics(settings: UserSettings, offFlags: readonly string[] = []): GraphicsConfig {
  const preset = GRAPHICS_PRESETS[settings.graphicsPreset] ?? GRAPHICS_PRESETS.high;
  return applyOffFlags({ ...preset, ...gpuQuirks(settings).overrides, ...settings.graphicsOverrides }, offFlags);
}
