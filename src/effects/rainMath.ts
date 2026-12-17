// Pure maths of the rain (v31 WP5, docs/PLAN-v31-maps.md section 5): the intensity curve over race time, the road's wetness,
// the layer counts, the lens droplet wetness (builds at low speed, blows off at speed), the spray rate and the mist fade.
// DOM-free and Babylon-free, so `unit:` checks (src/debug/unitChecksRain.ts) cover it; the shaders (Rainfall.ts) and the
// handling (vehicle/wetGrip.ts) use the same numbers. The layer ring (depth wrap, offsets, streak vectors) is shared with
// the snow: see effects/snowMath.ts.
import { TUNING } from "../config/tuning";
import type { RainQuality } from "../app/GraphicsConfig";
import type { WeatherSpec } from "../maps/types";

export type RainSpec = NonNullable<WeatherSpec["rain"]>;

const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);

/** Rain intensity 0..1 at race time `t` seconds: the map's `intensity`, or its `intensityAt` points (linear between them,
 *  held before the first and after the last). A pure function of the map and the time: the sim, the server and every
 *  client agree on it without any replication. */
export function rainIntensity(rain: RainSpec | undefined | null, t: number): number {
  if (!rain) return 0;
  const pts = rain.intensityAt;
  if (!pts || pts.length === 0) return clamp01(rain.intensity);
  if (t <= pts[0]![0]) return clamp01(pts[0]![1]);
  for (let i = 1; i < pts.length; i++) {
    const [t1, v1] = pts[i]!;
    if (t <= t1) {
      const [t0, v0] = pts[i - 1]!;
      const k = t1 > t0 ? (t - t0) / (t1 - t0) : 1;
      return clamp01(v0 + (v1 - v0) * k);
    }
  }
  return clamp01(pts[pts.length - 1]![1]);
}

/** The rainbow's rings as cosines of the angle from the antisolar point (the shader works in cosines: no acos per pixel).
 *  Primary: violet at 40.0 degrees inside to red at 42.6 outside (a little wider than the real 40.6..42.4, so it reads at
 *  game resolution); secondary: red at 50.4 inside to violet at 53.6 outside. */
export const RAINBOW_COS = {
  primaryIn: Math.cos((40.0 * Math.PI) / 180),
  primaryOut: Math.cos((42.6 * Math.PI) / 180),
  secondaryIn: Math.cos((50.4 * Math.PI) / 180),
  secondaryOut: Math.cos((53.6 * Math.PI) / 180),
};

/**
 * How strong the rainbow is right now, 0..1: the map's `base`, times the rain (full from `fullRain`), the camera's tunnel
 * fade (1 outside) and the sun's height. `sunDirY` is the y of the unit direction the sunlight travels (negative: the sun is
 * up). The bow's top stands 42 degrees minus the sun's elevation above the horizon: no bow with the sun above `maxSunDeg`,
 * and none with the sun down.
 */
export function rainbowStrength(base: number, sunDirY: number, rain: number, tunnelFade: number): number {
  const B = TUNING.weather.rain.rainbow;
  if (!(base > 0) || !(sunDirY < 0)) return 0;
  const elev = (Math.asin(Math.min(1, -sunDirY)) * 180) / Math.PI;
  const sun = clamp01((B.maxSunDeg - elev) / B.fadeDeg) * clamp01(elev / 2);
  return clamp01(base) * sun * clamp01(rain / B.fullRain) * clamp01(tunnelFade);
}

/** How wet the asphalt is, 0..1, for a rain intensity: the road is soaked well before the rain is heavy
 *  (a drizzle at 0.15 already gives half), full at intensity 0.6. */
export function roadWetness(intensity: number): number {
  const k = clamp01(intensity / 0.6);
  return k * (2 - k);
}

/** The peak wetness over a map's whole rain curve (what the bots plan for); 0 without rain. */
export function peakRoadWetness(rain: RainSpec | undefined | null): number {
  if (!rain) return 0;
  const pts = rain.intensityAt;
  const peak = pts && pts.length > 0 ? Math.max(...pts.map((p) => p[1])) : rain.intensity;
  return roadWetness(peak);
}

/** The world's wetness (0..1) at race time `t` for a map: 0 on a map without rain. */
export function wetnessAt(rain: RainSpec | undefined | null, t: number): number {
  return rain ? roadWetness(rainIntensity(rain, t)) : 0;
}

