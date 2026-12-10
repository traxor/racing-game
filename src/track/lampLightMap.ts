// lampLightMap: the baked street-lamp light pools of a night city map (docs/PLAN-v3-maps.md, WP6b). Pure and
// deterministic (no Babylon, no DOM): every lamp of `CityLayout.props` is rasterised into one world-xz RGBA8 map. The
// browser wraps it in a texture (src/scenery/NightLightMap.ts) that the track, terrain and facade shaders sample as added
// irradiance; render only, nothing here touches gameplay.
//  - one lamp: a soft disc around the ground point under its head (LAMP_REACH out along the prop heading), the ground
//    irradiance profile of a point light, (1 + (r / 5.5 m)^2)^-1.5 (tighter than LAMP_HEIGHT would give, so the street
//    shows dark gaps between lamps 32 m apart), windowed to 0 between 7 m and 14 m and stretched
//    1.25x along the street (the lamp heading points across the street)
//  - colour per district: the theme's sodium orange (`night.lampColor`) in oldtown / warehouse, cool white LED in
//    midrise / towers; overlapping pools add
//  - encoding: value v in HDR units is stored as sqrt(v / LAMP_MAP_RANGE) in a byte (more resolution in the dark
//    end, where the road is lit faintly); the shader squares it back
import type { MapDefinition, WorldRect } from "../maps/types";
import { LAMP_REACH } from "./City";
import type { CityLayout } from "./City";

export type LampColor = [number, number, number];

/** Cool white LED colour (midrise / towers). */
export const LED_LAMP_COLOR: LampColor = [0.85, 0.92, 1];
/** Irradiance directly under a lamp head (HDR units, multiplied by the colour): the texture value is colour * peak. */
export const LAMP_PEAK = 1.6;
/** The map stores values 0..LAMP_MAP_RANGE (a pool overlap beyond that clips). */
export const LAMP_MAP_RANGE = 4;
/** The pool is exactly zero beyond this many metres (along the street it is 1.25x that). */
export const LAMP_CUTOFF = 14;
const STREET_STRETCH = 1.25;
const FADE_FROM = 7;
/** Falloff scale of the pool, metres (a lower, tighter cone than the head height: dark gaps between lamps). */
const FALLOFF = 5.5;

export interface LampSource {
  /** Ground point under the lamp head. */
  x: number;
  z: number;
  /** Direction the lamp arm points (across the street), radians, 0 = +Z. */
  heading: number;
  color: LampColor;
}

export interface LampLightMap {
  /** RGBA8, row 0 = origin z, alpha 255. */
  data: Uint8Array;
  width: number;
  height: number;
  originX: number;
  originZ: number;
  /** Metres per texel. */
  texel: number;
  lamps: number;
}

const smoothstep = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** The pool profile 0..1 at `along` / `across` metres from the point under the head (across = along the arm). */
export function lampProfile(across: number, along: number): number {
  const r = Math.hypot(across, along / STREET_STRETCH);
  const k = r / FALLOFF;
  return (1 + k * k) ** -1.5 * (1 - smoothstep(FADE_FROM, LAMP_CUTOFF, r));
}

const inRect = (r: WorldRect, x: number, z: number): boolean => x >= r[0] && x <= r[2] && z >= r[1] && z <= r[3];

/** The lamps of a city layout with their district colour. Lamps outside every district take the theme colour. */
export function lampSources(layout: CityLayout, map: MapDefinition): LampSource[] {
  const warm = map.theme?.night?.lampColor ?? [1, 0.62, 0.3];
  const districts = map.city?.districts ?? [];
  const out: LampSource[] = [];
  for (const p of layout.props) {
    if (p.kind !== "lamp") continue;
    const hx = p.x + Math.sin(p.heading) * LAMP_REACH;
    const hz = p.z + Math.cos(p.heading) * LAMP_REACH;
    const d = districts.find((q) => inRect(q.rect, p.x, p.z));
    const cool = d !== undefined && (d.style === "midrise" || d.style === "towers");
    out.push({ x: hx, z: hz, heading: p.heading, color: cool ? LED_LAMP_COLOR : [warm[0], warm[1], warm[2]] });
  }
  return out;
}

