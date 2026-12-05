// CarModel: procedural sports-coupe visuals (no assets, no earcut: lofted ribbons + merged primitives).
// Built in a "ground-up" frame (y = 0 is the road, +z = front, x = right) and parented to a node that
// sits at the chassis-space height of the road, so the model lines up with the collider and wheels.
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Matrix } from "@babylonjs/core/Maths/math.vector";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { Scene } from "@babylonjs/core/scene";
import { TUNING } from "../config/tuning";
import { CarPaintPlugin } from "./CarPaintPlugin";

export interface WheelParts {
  /** position + steer */
  pivot: TransformNode;
  /** rotation.x = spin angle */
  spin: TransformNode;
}

export interface CarModel {
  meshes: Mesh[];
  nodes: TransformNode[];
  wheels: WheelParts[];
  materials: PBRMaterial[];
  /** Brake lights on/off; `dt` (s) eases the glow (omitted: jump). */
  setBraking(on: boolean, dt?: number): void;
  /** Multiplies the paint's HDR reflection strength (per-map look, see Environment.paintEnvScale). */
  setPaintEnvScale(scale: number): void;
  /** Reflection source of the paint, glass and rims: a dynamic cube (CarReflectionProbe) or null for the scene's
   *  static environment. */
  setReflectionTexture(tex: BaseTexture | null): void;
}

// nominal dimensions the tables below were drawn for
const NOM_W = 1.9;
const NOM_L = 4.4;

type Row = number[];
/** Piecewise-linear lookup over rows whose first column is z (sorted descending). */
function sample(rows: Row[], z: number): Row {
  if (z >= rows[0]![0]!) return rows[0]!;
  for (let i = 1; i < rows.length; i++) {
    const a = rows[i - 1]!;
    const b = rows[i]!;
    if (z >= b[0]!) {
      const t = (z - b[0]!) / (a[0]! - b[0]!);
      return a.map((v, k) => b[k]! + (v - b[k]!) * t);
    }
  }
  return rows[rows.length - 1]!;
}

// lower body: z, half width, bottom y, shoulder y, centre dip (hood/deck sits lower than the fenders)
const BODY: Row[] = [
  [2.19, 0.62, 0.3, 0.46, 0.0],
  [2.1, 0.74, 0.27, 0.5, 0.015],
  [1.95, 0.83, 0.25, 0.56, 0.035],
  [1.7, 0.9, 0.24, 0.64, 0.06],
  [1.35, 0.95, 0.22, 0.74, 0.08],
  [0.95, 0.95, 0.21, 0.8, 0.06],
  [0.3, 0.95, 0.21, 0.82, 0.0],
  [-0.6, 0.95, 0.21, 0.82, 0.0],
  [-1.35, 0.95, 0.22, 0.86, 0.04],
  [-1.8, 0.92, 0.25, 0.86, 0.05],
  [-2.0, 0.9, 0.28, 0.83, 0.045],
  [-2.1, 0.88, 0.31, 0.8, 0.035],
  [-2.19, 0.84, 0.37, 0.76, 0.02],
];
// greenhouse: z, half width at belt, belt y, half width at roof, roof y
const CABIN: Row[] = [
  [0.95, 0.78, 0.78, 0.78, 0.79],
  [0.55, 0.77, 0.82, 0.66, 1.04],
  [0.2, 0.76, 0.83, 0.6, 1.2],
  [-0.15, 0.76, 0.83, 0.58, 1.25],
  [-0.6, 0.76, 0.84, 0.57, 1.23],
  [-1.1, 0.78, 0.86, 0.62, 1.1],
  [-1.55, 0.82, 0.87, 0.72, 0.95],
  [-1.85, 0.85, 0.88, 0.8, 0.88],
];

const bodyZs = [2.19, 2.1, 2.02, 1.9, 1.75, 1.55, 1.35, 1.1, 0.8, 0.3, -0.3, -0.8, -1.2, -1.5, -1.8, -2.0, -2.1, -2.19];
const cabinZs = [0.95, 0.75, 0.55, 0.38, 0.2, 0.0, -0.3, -0.6, -0.9, -1.1, -1.35, -1.55, -1.7, -1.85];

