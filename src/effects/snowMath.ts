// Pure maths of the snow overlay (effects/Snowfall.ts): layer counts, the depth ring each layer rides (forward motion
// moves a layer toward the camera, wrapping from zNear back to zFar with a new seed), fades, the per-layer offset wrap,
// the streak vector and the tunnel fade. DOM-free and Babylon-free, so `unit:` checks (src/debug/unitChecksWeather.ts)
// can cover it. The shader (Snowfall.ts) uses the same formulas.
import { TUNING } from "../config/tuning";
import type { SnowfallQuality } from "../app/GraphicsConfig";

/** Cells per hash period on a layer's plane: the shader hashes `cell mod 64`, so the CPU can wrap the layer offset by
 *  `64 * cell` metres (in doubles) without any flake changing. */
export const SNOW_CELL_PERIOD = 64;
/** Seeds in rotation per layer (the wrap count modulo this): the phase is kept inside `range * SNOW_SEEDS`. */
export const SNOW_SEEDS = 61;

/** Depth layers for a graphics setting. */
export function layerCount(
  setting: SnowfallQuality,
  layers: Record<SnowfallQuality, number> = TUNING.weather.snow.layers,
): number {
  return Math.max(0, Math.round(layers[setting]));
}

/** Share of the cells that hold a flake: `density` (0..1, the map) x TUNING presence, raised for fewer layers (the
 *  same flakes per metre of depth) and capped at 1. */
export function presence(
  density: number,
  layers: number,
  high = TUNING.weather.snow.layers.high,
  base = TUNING.weather.snow.presence,
): number {
  const d = Math.min(1, Math.max(0, density));
  if (layers <= 0) return 0;
  return Math.min(1, d * base * (high / layers));
}

/** `v mod period` in 0..period, also for negative `v` (doubles on the CPU: no large number reaches the GPU). */
export function wrapPeriod(v: number, period: number): number {
  const u = v % period;
  return u < 0 ? u + period : u;
}

/** `(v / box) mod 1` in 0..1. */
export function wrapUnits(v: number, box: number): number {
  return wrapPeriod(v / box, 1);
}

/** Starting phase of layer `i` of `n`: evenly spread over the depth range with a small deterministic jitter. */
export function layerPhase0(i: number, n: number, range: number): number {
  const jitter = ((i * 0.6180339887) % 1) - 0.5;
  return ((i + 0.5 + jitter * 0.4) / n) * range;
}

/** A layer's view depth and wrap count from its unbounded phase (metres travelled toward the camera): the depth
 *  decreases from zFar to zNear while the phase grows, then wraps; `wrap` (the seed) counts the wraps. */
export function layerDepth(phase: number, zNear: number, zFar: number): { z: number; wrap: number } {
  const range = zFar - zNear;
  const t = phase / range;
  const wrap = Math.floor(t);
  return { z: zFar - (t - wrap) * range, wrap };
}

/** Advances a layer phase by `approach` m/s (the camera's speed toward the layer planes) over `dt`, kept bounded. */
export function advancePhase(phase: number, approach: number, dt: number, range: number): number {
  return wrapPeriod(phase + approach * dt, range * SNOW_SEEDS);
}

const smooth = (e0: number, e1: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/** 0..1 opacity of a layer at view depth `z`: faded in over `fadeFar` m below zFar, out over `fadeNear` m above zNear,
 *  so the wrap is invisible. */
export function layerFade(z: number, zNear: number, zFar: number, fadeNear: number, fadeFar: number): number {
  return smooth(zNear, zNear + fadeNear, z) * smooth(zFar, zFar - fadeFar, z);
}

/** Screen-space motion of a flake in the layer's plane metres over one shutter: `shutter * (qdot + q * approach / z)`
 *  (d(q/z)/dt = qdot/z + q*approach/z^2, times z). `q` is the flake's lateral view position, `qdot` its lateral view
 *  velocity relative to the camera, `approach` the camera's speed toward the layer plane. */
export function streakVector(
  q: readonly [number, number],
  z: number,
  qdot: readonly [number, number],
  approach: number,
  shutter: number,
): [number, number] {
  return [shutter * (qdot[0] + (q[0] * approach) / z), shutter * (qdot[1] + (q[1] * approach) / z)];
}

/** A world vector in view axes (x right, y up, z forward; the axes are unit vectors in world space). */
export function toView(
  v: readonly [number, number, number],
  right: readonly [number, number, number],
  up: readonly [number, number, number],
  fwd: readonly [number, number, number],
): [number, number, number] {
  const dot = (a: readonly [number, number, number]): number => v[0] * a[0] + v[1] * a[1] + v[2] * a[2];
  return [dot(right), dot(up), dot(fwd)];
}

/** 0..1: how stretched flakes are at this camera speed (m/s): 1 at TUNING.weather.snow.streakKmh and above. */
export function streakStretch(speedMps: number, streakKmh: number = TUNING.weather.snow.streakKmh): number {
  return Math.min(1, Math.max(0, speedMps / (streakKmh / 3.6)));
}

/** Overall opacity of the effect by the camera's tunnel depth (Track.inTunnel: 0 outside .. 1 deep inside). */
export function tunnelFade(depth: number): number {
  return 1 - Math.min(1, Math.max(0, depth));
}

/** The snow cover mask of scenery/SnowCoverPlugin.ts in plain TypeScript (the shaders use the same formula): 0 on
 *  downward and vertical faces, 1 on upward ones, broken up by `noise` (0..1); `amount` is the live toggle. */
export function snowMask(normalY: number, noise: number, amount: number, threshold = 0.3): number {
  const t = Math.min(1, Math.max(0, (normalY + (noise - 0.5) * 0.5 - threshold) / 0.28));
  return t * t * (3 - 2 * t) * amount;
}
