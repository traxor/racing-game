// Scenery placement: seeded, deterministic, DOM-free (no Babylon scene needed), so it can be unit
// tested or run in the sim. Candidates are sampled on a jittered grid over the cells near the track,
// then filtered by road distance, slope, water and terrain bounds.
import type { GraphicsConfig } from "../app/GraphicsConfig";
import type { MapDefinition, SceneryKind, SceneryRule } from "../maps/types";
import type { TrackLayout } from "../track/TrackLayout";
import { makeRng } from "./MeshData";

export interface SceneryInstance {
  x: number;
  y: number;
  z: number;
  yaw: number;
  /** Rule scale (multiplies the kind's base size). */
  scale: number;
  /** Small random tilt, radians (rocks, dead trees). */
  tiltX: number;
  tiltZ: number;
  /** Colour multiplier. */
  r: number;
  g: number;
  b: number;
  /** Geometry variant seed. */
  variant: number;
}

export type PlacementResult = Map<SceneryKind, SceneryInstance[]>;

/** Number of geometry variants per kind (the model-based kinds use 1 when the GLB loads). */
export const VARIANTS: Record<SceneryKind, number> = {
  conifer: 3,
  broadleaf: 2,
  deadTree: 2,
  bush: 1,
  rock: 1,
  grass: 1,
  cactus: 3,
};

const CELL = 25;
const MAX_PER_RULE = 80000;
const SLOPE_STEP = 1.5;

function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** Tint range per kind: [base rgb, jitter amplitude]. */
function tintFor(kind: SceneryKind, surface: MapDefinition["terrain"]["surface"], rnd: () => number): [number, number, number] {
  const b = 0.82 + rnd() * 0.3;
  const hue = (rnd() - 0.5) * 0.12;
  switch (kind) {
    case "grass": {
      const base: [number, number, number] = surface === "canyon" ? [1.25, 1.0, 0.6] : surface === "forest" ? [0.75, 0.95, 0.6] : [1.0, 1.05, 0.75];
      return [base[0] * b * (1 + hue), base[1] * b, base[2] * b * (1 - hue)];
    }
    case "rock": {
      const base: [number, number, number] = surface === "canyon" ? [1.15, 0.85, 0.7] : [0.95, 0.95, 0.95];
      return [base[0] * b, base[1] * b, base[2] * b];
    }
    default:
      return [b * (1 + hue), b, b * (1 - hue)];
  }
}

export function placeScenery(
  track: TrackLayout,
  map: MapDefinition,
  graphics: GraphicsConfig,
  terrainHeight?: (x: number, z: number) => number,
): PlacementResult {
  const out: PlacementResult = new Map();
  const density = graphics.sceneryDensity;
  if (density <= 0) return out;
  const ground = terrainHeight ?? ((x: number, z: number) => track.heightAt(x, z));
  const half = map.terrain.size / 2 - 4;
  const water = map.terrain.waterLevel;
  const seedBase = hashString(map.id);

  map.scenery.forEach((rule: SceneryRule, ruleIdx) => {
    if (rule.kind === "grass" && !graphics.grass) return;
    const rnd = makeRng(seedBase ^ Math.imul(ruleIdx + 1, 0x9e3779b1));
    const maxSlope = rule.maxSlope ?? Math.PI / 5;
    const reach = track.halfWidth + rule.maxRoadDistance + CELL;
    const cells = new Set<number>();
    const key = (cx: number, cz: number): number => (cx + 4096) * 8192 + (cz + 4096);
    for (const w of track.waypoints) {
      const x0 = Math.floor((w.x - reach) / CELL);
      const x1 = Math.floor((w.x + reach) / CELL);
      const z0 = Math.floor((w.z - reach) / CELL);
      const z1 = Math.floor((w.z + reach) / CELL);
      for (let cx = x0; cx <= x1; cx++) for (let cz = z0; cz <= z1; cz++) cells.add(key(cx, cz));
    }
    const sorted = [...cells].sort((a, b) => a - b);
    const perCell = (rule.density * density * CELL * CELL) / 10000;
    const list = out.get(rule.kind) ?? [];
    const variants = VARIANTS[rule.kind];
    for (const k of sorted) {
      const cx = Math.floor(k / 8192) - 4096;
      const cz = (k % 8192) - 4096;
      let n = Math.floor(perCell);
      if (rnd() < perCell - n) n++;
      for (let i = 0; i < n; i++) {
        const x = (cx + rnd()) * CELL;
        const z = (cz + rnd()) * CELL;
        // consume the random numbers unconditionally so rejections don't shift later placements
        const rYaw = rnd();
        const rScale = rnd();
        const rTilt1 = rnd();
        const rTilt2 = rnd();
        const rVar = rnd();
        const [tr, tg, tb] = tintFor(rule.kind, map.terrain.surface, rnd);
        if (Math.abs(x) > half || Math.abs(z) > half) continue;
        const d = track.distanceToRoad(x, z);
        if (d < Math.max(rule.minRoadDistance, 0.2) || d > rule.maxRoadDistance) continue;
        const y = ground(x, z);
        if (water !== undefined && y < water + 0.4) continue;
        const sx = (ground(x + SLOPE_STEP, z) - ground(x - SLOPE_STEP, z)) / (2 * SLOPE_STEP);
        const sz = (ground(x, z + SLOPE_STEP) - ground(x, z - SLOPE_STEP)) / (2 * SLOPE_STEP);
        if (Math.atan(Math.hypot(sx, sz)) > maxSlope) continue;
        const tiltAmp = rule.kind === "rock" ? 0.25 : rule.kind === "deadTree" ? 0.12 : rule.kind === "grass" ? 0.1 : 0.03;
        list.push({
          x,
          y,
          z,
          yaw: rYaw * Math.PI * 2,
          scale: rule.scale[0] + (rule.scale[1] - rule.scale[0]) * rScale,
          tiltX: (rTilt1 - 0.5) * 2 * tiltAmp,
          tiltZ: (rTilt2 - 0.5) * 2 * tiltAmp,
          r: tr,
          g: tg,
          b: tb,
          variant: Math.min(variants - 1, Math.floor(rVar * variants)),
        });
        if (list.length >= MAX_PER_RULE) break;
      }
    }
    out.set(rule.kind, list);
  });
  return out;
}
