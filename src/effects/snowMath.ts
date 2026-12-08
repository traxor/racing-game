// Pure maths of the snowfall effect (effects/Snowfall.ts): flake counts, drift wrapping, streak stretch and the tunnel
// fade. DOM-free and Babylon-free, so `unit:` checks (src/debug/unitChecksWeather.ts) can cover it.
import { TUNING } from "../config/tuning";
import type { SnowfallQuality } from "../app/GraphicsConfig";

/** Flake quads for a graphics setting on a map with snow `density` (0..1). */
export function flakeCount(setting: SnowfallQuality, density: number, flakes: Record<SnowfallQuality, number> = TUNING.weather.snow.flakes): number {
  const d = Math.min(1, Math.max(0, density));
  return Math.max(0, Math.round(flakes[setting] * d));
}

/** `(v / box) mod 1` in 0..1, in double precision on the CPU: the shader adds it to each flake's seed (`fract`), so the
 *  flakes stay put in the world while the box follows the camera and no large number reaches the GPU. */
export function wrapUnits(v: number, box: number): number {
  const u = (v / box) % 1;
  return u < 0 ? u + 1 : u;
}

/** 0..1: how stretched flakes are at this camera speed (m/s): 1 at TUNING.weather.snow.streakKmh and above. */
export function streakStretch(speedMps: number, streakKmh: number = TUNING.weather.snow.streakKmh): number {
  return Math.min(1, Math.max(0, speedMps / (streakKmh / 3.6)));
}

/** Overall opacity of the effect by the camera's tunnel depth (Track.inTunnel: 0 outside .. 1 deep inside). */
export function tunnelFade(depth: number): number {
  return 1 - Math.min(1, Math.max(0, depth));
}

/** Share of the flakes in the near (large, soft) layer. */
export const NEAR_LAYER_SHARE = 0.16;

/** The snow cover mask of scenery/SnowCoverPlugin.ts in plain TypeScript (the shaders use the same formula): 0 on
 *  downward and vertical faces, 1 on upward ones, broken up by `noise` (0..1); `amount` is the live toggle. */
export function snowMask(normalY: number, noise: number, amount: number, threshold = 0.3): number {
  const t = Math.min(1, Math.max(0, (normalY + (noise - 0.5) * 0.5 - threshold) / 0.28));
  return t * t * (3 - 2 * t) * amount;
}