function ribbon(name: string, paths: Vector3[][], closePath: boolean, scene: Scene, flip = false): Mesh {
  return MeshBuilder.CreateRibbon(name, { pathArray: paths, closePath, sideOrientation: flip ? Mesh.BACKSIDE : Mesh.FRONTSIDE }, scene);
}

/** Mirror a right-half polyline (centre -> centre) into a loop / arch. */
function mirrorLoop(half: [number, number][], z: number, closeLoop: boolean): Vector3[] {
  const right = half.map(([x, y]) => new Vector3(x, y, z));
  const left = half
    .slice(1, closeLoop ? -1 : undefined)
    .reverse()
    .map(([x, y]) => new Vector3(-x, y, z));
  return [...right, ...left];
}

function bodySection(z: number): Vector3[] {
  const [, w, yb, ys, dip] = sample(BODY, z) as [number, number, number, number, number];
  const half: [number, number][] = [
    [0, yb],
    [0.8 * w, yb],
    [0.97 * w, yb + 0.06],
    [w, yb + 0.45 * (ys - yb)],
    [0.99 * w, ys - 0.07],
    [0.9 * w, ys - 0.02],
    [0.6 * w, ys - dip * 0.45],
    [0.3 * w, ys - dip * 0.85],
    [0, ys - dip],
  ];
  // closed loop: centre-bottom ... centre-top ... back down the left side (closePath joins to start)
  return mirrorLoop(half, z, true);
}

function collapsed(path: Vector3[], z: number): Vector3[] {
  let y = 0;
  for (const p of path) y += p.y;
  y /= path.length;
  return path.map(() => new Vector3(0, y, z));
}

function cabinSection(z: number): Vector3[] {
  const [, wb, yBelt, wr, yr] = sample(CABIN, z) as [number, number, number, number, number];
  const half: [number, number][] = [
    [wb, yBelt - 0.03],
    [(wb + wr) / 2 + 0.01, (yBelt + yr) / 2],
    [wr, yr - 0.05],
    [0.6 * wr, yr - 0.012],
    [0, yr],
  ];
  return mirrorArch(half, z);
}

/** Left belt -> roof centre -> right belt (x increasing). */
function mirrorArch(half: [number, number][], z: number): Vector3[] {
  const left = half.map(([x, y]) => new Vector3(-x, y, z));
  const right = half
    .slice(0, -1)
    .reverse()
    .map(([x, y]) => new Vector3(x, y, z));
  return [...left, ...right];
}

function roofSection(z: number): Vector3[] {
  const [, , , wr, yr] = sample(CABIN, z) as [number, number, number, number, number];
  const half: [number, number][] = [
    [0.85 * wr, yr - 0.024],
    [0.6 * wr, yr],
    [0, yr + 0.012],
  ];
  // from left edge over the top to the right edge
  const left = half.map(([x, y]) => new Vector3(-x, y, z));
  const right = half
    .slice(0, -1)
    .reverse()
    .map(([x, y]) => new Vector3(x, y, z));
  return [...left, ...right];
}

function box(name: string, scene: Scene, w: number, h: number, d: number, x: number, y: number, z: number, rx = 0, rz = 0): Mesh {
  const m = MeshBuilder.CreateBox(name, { width: w, height: h, depth: d }, scene);
  m.position.set(x, y, z);
  m.rotation.set(rx, 0, rz);
  return m;
}

function merge(name: string, parts: Mesh[]): Mesh {
  for (const p of parts) p.computeWorldMatrix(true);
  const m = Mesh.MergeMeshes(parts, true, true)!;
  m.name = name;
  return m;
}