export interface LampMapOptions {
  /** Metres per texel (default 0.5). The map is coarsened so neither side exceeds `maxSize` texels. */
  texel?: number;
  maxSize?: number;
}

/** Rasterises the lamps; null when there are none. */
export function bakeLampLightMap(lamps: readonly LampSource[], opts: LampMapOptions = {}): LampLightMap | null {
  if (lamps.length === 0) return null;
  const reach = LAMP_CUTOFF * STREET_STRETCH + 1;
  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  for (const l of lamps) {
    minX = Math.min(minX, l.x - reach);
    maxX = Math.max(maxX, l.x + reach);
    minZ = Math.min(minZ, l.z - reach);
    maxZ = Math.max(maxZ, l.z + reach);
  }
  const maxSize = opts.maxSize ?? 2048;
  const texel = Math.max(opts.texel ?? 0.5, Math.max(maxX - minX, maxZ - minZ) / maxSize);
  const width = Math.max(1, Math.ceil((maxX - minX) / texel));
  const height = Math.max(1, Math.ceil((maxZ - minZ) / texel));
  const acc = new Float32Array(width * height * 3);
  for (const l of lamps) {
    const c = Math.cos(l.heading);
    const s = Math.sin(l.heading);
    // arm direction a = (sin h, cos h); street direction t = (cos h, -sin h)
    const ix0 = Math.max(0, Math.floor((l.x - reach - minX) / texel));
    const ix1 = Math.min(width - 1, Math.ceil((l.x + reach - minX) / texel));
    const iz0 = Math.max(0, Math.floor((l.z - reach - minZ) / texel));
    const iz1 = Math.min(height - 1, Math.ceil((l.z + reach - minZ) / texel));
    const k0 = l.color[0] * LAMP_PEAK;
    const k1 = l.color[1] * LAMP_PEAK;
    const k2 = l.color[2] * LAMP_PEAK;
    for (let iz = iz0; iz <= iz1; iz++) {
      const dz = minZ + (iz + 0.5) * texel - l.z;
      for (let ix = ix0; ix <= ix1; ix++) {
        const dx = minX + (ix + 0.5) * texel - l.x;
        const p = lampProfile(dx * s + dz * c, dx * c - dz * s);
        if (p <= 0) continue;
        const o = (iz * width + ix) * 3;
        acc[o] += k0 * p;
        acc[o + 1] += k1 * p;
        acc[o + 2] += k2 * p;
      }
    }
  }
  const data = new Uint8Array(width * height * 4);
  for (let i = 0, n = width * height; i < n; i++) {
    for (let c = 0; c < 3; c++)
      data[i * 4 + c] = Math.round(Math.sqrt(Math.min(1, acc[i * 3 + c]! / LAMP_MAP_RANGE)) * 255);
    data[i * 4 + 3] = 255;
  }
  return { data, width, height, originX: minX, originZ: minZ, texel, lamps: lamps.length };
}

/** CPU read of the map at (x, z) (nearest texel, decoded to HDR units); [0, 0, 0] outside. For tests and tools. */
export function sampleLampLightMap(m: LampLightMap, x: number, z: number): LampColor {
  const ix = Math.floor((x - m.originX) / m.texel);
  const iz = Math.floor((z - m.originZ) / m.texel);
  if (ix < 0 || iz < 0 || ix >= m.width || iz >= m.height) return [0, 0, 0];
  const o = (iz * m.width + ix) * 4;
  const dec = (b: number): number => (b / 255) ** 2 * LAMP_MAP_RANGE;
  return [dec(m.data[o]!), dec(m.data[o + 1]!), dec(m.data[o + 2]!)];
}

const cache = new Map<string, LampLightMap | null>();

/** The baked map of a night city map, cached per map id and resolution (a pure function of the layout). */
export function cityLampLightMap(
  map: MapDefinition,
  layout: CityLayout,
  opts: LampMapOptions = {},
): LampLightMap | null {
  if (!map.theme?.night) return null;
  const key = `${map.id}|${opts.texel ?? 0.5}|${opts.maxSize ?? 2048}`;
  if (cache.has(key)) return cache.get(key)!;
  const baked = bakeLampLightMap(lampSources(layout, map), opts);
  cache.set(key, baked);
  return baked;
}
