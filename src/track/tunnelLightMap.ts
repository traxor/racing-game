// tunnelLightMap: the baked light of the road tunnels of a DAY map (docs/PLAN-v8-snow.md WP4). Pure and deterministic
// (no Babylon, no DOM). One RGBA8 map in world xz that the track shaders sample with no varyings (the same texture path as
// the night lamp map, src/track/lampLightMap.ts, held by NightLightHub). Render only; nothing here touches gameplay.
//  - R: sky visibility of the road, tube and everything lit from inside: 1 outside, 1 - 0.2 * cutting weight in the
//       cuttings before a portal, ramping to SKY_MIN over `portalRamp` metres inside it. The shader scales the IBL
//       (irradiance + radiance), the emulated hemispheric fill and the ambient by it.
//  - G: lamp light (HDR units, sqrt encoded like the night map: stored sqrt(v / LAMP_MAP_RANGE)): a pool under each
//       ceiling fixture (`tunnelLampFrames`), every `lampSpacing` metres, on the road and up the walls.
//  - B: outdoor shade for the terrain, cap and rock portals (which are seen from OUTSIDE, so R would darken the mountain
//       top): 1 over the mountain, easing to 1 - CUT_SHADE at each portal and in the cutting walls.
//  - A: road height at that point, (y - heightMin) / heightRange (the snowfall's roof mask: flakes below the tube's
//       ceiling are hidden, flakes above the mountain are not).
// The map covers the tunnels' lap range, their cuttings and the cap's width; outside it the sampler clamps to the
// border (R = B = 1, G = 0).
import { TUNING } from "../config/tuning";
import { runSync } from "../core/slicing";
import type { Sliced } from "../core/slicing";
import type { TunnelSpec } from "../maps/types";
import { lapOffset, rangeSpan, tunnelDepthAt } from "./arcRanges";
import type { TrackSpline } from "./TrackSpline";
import { capHalfWidth, tunnelDims, tunnelHalfWidth, tunnelLampFrames, tunnelZone } from "./Tunnel";
import { LAMP_MAP_RANGE } from "./lampLightMap";

/** Sky visibility deep inside a tunnel. */
export const TUNNEL_SKY_MIN = 0.1;
/** How much darker the cutting walls and the portal faces get (B channel). */
export const TUNNEL_CUT_SHADE = 0.3;
/** How much darker the road is in the cutting before a portal (R channel). */
export const TUNNEL_CUT_SKY = 0.2;
/** Irradiance directly under a ceiling lamp (HDR units): the texture value is this times the pool profile sum. */
export const TUNNEL_LAMP_PEAK = 0.6;
/** Warm-white LED colour of the ceiling lamps (the shader multiplies the decoded G by it). */
export const TUNNEL_LAMP_COLOR: readonly [number, number, number] = [1, 0.92, 0.78];
/** Pool falloff scale (m) and cut-off radius: a tighter pool than the lamp height gives, so the road shows light and dark. */
const POOL_FALLOFF = 3.2;
const POOL_CUTOFF = 12;
/** Metres over which the portal face / inside edge eases to full outdoor shade. */
const SHADE_EDGE = 10;
/** Lateral offset (m) from the centre line where the outdoor shade starts to fade out sideways. */
const SHADE_LATERAL = 9;
/** Extra lateral margin beyond the cap ribbon. */
const MARGIN = 2;

export interface TunnelLightMap {
  /** RGBA8, row 0 = origin z. */
  data: Uint8Array;
  width: number;
  height: number;
  originX: number;
  originZ: number;
  /** Metres per texel. */
  texel: number;
  /** A decodes to heightMin + A / 255 * heightRange. */
  heightMin: number;
  heightRange: number;
  lamps: number;
}

export interface TunnelLightMapOptions {
  /** Metres per texel (default 0.5); coarsened so neither side exceeds `maxSize` texels. */
  texel?: number;
  maxSize?: number;
}

const smooth = (t: number): number => {
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return t * t * (3 - 2 * t);
};

/** R: sky visibility from the tunnel depth (0..1, `tunnelDepthAt`) and the cutting weight outside a portal (0..1). */
export function tunnelSkyVisibility(depth: number, cutting: number): number {
  return 1 - (1 - TUNNEL_SKY_MIN) * depth - TUNNEL_CUT_SKY * cutting * (1 - depth);
}

/** B: outdoor shade (1 = none) from how close the point is to a portal (0 far .. 1 at the portal). */
export function tunnelOutdoorShade(closeness: number): number {
  return 1 - TUNNEL_CUT_SHADE * closeness;
}

