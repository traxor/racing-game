// Landmarks: the hand-modelled landmark buildings of a city map (CitySpec.landmarks, Stockholm). Browser only (never built
// headless). Geometry comes from LandmarkModels.ts (pure, one triangle soup per surface class); this file builds the
// materials (one PBR material per surface class: brick, red render, sand render, cream stone, grey granite, copper roof,
// dark tin, gold, glass; the textured ones read CityRender's brick / plaster textures through LandmarkSurfacePlugin, no
// UVs and no vertex colours so the materials stay under WebGPU's 16 inter-stage varyings) and merges each landmark per
// material into one mesh. The meshes go through CityRender's `register`, so they share its visibility distances, frustum
// culling and shadow-caster queue like the city buildings. Draw calls: one per surface class a landmark uses (4-7), the
// window glass is a separate mesh that is only drawn within ~480 m.
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import type { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import type { Scene } from "@babylonjs/core/scene";
import type { LandmarkSpec } from "../maps/types";
import { LandmarkSurfacePlugin } from "./CityFacadePlugin";
import type { FacadeTextures } from "./CityFacadePlugin";
import { Soup } from "./CityGeometry";
import { LANDMARK_MATS, buildModel, modelOptions, placeLandmark } from "./LandmarkModels";
import type { LandmarkMat } from "./LandmarkModels";

/** Visible distance (m at drawDistance 1). */
const VISIBLE = { body: 1800, glass: 480 } as const;

export interface LandmarkTextures {
  brick: FacadeTextures | null;
  plaster: FacadeTextures | null;
}

export interface LandmarkBuildContext {
  scene: Scene;
  specs: readonly LandmarkSpec[];
  /** Ground height under a point (the landmark's base is the lowest of its corners and centre). */
  ground: (x: number, z: number) => number;
  /** Road surface height (bridge decks included), to lift Riksdagshuset's arch clear of the road. */
  roadHeight?: (x: number, z: number) => number;
  pause: () => Promise<void>;
  /** CityRender's PBR factory (disposed with the city). */
  pbr: (name: string, color: [number, number, number], roughness: number, metallic?: number) => PBRMaterial;
  textures: LandmarkTextures;
  /** Low texture preset: no window surrounds, fewer lattice struts. */
  low: boolean;
  /** CityRender's `register`: bounds, visibility distance, shadow-caster eligibility, stats. */
  register: (mesh: Mesh, visible: number, shadow: boolean, tris: number) => Mesh;
}

export interface LandmarkRender {
  /** 0 = day .. 1 = night: the window glass glows. */
  setNight(level: number): void;
  stats(): { landmarks: number; meshes: number; triangles: number };
}

const lin = (c: [number, number, number]): [number, number, number] => [
  Math.pow(c[0], 2.2),
  Math.pow(c[1], 2.2),
  Math.pow(c[2], 2.2),
];

/** Surface classes: sRGB colour, roughness, metallic; `tex` = which texture the tint multiplies. */
const SURFACES: Record<
  LandmarkMat,
  {
    color: [number, number, number];
    rough: number;
    metal: number;
    tex?: "brick" | "plaster";
    /** Emissive class: the colour and its intensity by day / at full night (setNight blends). */
    emissive?: { color: [number, number, number]; day: number; night: number };
  }
> = {
  brick: { color: [0.95, 0.66, 0.54], rough: 0.9, metal: 0, tex: "brick" },
  red: { color: [0.64, 0.3, 0.22], rough: 0.85, metal: 0, tex: "plaster" },
  sand: { color: [0.86, 0.68, 0.4], rough: 0.85, metal: 0, tex: "plaster" },
  cream: { color: [0.9, 0.85, 0.72], rough: 0.8, metal: 0, tex: "plaster" },
  grey: { color: [0.68, 0.66, 0.62], rough: 0.8, metal: 0, tex: "plaster" },
  copper: { color: [0.36, 0.6, 0.5], rough: 0.5, metal: 0.25 },
  tin: { color: [0.2, 0.2, 0.22], rough: 0.5, metal: 0.45 },
  gold: { color: [0.95, 0.75, 0.3], rough: 0.28, metal: 1 },
  glass: { color: [0.1, 0.12, 0.15], rough: 0.08, metal: 0.1 },
  // New York: stainless / bare steel, bridge-blue paint, modern curtain wall (no lit windows), lit crowns and signs, LED screens
  steel: { color: [0.74, 0.76, 0.78], rough: 0.28, metal: 0.9 },
  blue: { color: [0.14, 0.27, 0.5], rough: 0.5, metal: 0.55 },
  curtain: { color: [0.22, 0.3, 0.38], rough: 0.1, metal: 0.6 },
  lit: { color: [0.9, 0.86, 0.74], rough: 0.5, metal: 0, emissive: { color: [1, 0.8, 0.5], day: 0, night: 1.6 } },
  ledR: { color: [0.8, 0.08, 0.06], rough: 0.4, metal: 0, emissive: { color: [1, 0.12, 0.08], day: 0.35, night: 1.8 } },
  ledB: { color: [0.08, 0.2, 0.85], rough: 0.4, metal: 0, emissive: { color: [0.15, 0.35, 1], day: 0.35, night: 1.8 } },
  ledG: { color: [0.08, 0.7, 0.35], rough: 0.4, metal: 0, emissive: { color: [0.2, 1, 0.45], day: 0.35, night: 1.6 } },
  white: { color: [0.86, 0.87, 0.88], rough: 0.55, metal: 0.05 },
};

export async function buildLandmarks(ctx: LandmarkBuildContext): Promise<LandmarkRender> {
  const mats = {} as Record<LandmarkMat, PBRMaterial>;
  for (const k of LANDMARK_MATS) {
    const d = SURFACES[k];
    const m = ctx.pbr(`landmark_${k}`, k === "brick" || d.tex ? [1, 1, 1] : lin(d.color), d.rough, d.metal);
    m.environmentIntensity = k === "glass" ? 1.2 : 0.9;
    const t = d.tex === "brick" ? ctx.textures.brick : d.tex === "plaster" ? ctx.textures.plaster : null;
    if (d.tex && t) {
      new LandmarkSurfacePlugin(m, t, {
        tile: d.tex === "brick" ? 3.2 : 4.2,
        mode: d.tex === "brick" ? 0 : 1,
        meanLum: 0.232,
        tint: lin(d.color),
      });
    } else if (d.tex) m.albedoColor = new Color3(...lin(d.color));
    if (k === "glass") {
      m.zOffset = -2;
      m.emissiveColor = new Color3(1, 0.72, 0.4);
      m.emissiveIntensity = 0;
    }
    if (d.emissive) {
      m.emissiveColor = new Color3(...d.emissive.color);
      m.emissiveIntensity = d.emissive.day;
    }
    mats[k] = m;
  }
  const stat = { landmarks: 0, meshes: 0, triangles: 0 };

  for (const spec of ctx.specs) {
    await ctx.pause();
    const c = Math.cos(spec.heading);
    const s = Math.sin(spec.heading);
    let base = ctx.ground(spec.x, spec.z);
    for (const [u, v] of [
      [-1, -1],
      [-1, 1],
      [1, -1],
      [1, 1],
    ] as const) {
      const lu = u * spec.halfWidth * 0.9;
      const lv = v * spec.halfDepth * 0.9;
      base = Math.min(base, ctx.ground(spec.x + lu * c + lv * s, spec.z - lu * s + lv * c));
    }
    let deckRise = 0;
    if (spec.passage && ctx.roadHeight) {
      // the road through the passage may be on a bridge deck: sample it along the local z axis
      for (let k = -8; k <= 8; k++) {
        const lv = (k / 8) * spec.halfDepth;
        deckRise = Math.max(deckRise, ctx.roadHeight(spec.x + lv * s, spec.z + lv * c) - base);
      }
    }
    const model = buildModel(spec.kind, modelOptions(spec, !ctx.low, deckRise));
    stat.landmarks++;
    for (const k of LANDMARK_MATS) {
      const src = model[k];
      if (src.triangles === 0) continue;
      const world = new Soup();
      placeLandmark(src, world, spec, base);
      const mesh = new Mesh(`landmark_${spec.kind}_${k}`, ctx.scene);
      const vd = new VertexData();
      vd.positions = world.pos;
      vd.normals = world.nor;
      vd.indices = world.idx;
      vd.applyToMesh(mesh);
      mesh.material = mats[k];
      mesh.receiveShadows = k !== "glass";
      mesh.freezeWorldMatrix();
      ctx.register(mesh, k === "glass" ? VISIBLE.glass : VISIBLE.body, k !== "glass", world.triangles);
      stat.meshes++;
      stat.triangles += world.triangles;
    }
  }

  let lastNight = 0;
  return {
    setNight(level: number): void {
      const n = Math.min(1, Math.max(0, level));
      if (n === lastNight) return;
      lastNight = n;
      mats.glass.emissiveIntensity = 1.1 * n;
      for (const k of LANDMARK_MATS) {
        const e = SURFACES[k].emissive;
        if (e) mats[k].emissiveIntensity = e.day + (e.night - e.day) * n;
      }
    },
    stats: () => stat,
  };
}
