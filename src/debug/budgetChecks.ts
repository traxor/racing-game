// budget: headless render-cost model per map x preset (docs/PLAN-v9-performance.md, WP0.3). No GPU: it counts what the
// scenery / city visibility rules would draw from 12 camera points along the track, and asserts each metric against
// TUNING.perfBudget. A map whose data drifts over budget fails here. `npm run sim -- budget -v` prints the numbers.
import { Scene } from "@babylonjs/core/scene";
import { GRAPHICS_PRESETS, SHADOW_SETTINGS } from "../app/GraphicsConfig";
import type { GraphicsConfig } from "../app/GraphicsConfig";
import { TUNING } from "../config/tuning";
import type { PerfBudgetMetric } from "../config/tuning";
import { initPhysics } from "../core/Physics";
import { MAPS } from "../maps";
import { NYC_LANDMARKS } from "../maps/nycLandmarks";
import { THAMES_REACH } from "../maps/thamesReach";
import { MERIDIAN } from "../maps/meridianInternational";
import { TEST_OVAL } from "../maps/testOval";
import { LONG_TEST } from "../maps/longTest";
import { TRAINING_GROUNDS } from "../maps/trainingGrounds";
import { isGrand } from "../maps/scale";
import { visibleTileTriangles } from "../track/TerrainTiles";
import type { MapDefinition } from "../maps/types";
import { facadeOf } from "../scenery/CityGeometry";
import { placeScenery } from "../scenery/Placement";
import { lodFarBase, sceneryGroups, scenerySample } from "../scenery/Scenery";
import type { SceneryGroupInfo } from "../scenery/Scenery";
import type { CityBuilding } from "../track/City";
import { Track } from "../track/Track";
import type { UnitContext, UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

export const BUDGET_PRESETS = ["medium", "high"] as const;
export type BudgetPreset = (typeof BUDGET_PRESETS)[number];
/** Camera points per map, evenly spaced along the track centre line. */
export const BUDGET_CAMERA_POINTS = 12;

// Mirrors of CityRender's private CHUNK (100 m cells) and VISIBLE.buildings (800 m at drawDistance 1): keep in step.
const CITY_CHUNK = 100;
const CITY_BUILDINGS_VISIBLE = 800;

export type BudgetMetrics = Record<PerfBudgetMetric, number>;
const METRICS: readonly PerfBudgetMetric[] = [
  "sceneryInstances",
  "sceneryGroups",
  "cityMeshes",
  "cityBuildings",
  "terrainTriangles",
  "shadowCasters",
];

export interface CityChunkInfo {
  x: number;
  z: number;
  radius: number;
  buildings: number;
  /** Merged meshes of the chunk (one per facade material that has buildings). */
  meshes: number;
}

/** Buildings bucketed into CityRender's chunks: centroid, bounding radius, building count and mesh count. */
export function cityChunks(buildings: readonly CityBuilding[]): CityChunkInfo[] {
  const by = new Map<string, CityBuilding[]>();
  for (const b of buildings) {
    const id = `${Math.floor(b.x / CITY_CHUNK)},${Math.floor(b.z / CITY_CHUNK)}`;
    const list = by.get(id);
    if (list) list.push(b);
    else by.set(id, [b]);
  }
  const out: CityChunkInfo[] = [];
  for (const list of by.values()) {
    let sx = 0;
    let sz = 0;
    for (const b of list) {
      sx += b.x;
      sz += b.z;
    }
    const x = sx / list.length;
    const z = sz / list.length;
    let radius = 0;
    for (const b of list)
      radius = Math.max(radius, Math.hypot(b.x - x, b.z - z) + Math.hypot(b.halfWidth, b.halfDepth));
    out.push({ x, z, radius, buildings: list.length, meshes: new Set(list.map((b) => facadeOf(b.style))).size });
  }
  return out;
}

/** City meshes in view and buildings in them, and the buildings within the shadow caster range (chunk granularity). */
export function citySample(
  chunks: readonly CityChunkInfo[],
  camX: number,
  camZ: number,
  graphics: Pick<GraphicsConfig, "drawDistance" | "shadows">,
): { meshes: number; buildings: number; casters: number } {
  const range = graphics.shadows === "off" ? 0 : SHADOW_SETTINGS[graphics.shadows].casterRange;
  const out = { meshes: 0, buildings: 0, casters: 0 };
  for (const c of chunks) {
    const d = Math.hypot(c.x - camX, c.z - camZ) - c.radius;
    if (!(d < CITY_BUILDINGS_VISIBLE * graphics.drawDistance)) continue;
    out.meshes += c.meshes;
    out.buildings += c.buildings;
    if (d < range) out.casters += c.buildings;
  }
  return out;
}

/** Component-wise maximum over camera points. */
export function maxMetrics(samples: readonly BudgetMetrics[]): BudgetMetrics {
  const out: BudgetMetrics = {
    sceneryInstances: 0,
    sceneryGroups: 0,
    cityMeshes: 0,
    cityBuildings: 0,
    terrainTriangles: 0,
    shadowCasters: 0,
  };
  for (const s of samples) for (const k of METRICS) out[k] = Math.max(out[k], s[k]);
  return out;
}

export interface MapBudgetInput {
  track: Track;
  groups: Record<BudgetPreset, SceneryGroupInfo[]>;
  city: CityChunkInfo[];
}

/** The metrics of one map at one preset: the max over BUDGET_CAMERA_POINTS camera points. */
export function measureMap(map: MapDefinition, input: MapBudgetInput, preset: BudgetPreset): BudgetMetrics {
  const g = GRAPHICS_PRESETS[preset];
  const len = input.track.length;
  const res = map.terrain.resolution;
  const tiled = input.track.terrain.tiled;
  const samples: BudgetMetrics[] = [];
  for (let i = 0; i < BUDGET_CAMERA_POINTS; i++) {
    const f = input.track.spline.frame((len * i) / BUDGET_CAMERA_POINTS);
    const s = scenerySample(input.groups[preset], f.x, f.z, g, lodFarBase(map, "desktop"));
    const c = citySample(input.city, f.x, f.z, g);
    samples.push({
      sceneryInstances: s.instances,
      sceneryGroups: s.groups,
      cityMeshes: c.meshes,
      cityBuildings: c.buildings,
      // a tiled terrain draws the tiles in view range, each at its LOD (a single-grid map draws its one mesh)
      terrainTriangles: tiled
        ? visibleTileTriangles(tiled, map.terrain.tiles!, f.x, f.z, TUNING.longMap.terrain.cullDistance)
        : (res - 1) * (res - 1) * 2,
      shadowCasters: s.casterInstances + c.casters,
    });
  }
  return maxMetrics(samples);
}

async function buildInput(
  map: MapDefinition,
  ctx: UnitContext,
): Promise<{ input: MapBudgetInput; dispose: () => void }> {
  const scene = new Scene(ctx.engine);
  await initPhysics(scene, ctx.wasmBinary);
  const track = new Track(scene, map, { lite: true });
  const groups = {} as Record<BudgetPreset, SceneryGroupInfo[]>;
  for (const p of BUDGET_PRESETS) {
    groups[p] = sceneryGroups(
      placeScenery(track, map, GRAPHICS_PRESETS[p], (x, z) => track.terrain.terrainHeight(x, z)),
    );
  }
  return { input: { track, groups, city: cityChunks(track.city?.buildings ?? []) }, dispose: () => scene.dispose() };
}

/** Placed scenery instances per km per `mapId:preset` (grand maps); filled by the suites. */
export const measuredPerKm = new Map<string, number>();

/** Measured maxima per `mapId:preset`; filled by the suites. */
export const measured = new Map<string, BudgetMetrics>();

function mapSuite(map: MapDefinition): UnitSuite {
  return {
    name: `budget: ${map.id}`,
    run: async (r: UnitRecorder, ctx: UnitContext) => {
      const { input, dispose } = await buildInput(map, ctx);
      try {
        for (const preset of BUDGET_PRESETS) {
          const m = measureMap(map, input, preset);
          measured.set(`${map.id}:${preset}`, m);
          const byMap = TUNING.perfBudgetByMap[map.id]?.[preset];
          const budget: BudgetMetrics = byMap
            ? (Object.fromEntries(METRICS.map((k, i) => [k, byMap[i]!])) as BudgetMetrics)
            : TUNING.perfBudget[preset];
          for (const k of METRICS)
            r.ok(`${preset} ${k} = ${m[k]} <= ${budget[k]}`, m[k] <= budget[k], String(m[k]), `<= ${budget[k]}`);
          // a grand map is also budgeted per km: the placed instances over the whole lap (plan v31 WP7)
          const perKm = TUNING.longMap.perKm[map.id]?.[preset];
          if (isGrand(map) && perKm !== undefined) {
            let total = 0;
            for (const g of input.groups[preset]) total += g.instances;
            const per = total / (input.track.length / 1000);
            measuredPerKm.set(`${map.id}:${preset}`, per);
            r.ok(
              `${preset} placed instances per km = ${per.toFixed(0)} <= ${perKm}`,
              per <= perKm,
              per.toFixed(0),
              `<= ${perKm}`,
            );
          }
        }
      } finally {
        dispose();
      }
    },
  };
}

function helperSuite(): UnitSuite {
  return {
    name: "unit: budget helpers",
    run: (r: UnitRecorder) => {
      // two grass instances in one 100 m cell, one conifer in a 200 m cell
      const placed = new Map([
        [
          "grass",
          [
            { x: 10, z: 10 },
            { x: 20, z: 20 },
          ],
        ],
        ["conifer", [{ x: 50, z: 50 }]],
      ] as const);
      const groups = sceneryGroups(placed);
      r.eq("groups: one per chunk x kind", groups.length, 2);
      r.eq("groups: grass instances", groups.find((g) => g.kind === "grass")?.instances, 2);
      const g = { drawDistance: 1, grassDensity: 1, shadows: "high" } as const;
      const near = scenerySample(groups, 50, 50, g);
      r.eq("sample near: everything drawn", [near.instances, near.groups], [3, 2]);
      r.eq("sample near: only the conifer casts", [near.casterInstances, near.casterGroups], [1, 1]);
      const mid = scenerySample(groups, 600, 0, g);
      r.eq("sample 600 m away: grass gone, conifer drawn", [mid.instances, mid.groups], [1, 1]);
      r.eq("sample 600 m away: far conifer casts nothing", mid.casterInstances, 0);
      r.eq("sample 2 km away: nothing", scenerySample(groups, 2000, 0, g).instances, 0);
      r.eq("drawDistance scales the range", scenerySample(groups, 600, 0, { ...g, drawDistance: 0.3 }).instances, 0);
      r.eq("shadows off: no casters", scenerySample(groups, 50, 50, { ...g, shadows: "off" }).casterInstances, 0);
      const b = (x: number, z: number, style: CityBuilding["style"]): CityBuilding => ({
        x,
        y: 0,
        z,
        halfWidth: 5,
        halfDepth: 5,
        heading: 0,
        height: 20,
        style,
        seed: 1,
      });
      const chunks = cityChunks([
        b(10, 10, "towers"),
        b(20, 20, "towers"),
        b(30, 30, "warehouse"),
        b(5000, 5000, "towers"),
      ]);
      r.eq("city chunks: two cells", chunks.length, 2);
      const c0 = citySample(chunks, 0, 0, { drawDistance: 1, shadows: "high" });
      r.eq("city sample: near cell only, with its casters", [c0.buildings, c0.casters], [3, 3]);
      r.eq("city sample: both facade materials", c0.meshes, 2);
      r.eq(
        "city sample: shadows off, no casters",
        citySample(chunks, 0, 0, { drawDistance: 1, shadows: "off" }).casters,
        0,
      );
      const hi: BudgetMetrics = {
        sceneryInstances: 4,
        sceneryGroups: 3,
        cityMeshes: 0,
        cityBuildings: 0,
        terrainTriangles: 2,
        shadowCasters: 7,
      };
      const lo: BudgetMetrics = { ...hi, sceneryInstances: 1, sceneryGroups: 5, shadowCasters: 0 };
      r.eq("maxMetrics: component-wise", maxMetrics([hi, lo]), { ...hi, sceneryGroups: 5 });
    },
  };
}

export function budgetSuites(): UnitSuite[] {
  return [
    helperSuite(),
    ...[TEST_OVAL, ...MAPS, NYC_LANDMARKS, THAMES_REACH, MERIDIAN, TRAINING_GROUNDS, LONG_TEST].map(mapSuite),
  ];
}