/** Tyre (rubber, with the recessed rim dish) and the metal rim parts, built with the axle along Y, outer face at +Y. */
function wheelMeshes(scene: Scene, n: string, side: number, r: number): { tyre: Mesh; rim: Mesh } {
  const tyreShape = [
    [0, 0.04],
    [r - 0.09, 0.04],
    [r - 0.085, 0.135],
    [r - 0.06, 0.15],
    [r - 0.01, 0.12],
    [r, 0.07],
    [r, -0.07],
    [r - 0.01, -0.12],
    [r - 0.06, -0.15],
    [r - 0.09, -0.1],
    [0, -0.1],
  ].map(([x, y]) => new Vector3(x!, y!, 0));
  const tyre = MeshBuilder.CreateLathe(`${n}_tyre`, { shape: tyreShape, tessellation: 22, sideOrientation: Mesh.BACKSIDE }, scene);

  const parts: Mesh[] = [];
  const lipShape = [
    [r - 0.1, 0.12],
    [r - 0.082, 0.16],
    [r - 0.055, 0.16],
    [r - 0.055, 0.14],
  ].map(([x, y]) => new Vector3(x!, y!, 0));
  parts.push(MeshBuilder.CreateLathe(`${n}_lip`, { shape: lipShape, tessellation: 22, sideOrientation: Mesh.BACKSIDE }, scene));
  const hub = MeshBuilder.CreateCylinder(`${n}_hub`, { diameter: 0.12, height: 0.05, tessellation: 10 }, scene);
  hub.position.y = 0.065;
  parts.push(hub);
  const spokeLen = r - 0.1 - 0.04;
  for (let k = 0; k < 5; k++) {
    const a = (k / 5) * Math.PI * 2;
    const spoke = MeshBuilder.CreateBox(`${n}_spoke${k}`, { width: spokeLen, height: 0.03, depth: 0.05 }, scene);
    spoke.bakeTransformIntoVertices(Matrix.Translation(0.04 + spokeLen / 2, 0, 0));
    spoke.bakeTransformIntoVertices(Matrix.RotationY(a));
    spoke.position.y = 0.085;
    parts.push(spoke);
    const bolt = MeshBuilder.CreateCylinder(`${n}_bolt${k}`, { diameter: 0.025, height: 0.03, tessellation: 6 }, scene);
    const ba = a + Math.PI / 5;
    bolt.position.set(Math.cos(ba) * 0.065, 0.1, -Math.sin(ba) * 0.065);
    parts.push(bolt);
  }
  const rim = merge(`${n}_rim`, parts);
  // axle along X: right wheels face +x (+Y -> +X is RotationZ(-90deg)), left wheels face -x
  const m = Matrix.RotationZ(side > 0 ? -Math.PI / 2 : Math.PI / 2);
  tyre.bakeTransformIntoVertices(m);
  rim.bakeTransformIntoVertices(m);
  return { tyre, rim };
}