/** One lamp's irradiance profile 0..1 at `along` / `across` metres from the point under the fixture. */
export function tunnelPoolProfile(along: number, across: number): number {
  const r = Math.hypot(along, across);
  const k = r / POOL_FALLOFF;
  return (1 + k * k) ** -1.5 * (1 - smooth((r - POOL_CUTOFF * 0.5) / (POOL_CUTOFF * 0.5)));
}

/** G in HDR units at lap distance `s` and `across` metres off the centre line, for lamps at the lap distances `lampS`
 *  (the bake sums the same profile). */
export function tunnelLampLight(s: number, across: number, lampS: readonly number[]): number {
  let sum = 0;
  for (const ls of lampS) {
    const d = s - ls;
    if (d > POOL_CUTOFF || d < -POOL_CUTOFF) continue;
    sum += tunnelPoolProfile(d, across);
  }
  return TUNNEL_LAMP_PEAK * sum;
}

/** Lap distances of the ceiling lamps of every tunnel. */
export function tunnelLampDistances(spline: TrackSpline, tunnels: readonly TunnelSpec[]): number[] {
  const out: number[] = [];
  for (const t of tunnels)
    for (const i of tunnelLampFrames(spline, t, tunnelDims(t))) out.push(spline.wrap(i) * spline.ds);
  return out.sort((a, b) => a - b);
}

/** True when lap distance `d` is inside a tunnel or within `margin` metres of one's portals. */
export function nearTunnel(tunnels: readonly TunnelSpec[], d: number, length: number, margin: number): boolean {
  for (const t of tunnels) {
    const span = rangeSpan(t, length);
    const o = lapOffset(d, t.from, length);
    if (o <= span + margin || o >= length - margin) return true;
  }
  return false;
}

interface Sample {
  x: number;
  y: number;
  z: number;
  rx: number;
  rz: number;
  sky: number;
  shade: number;
  /** Lap distance and the ceiling-lamp light function inputs. */
  s: number;
  ext: number;
  wall: number;
}

/** Rasterises the tunnels of a spline; null when there are none. */
export function bakeTunnelLightMap(
  spline: TrackSpline,
  tunnels: readonly TunnelSpec[],
  opts: TunnelLightMapOptions = {},
): TunnelLightMap | null {
  return runSync(bakeTunnelLightMapGen(spline, tunnels, opts));
}

/** The bake as a resumable computation (core/slicing.ts): yields every few dozen samples (sample collection, then
 *  rasterising), so the browser load keeps the main thread free. The same map as `bakeTunnelLightMap`. */
export function* bakeTunnelLightMapGen(
  spline: TrackSpline,
  tunnels: readonly TunnelSpec[],
  opts: TunnelLightMapOptions = {},
): Sliced<TunnelLightMap | null> {
  if (tunnels.length === 0) return null;
  const L = spline.length;
  const T = TUNING.track.tunnel;
  const lampS = tunnelLampDistances(spline, tunnels);
  const wrapS = (s: number): number => ((s % L) + L) % L;
  const step = 0.25;
  const samples: Sample[] = [];
  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  const dimsOf = tunnels.map(tunnelDims);
  for (let k = 0; k < tunnels.length; k++) {
    const t = tunnels[k]!;
    const span = rangeSpan(t, L);
    const lead = T.cuttingLength + 6;
    for (let o = -lead; o <= span + lead; o += step) {
      const s = wrapS(t.from + o);
      const zone = tunnelZone(tunnels, s, L);
      if (zone.w <= 0 && o < 0) continue;
      const f = spline.frame(s);
      const inside = o >= 0 && o <= span;
      const depth = tunnelDepthAt(tunnels, s, L);
      const closeness = inside ? 1 - smooth(Math.min(o, span - o) / SHADE_EDGE) : zone.w;
      const cutting = inside ? 0 : zone.w;
      const dims = dimsOf[zone.index >= 0 ? zone.index : k]!;
      const ext = capHalfWidth(f.hw, dims, 5) + MARGIN;
      samples.push({
        x: f.x,
        y: f.y,
        z: f.z,
        rx: f.rx,
        rz: f.rz,
        sky: tunnelSkyVisibility(depth, cutting),
        shade: tunnelOutdoorShade(closeness),
        s,
        ext,
        wall: tunnelHalfWidth(f.hw, dims) + 1.5,
      });
      for (const l of [-ext, ext]) {
        const px = f.x + f.rx * l;
        const pz = f.z + f.rz * l;
        minX = Math.min(minX, px);
        maxX = Math.max(maxX, px);
        minZ = Math.min(minZ, pz);
        maxZ = Math.max(maxZ, pz);
      }
      minY = Math.min(minY, f.y);
      maxY = Math.max(maxY, f.y);
      if (samples.length % 128 === 0) yield 0.3 * ((k + (o + lead) / (span + 2 * lead)) / tunnels.length);
    }
  }
  if (samples.length === 0) return null;
  const maxSize = opts.maxSize ?? 2048;
  const texel = Math.max(opts.texel ?? 0.5, Math.max(maxX - minX, maxZ - minZ) / maxSize);
  const width = Math.max(1, Math.ceil((maxX - minX) / texel));
  const height = Math.max(1, Math.ceil((maxZ - minZ) / texel));
  const heightMin = minY - 1;
  const heightRange = Math.max(16, maxY - minY + 6);
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = 255;
    data[i * 4 + 2] = 255;
  }
  const lampEnc = (v: number): number => Math.round(Math.sqrt(Math.min(1, v / LAMP_MAP_RANGE)) * 255);
  const sub = texel * 0.5;
  let done = 0;
  for (const sm of samples) {
    if (++done % 48 === 0) yield 0.3 + 0.7 * (done / samples.length);
    const r = Math.round(sm.sky * 255);
    const a = Math.round(Math.min(1, Math.max(0, (sm.y - heightMin) / heightRange)) * 255);
    for (let l = -sm.ext; l <= sm.ext; l += sub) {
      const ix = Math.floor((sm.x + sm.rx * l - minX) / texel);
      const iz = Math.floor((sm.z + sm.rz * l - minZ) / texel);
      if (ix < 0 || iz < 0 || ix >= width || iz >= height) continue;
      const o = (iz * width + ix) * 4;
      // the outdoor shade fades out sideways (no hard edge where the stamped strip ends)
      const b = Math.round(
        (1 -
          (1 - sm.shade) * (1 - smooth((Math.abs(l) - SHADE_LATERAL) / Math.max(1, sm.ext - SHADE_LATERAL - MARGIN)))) *
          255,
      );
      if (r < data[o]!) data[o] = r;
      if (b < data[o + 2]!) data[o + 2] = b;
      data[o + 3] = a;
      if (Math.abs(l) <= sm.wall) {
        const g = lampEnc(tunnelLampLight(sm.s, l, lampS));
        if (g > data[o + 1]!) data[o + 1] = g;
      }
    }
  }
  return { data, width, height, originX: minX, originZ: minZ, texel, heightMin, heightRange, lamps: lampS.length };
}

