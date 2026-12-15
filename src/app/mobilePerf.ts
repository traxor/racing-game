// Mobile performance defaults (plan v10 WP4), all pure: first-run settings by form factor, the device pixel ratio cap
// on touch devices, and the render frame limiter. DOM-free so the unit suites cover them.
import { TUNING } from "../config/tuning";
import type { MapScale } from "../maps/types";
import type { UserSettings } from "./AppState";
import type { FormFactor } from "../input/deviceProfile";

/** What a first run (no saved settings) changes from DEFAULT_SETTINGS. Desktop: nothing. */
export function firstRunDefaults(formFactor: FormFactor): Partial<Pick<UserSettings, "graphicsPreset" | "frameCap">> {
  if (formFactor === "phone") return { graphicsPreset: "low", frameCap: 30 };
  if (formFactor === "tablet") return { graphicsPreset: "medium" };
  return {};
}

/** The device's form factor, set once by main.ts (the race builds read it for the grand-map profile below). */
let deviceFormFactor: FormFactor = "desktop";
export function setDeviceFormFactor(f: FormFactor): void {
  deviceFormFactor = f;
}
export function getDeviceFormFactor(): FormFactor {
  return deviceFormFactor;
}

/** The reduced-detail profile of a grand map on a phone (plan v31 WP7). `rain` and `skylineShare` are for the systems
 *  that own those effects (rain, city skyline silhouettes): they read them from here when they exist. */
export interface GrandPhoneProfile {
  /** Multiplies foliageDensity and grassDensity. */
  foliageScale: number;
  /** Finest terrain LOD built (TrackOptions.terrainMinLod). */
  terrainMinLod: number;
  /** Trees switch to the far impostor from this distance (m, at drawDistance 1). */
  impostorFrom: number;
  /** Share of the skyline silhouettes kept. */
  skylineShare: number;
  rain: "low";
}

/** The profile for a phone on a grand map; null on every other device and every other map scale. */
export function grandPhoneProfile(formFactor: FormFactor, scale: MapScale): GrandPhoneProfile | null {
  if (formFactor !== "phone" || scale !== "grand") return null;
  return { ...TUNING.longMap.phone };
}

/** The graphics config a grand map is built with on a phone: the foliage and grass densities scaled down. */
export function grandPhoneGraphics<G extends { foliageDensity: number; grassDensity: number }>(
  graphics: G,
  profile: GrandPhoneProfile | null,
): G {
  if (!profile) return graphics;
  return {
    ...graphics,
    foliageDensity: graphics.foliageDensity * profile.foliageScale,
    grassDensity: graphics.grassDensity * profile.foliageScale,
  };
}

/**
 * How many of the nearest remote cars an online client simulates forward with its own car (v20 WP3: each one costs a
 * dynamic body in every replayed tick). `desktopCount` = TUNING.net.prediction.near.count; phones get one, tablets two.
 */
export function nearCarLimit(formFactor: FormFactor, desktopCount: number): number {
  if (formFactor === "phone") return Math.min(1, desktopCount);
  if (formFactor === "tablet") return Math.min(2, desktopCount);
  return desktopCount;
}

/**
 * Hardware scaling level that caps the effective device pixel ratio at `cap` (`adaptToDeviceRatio` starts the engine
 * at 1 / dpr). Returns `currentLevel` unchanged when the screen is already at or under the cap, or on bad input.
 * RenderScale.applyRenderScale takes the engine's level at its first call as the base, so the cap composes with
 * renderScale / dynamic resolution / FSR.
 */
export function dprCappedLevel(dpr: number, cap: number, currentLevel: number): number {
  if (!(dpr > 0) || !(cap > 0) || !(currentLevel > 0)) return currentLevel;
  return dpr > cap ? 1 / cap : currentLevel;
}

/** Share of the cap interval a frame may come early (vsync jitter, and displays whose period does not divide it). */
export const FRAME_CAP_TOLERANCE = 0.15;

/**
 * Render frame limiter. Feed it every engine frame's raw time (seconds); it says whether to render this frame.
 * Skipped frames' time is carried over: `elapsed` (valid after a `true`) is the real time since the last rendered
 * frame, which the caller passes on as the frame dt, so the fixed sim tick still advances by real time.
 */
export class FrameLimiter {
  private acc = 0;
  /** Real seconds since the last rendered frame, as of the last `shouldRender` call. */
  elapsed = 0;

  shouldRender(rawDt: number, capHz: number): boolean {
    this.acc += Math.max(rawDt, 0);
    if (capHz <= 0 || this.acc >= (1 / capHz) * (1 - FRAME_CAP_TOLERANCE)) {
      this.elapsed = this.acc;
      this.acc = 0;
      return true;
    }
    return false;
  }

  reset(): void {
    this.acc = 0;
    this.elapsed = 0;
  }
}

const RAIN_RANK = { off: 0, low: 1, medium: 2, high: 3 } as const;

/** A grand map on a phone caps the rain at the profile's quality (`low`: light streaks, light spray) and drops the lens
 *  droplets; "off" stays off. Applied to the race's GraphicsConfig wherever it is taken (build and live changes). */
export function grandPhoneRain<G extends { rain: keyof typeof RAIN_RANK; rainLens: boolean }>(
  graphics: G,
  profile: GrandPhoneProfile | null,
): G {
  if (!profile) return graphics;
  if (RAIN_RANK[graphics.rain] <= RAIN_RANK[profile.rain] && !graphics.rainLens) return graphics;
  return {
    ...graphics,
    rain: RAIN_RANK[graphics.rain] > RAIN_RANK[profile.rain] ? profile.rain : graphics.rain,
    rainLens: false,
  };
}