/** Depth layers for a graphics setting. */
export function rainLayerCount(
  setting: RainQuality,
  layers: Record<RainQuality, number> = TUNING.weather.rain.layers,
): number {
  return Math.max(0, Math.round(layers[setting]));
}

/** Share of the grid cells that hold a drop: the intensity x TUNING presence, raised for fewer layers (the same drops per
 *  metre of depth) and capped at 1. */
export function rainPresence(
  intensity: number,
  layers: number,
  high = TUNING.weather.rain.layers.high,
  base = TUNING.weather.rain.presence,
): number {
  if (layers <= 0) return 0;
  return Math.min(1, clamp01(intensity) * base * (high / layers));
}

/** The streak shutter (s) at a camera speed (m/s): `minShutterShare` of shutterS at rest, all of it from 120 km/h. */
export function rainShutter(speedMps: number): number {
  const R = TUNING.weather.rain;
  const k = clamp01(speedMps / (120 / 3.6));
  return R.shutterS * (R.minShutterShare + (1 - R.minShutterShare) * k);
}

/** The lens wetness 0..1 after `dt` seconds: rain builds it (x intensity) at `buildPerSec`, the airflow blows it off in
 *  proportion to the speed (`blowPerSec` at `blowKmh`), and a tunnel (`dry` 0..1) dries it. */
export function lensWetnessStep(wet: number, intensity: number, speedMps: number, dry: number, dt: number): number {
  const L = TUNING.weather.rain.lens;
  const kmh = speedMps * 3.6;
  const build = L.buildPerSec * clamp01(intensity) * (1 - clamp01(dry));
  const blow = L.blowPerSec * (kmh / L.blowKmh) + L.dryPerSec * clamp01(dry);
  return clamp01(wet + (build - blow) * dt);
}

/** Opacity 0..1 of one lens droplet of a field: droplet `h` (0..1, its hash) shows once the lens wetness passes it, so the
 *  field fills up and empties from the least to the most persistent drop. */
export function lensDropAlpha(wet: number, h: number): number {
  const t = clamp01((wet - h * 0.9) / 0.1);
  return t * t * (3 - 2 * t);
}

/** 0..1 spray strength of a car: the wetness (0..1) times a speed ramp from minKmh to fullKmh. */
export function sprayStrength(wetness: number, speedMps: number): number {
  const S = TUNING.weather.spray;
  const kmh = speedMps * 3.6;
  return clamp01(wetness) * clamp01((kmh - S.minKmh) / (S.fullKmh - S.minKmh));
}

/** Spray particles per second for a car at a graphics setting (0 when off; the low setting spends less). */
export function sprayRate(strength: number, setting: RainQuality): number {
  const S = TUNING.weather.spray;
  const share = setting === "off" ? 0 : setting === "low" ? S.lowShare : setting === "medium" ? S.mediumShare : 1;
  return S.rate * strength * share;
}

/** Mist veil opacity of a car ahead of the camera at `dist` metres: fades in over 5 m from 3 m, out toward mistDistM. */
export function mistAlpha(strength: number, dist: number): number {
  const S = TUNING.weather.spray;
  const near = clamp01((dist - 3) / 5);
  const far = clamp01((S.mistDistM - dist) / (S.mistDistM * 0.5));
  return S.mistAlpha * clamp01(strength) * near * far;
}

/** Skid mark fade-out time (s) on wet asphalt: scaled by TUNING.weather.skidWetFadeScale with the wetness (0 = dry). */
export function skidFadeSeconds(dry: number, wetness: number): number {
  return dry * (1 + (TUNING.weather.skidWetFadeScale - 1) * clamp01(wetness));
}

/** The puddle coverage of a map, 0..1: the share of the open road under water (0 with `puddles` false). */
export function puddleAmount(rain: RainSpec | undefined | null): number {
  if (!rain || !rain.puddles) return 0;
  return clamp01(rain.puddleDensity ?? TUNING.weather.wet.puddleAmount);
}

/** The road shader's puddle threshold shift (`trackRain.y`): the night look's puddles at 0, more coverage above it
 *  (up to 0.12 at full density), and below -0.2 none (`puddles` false). */
export function puddleShift(rain: RainSpec | undefined | null): number {
  if (!rain || !rain.puddles) return -0.3;
  return puddleAmount(rain) * 0.12;
}