export interface TunnelLightSample {
  /** Sky visibility (R). */
  sky: number;
  /** Lamp light, HDR units (G). */
  lamp: number;
  /** Outdoor shade (B). */
  shade: number;
  /** Road height (A). */
  y: number;
}

/** CPU read of the map at (x, z) (nearest texel, decoded); the border values outside. For tests and tools. */
export function sampleTunnelLightMap(m: TunnelLightMap, x: number, z: number): TunnelLightSample {
  const ix = Math.min(m.width - 1, Math.max(0, Math.floor((x - m.originX) / m.texel)));
  const iz = Math.min(m.height - 1, Math.max(0, Math.floor((z - m.originZ) / m.texel)));
  const o = (iz * m.width + ix) * 4;
  return {
    sky: m.data[o]! / 255,
    lamp: (m.data[o + 1]! / 255) ** 2 * LAMP_MAP_RANGE,
    shade: m.data[o + 2]! / 255,
    y: m.heightMin + (m.data[o + 3]! / 255) * m.heightRange,
  };
}

const cache = new Map<string, TunnelLightMap | null>();

/** The baked map of a map's tunnels, cached per map id and resolution (a pure function of the spline and the specs). */
export function tunnelLightMapFor(
  mapId: string,
  spline: TrackSpline,
  tunnels: readonly TunnelSpec[],
  opts: TunnelLightMapOptions = {},
): TunnelLightMap | null {
  if (tunnels.length === 0) return null;
  const key = `${mapId}|${opts.texel ?? 0.5}|${opts.maxSize ?? 2048}`;
  if (cache.has(key)) return cache.get(key)!;
  const baked = bakeTunnelLightMap(spline, tunnels, opts);
  cache.set(key, baked);
  return baked;
}

/** `tunnelLightMapFor` as a resumable computation: a cache hit returns at once (the cache is shared with the sync form);
 *  a miss bakes in slices and stores the result. */
export function* tunnelLightMapForGen(
  mapId: string,
  spline: TrackSpline,
  tunnels: readonly TunnelSpec[],
  opts: TunnelLightMapOptions = {},
): Sliced<TunnelLightMap | null> {
  if (tunnels.length === 0) return null;
  const key = `${mapId}|${opts.texel ?? 0.5}|${opts.maxSize ?? 2048}`;
  if (cache.has(key)) return cache.get(key)!;
  const baked = yield* bakeTunnelLightMapGen(spline, tunnels, opts);
  cache.set(key, baked);
  return baked;
}