export function buildCarModel(scene: Scene, parent: TransformNode, name: string, color: Color3, groundY: number, wheelAnchors: Vector3[]): CarModel {
  const c = TUNING.car;
  const v = c.visual;
  const n = name;
  const root = new TransformNode(`${n}_model`, scene);
  root.parent = parent;
  root.position.y = groundY;

  // ---------------------------------------------------------------- materials
  const paint = new PBRMaterial(`${n}_paint`, scene);
  paint.albedoColor = color;
  paint.metallic = v.paintMetallic;
  paint.roughness = v.paintRoughness;
  paint.environmentIntensity = v.paintEnvIntensity;
  paint.clearCoat.isEnabled = true;
  paint.clearCoat.intensity = v.clearCoatIntensity;
  paint.clearCoat.roughness = v.clearCoatRoughness;
  paint.clearCoat.indexOfRefraction = v.clearCoatIor;
  try {
    new CarPaintPlugin(paint, { size: v.flakeSize, normal: v.flakeNormal, sparkle: v.flakeSparkle, fadeStart: v.flakeFadeStart, fadeEnd: v.flakeFadeEnd });
  } catch (e) {
    console.warn("[car] flake paint unavailable", e);
  }
  const glass = new PBRMaterial(`${n}_glass`, scene);
  glass.albedoColor = new Color3(...v.glassTint);
  glass.metallic = 0;
  glass.roughness = v.glassRoughness;
  glass.environmentIntensity = v.glassEnvIntensity;
  glass.clearCoat.isEnabled = true; // a second, sharper reflection layer: glossy dark glass
  glass.clearCoat.intensity = 0.5;
  glass.clearCoat.roughness = 0.02;
  const trim = new PBRMaterial(`${n}_trim`, scene);
  trim.albedoColor = new Color3(0.03, 0.03, 0.035);
  trim.metallic = 0.1;
  trim.roughness = 0.55;
  const rubber = new PBRMaterial(`${n}_rubber`, scene);
  rubber.albedoColor = new Color3(0.035, 0.035, 0.04);
  rubber.metallic = 0;
  rubber.roughness = v.tyreRoughness;
  const metal = new PBRMaterial(`${n}_rim`, scene);
  metal.albedoColor = new Color3(0.62, 0.63, 0.66);
  metal.metallic = v.rimMetallic;
  metal.roughness = v.rimRoughness;
  if (v.rimAnisotropy > 0) {
    metal.anisotropy.isEnabled = true;
    metal.anisotropy.intensity = v.rimAnisotropy;
  }
  // light lenses: emissive HDR colour (bloom picks up what is above the threshold)
  const tail = new PBRMaterial(`${n}_tail`, scene);
  tail.albedoColor = new Color3(0.25, 0.01, 0.01);
  tail.metallic = 0;
  tail.roughness = 0.2;
  const head = new PBRMaterial(`${n}_head`, scene);
  head.albedoColor = new Color3(0.8, 0.8, 0.75);
  head.metallic = 0;
  head.roughness = 0.12;
  head.emissiveColor = new Color3(1, 0.95, 0.8).scale(v.headEmissive);
  const materials = [paint, glass, trim, rubber, metal, tail, head];
  let tailGlow = v.tailIdle;
  const setBraking = (on: boolean, dt = 1): void => {
    const target = on ? v.tailBrake : v.tailIdle;
    tailGlow += (target - tailGlow) * Math.min(1, dt * v.tailFade);
    tail.emissiveColor.set(tailGlow, tailGlow * 0.07, tailGlow * 0.05);
  };
  setBraking(false);

  const meshes: Mesh[] = [];
  const statics: Mesh[] = [];
  const finishStatic = (m: Mesh, mat: PBRMaterial): void => {
    if (Math.abs(c.width / NOM_W - 1) > 1e-3 || Math.abs(c.length / NOM_L - 1) > 1e-3) {
      m.bakeTransformIntoVertices(Matrix.Scaling(c.width / NOM_W, 1, c.length / NOM_L));
    }
    m.material = mat;
    m.parent = root;
    m.isPickable = false;
    meshes.push(m);
    statics.push(m);
  };

  // ---------------------------------------------------------------- paint: body, roof, mirrors, wing end plates
  const bodyPaths = bodyZs.map(bodySection);
  const noseCap = collapsed(bodyPaths[0]!, 2.2);
  const tailCap = collapsed(bodyPaths[bodyPaths.length - 1]!, -2.2);
  const body = ribbon(`${n}_body`, [noseCap, ...bodyPaths, tailCap], true, scene, true);
  const roof = ribbon(`${n}_roof`, [0.25, 0.1, -0.2, -0.5, -0.8, -1.05, -1.25].map(roofSection), false, scene);
  const paintParts: Mesh[] = [body, roof];
  for (const sx of [-1, 1]) {
    paintParts.push(box(`${n}_mirror${sx}`, scene, 0.1, 0.07, 0.15, sx * 0.9, 0.9, 0.62));
    paintParts.push(box(`${n}_plate${sx}`, scene, 0.025, 0.16, 0.38, sx * 0.8, 1.1, -2.0));
  }
  finishStatic(merge(`${n}_paintMesh`, paintParts), paint);

  // ---------------------------------------------------------------- glass
  finishStatic(ribbon(`${n}_glassMesh`, cabinZs.map(cabinSection), false, scene), glass);

  // ---------------------------------------------------------------- trim: splitter, skirts, grille, diffuser, exhausts, wing
  const trimParts: Mesh[] = [
    box(`${n}_splitter`, scene, 1.78, 0.03, 0.36, 0, 0.19, 2.02),
    box(`${n}_grille`, scene, 0.9, 0.07, 0.03, 0, 0.37, 2.18),
    box(`${n}_diffuser`, scene, 1.3, 0.1, 0.3, 0, 0.3, -2.05),
    box(`${n}_wing`, scene, 1.6, 0.035, 0.34, 0, 1.08, -2.0, 0.08),
  ];
  for (const sx of [-1, 1]) {
    trimParts.push(box(`${n}_skirt${sx}`, scene, 0.06, 0.07, 2.0, sx * 0.93, 0.25, 0));
    trimParts.push(box(`${n}_upright${sx}`, scene, 0.05, 0.24, 0.1, sx * 0.45, 0.96, -1.98));
    const ex = MeshBuilder.CreateCylinder(`${n}_exhaust${sx}`, { diameter: 0.09, height: 0.14, tessellation: 8 }, scene);
    ex.rotation.x = Math.PI / 2;
    ex.position.set(sx * 0.4, 0.33, -2.12);
    trimParts.push(ex);
  }
  finishStatic(merge(`${n}_trimMesh`, trimParts), trim);

  // ---------------------------------------------------------------- lights (emissive)
  const noseSlope = Math.atan2(sample(BODY, 1.95)[3]! - sample(BODY, 2.1)[3]!, 0.15);
  const headParts: Mesh[] = [];
  for (const sx of [-1, 1]) {
    const hy = sample(BODY, 1.98);
    headParts.push(box(`${n}_head${sx}`, scene, 0.36, 0.05, 0.26, sx * 0.55, hy[3]! - hy[4]! * 0.3 - 0.02, 1.98, noseSlope));
  }
  finishStatic(merge(`${n}_headMesh`, headParts), head);
  const tailParts: Mesh[] = [box(`${n}_tailbar`, scene, 1.5, 0.045, 0.04, 0, 0.62, -2.18)];
  for (const sx of [-1, 1]) tailParts.push(box(`${n}_tailpod${sx}`, scene, 0.3, 0.11, 0.04, sx * 0.62, 0.62, -2.18));
  finishStatic(merge(`${n}_tailMesh`, tailParts), tail);

  // ---------------------------------------------------------------- wheels
  const r = c.wheelRadius;
  const wheels: WheelParts[] = [];
  const nodes: TransformNode[] = [root];
  for (let i = 0; i < 4; i++) {
    const side = wheelAnchors[i]!.x > 0 ? 1 : -1;
    const pivot = new TransformNode(`${n}_wheel${i}`, scene);
    pivot.parent = parent;
    pivot.position.copyFrom(wheelAnchors[i]!);
    const spin = new TransformNode(`${n}_spin${i}`, scene);
    spin.parent = pivot;
    const { tyre, rim } = wheelMeshes(scene, `${n}_w${i}`, side, r);
    for (const [m, mat] of [
      [tyre, rubber],
      [rim, metal],
    ] as const) {
      m.material = mat;
      m.parent = spin;
      m.isPickable = false;
      meshes.push(m);
    }
    nodes.push(pivot, spin);
    wheels.push({ pivot, spin });
  }
  // With the dynamic probe the reflections are real (the reflected direction, not the old sky look-up that the
  // base values were tuned for), so the paint and glass get the probe* multipliers from tuning.ts.
  let envScale = 1;
  let probe = false;
  const applyEnv = (): void => {
    paint.environmentIntensity = v.paintEnvIntensity * envScale * (probe ? v.probePaintEnv : 1);
    paint.clearCoat.intensity = v.clearCoatIntensity * envScale * (probe ? v.probeClearCoat : 1);
    paint.clearCoat.indexOfRefraction = probe ? v.probeClearCoatIor : v.clearCoatIor;
    paint.roughness = probe ? v.probePaintRoughness : v.paintRoughness;
    glass.environmentIntensity = v.glassEnvIntensity * (probe ? v.probeGlassEnv : 1);
  };
  const setPaintEnvScale = (scale: number): void => {
    envScale = scale;
    applyEnv();
  };
  const setReflectionTexture = (tex: BaseTexture | null): void => {
    const mats = [paint, glass, metal];
    for (const m of mats) m.reflectionTexture = tex;
    probe = tex !== null;
    applyEnv();
    if (!tex) {
      // Back to the scene environment (a SKYBOX_MODE texture): Babylon only resets the spherical-harmonics defines
      // of a cube lookup when the texture is not in skybox mode, so the stale USESPHERICALINVERTEX would add a
      // 17th varying to the prepass pipeline (WebGPU limit 16). A fresh defines object per submesh avoids that.
      for (const mesh of meshes) {
        if (!mesh.material || !mats.includes(mesh.material as PBRMaterial)) continue;
        for (const sm of mesh.subMeshes ?? []) sm.materialDefines = null;
      }
    }
  };
  return { meshes, nodes, wheels, materials, setBraking, setPaintEnvScale, setReflectionTexture };
}
