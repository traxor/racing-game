// Damage geometry of one car: the static body meshes (one per material, as always) rebuilt so that every vertex belongs
// to exactly one part (damageParts.ts), the painted shell is cut into panels, the paint can be denser, and the inner
// structure sits in the same meshes, collapsed. Nothing deforms here: this only builds the buffers WP3 will rewrite.
//
//   "base"  panels, part ranges, inner structure
//   "dense" the same plus split paint edges (no paint edge longer than its part's DENSE_EDGE_M)
// The paint vertices are split where a crease of the fold model can pass (creaseSplit.ts), so a fold can give its two sides
// different normals (see deform.ts); nothing else is split.
//
// The merged meshes of the undamaged car (`damage: "off"`) are not touched by any of this.
import { TUNING } from "../../config/tuning";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import type { Matrix } from "@babylonjs/core/Maths/math.vector";
import type { Scene } from "@babylonjs/core/scene";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import type { BodyCtx, BodyParts } from "./body";
import type { DetailParts } from "./details";
import { buildInner } from "./innerStructure";
import { DENSE_EDGE_M, RANGE_IDS, isInner } from "./damageParts";
import type { Bounds, RangeId } from "./damageParts";
import { bodySection } from "./body";
import { outlineMaxHalfWidth, panelLines, shellPart } from "./panelLines";
import type { Outline, PanelLines } from "./panelLines";
import { buildFoldModel, rememberFoldModel } from "./foldModel";
import type { ModelMesh } from "./foldModel";
import { splitAtCreases } from "./creaseSplit";
import type { Ranged } from "./soup";
import { appendMesh, cutByPlane, cutByPlaneN, newSoup, sortByTag, splitLongEdges } from "./soup";
import type { CutBox, Soup } from "./soup";

export type DamageMode = "base" | "dense";

/** The static meshes of a car, by material. */
export const MESH_KEYS = ["paint", "glass", "trim", "metal", "lens", "head", "tail"] as const;
export type MeshKey = (typeof MESH_KEYS)[number];

export interface PartRange {
  id: RangeId;
  start: number;
  count: number;
}

export interface DamageMeshData {
  key: MeshKey;
  mesh: Mesh;
  /** rest positions (x y z per vertex), inner structure unfolded; the mesh's own buffer has it collapsed */
  rest: Float32Array;
  restNormals: Float32Array;
  indices: Uint32Array;
  /** one contiguous vertex range per part that has vertices in this mesh */
  ranges: PartRange[];
  /** vertex -> weld group: copies of one seam vertex (same place, same normal) share a group */
  weld: Int32Array;
  /** bounds of every range at rest (the model frame) */
  bounds: Partial<Record<RangeId, Bounds>>;
}

export interface DamageGeometry {
  mode: DamageMode;
  meshes: DamageMeshData[];
}

// ---------------------------------------------------------------------------------------------------- tagging

const SHELL = RANGE_IDS.length; // temporary tag of the painted shell: its triangles get a part after the cuts
const LINER = SHELL + 1; // temporary tag of the dark lining under the shell: its ends belong to the bumpers
const tagOf = (id: RangeId): number => RANGE_IDS.indexOf(id);

const sideOf = (sign: string): "L" | "R" => (sign === "-1" ? "L" : "R");

/** Part of a body or detail mesh from its name (without the car's prefix), or null when nothing claims it. */
export function partOfMesh(short: string, c: BodyCtx): RangeId | "shell" | null {
  const sides = c.p.glass.side.length;
  const hasBoot = !!c.p.panels.bootLid;
  let m: RegExpMatchArray | null;
  if (short === "shell") return "shell";
  if (short === "liner") return "floor";
  if (short === "cabin") return "roof";
  if ((m = short.match(/^(?:glass|frame)(\d+)$/))) {
    const k = Number(m[1]);
    return k < sides ? "glassL" : k < 2 * sides ? "glassR" : k === 2 * sides ? "windscreen" : "rearScreen";
  }
  if ((m = short.match(/^(?:hlHousing|hlBezel|hlLens|hlLed)(-?1)/))) return `head${sideOf(m[1]!)}`;
  if ((m = short.match(/^tl(?:Frame|Lens|Strip)(-?1)/))) return `tail${sideOf(m[1]!)}`;
  // a lid that hangs open must not take the tail light bar (it stays on the tail panel)
  if (short === "tlBar") return hasBoot && !c.p.aero.rear.onLid ? "bootLid" : "bumperR";
  if ((m = short.match(/^(?:mirror|mirrorFace|stalk)(-?1)$/))) return `mirror${sideOf(m[1]!)}`;
  if (/^(?:splitter|grille|slat\d+|pb(?:Bar|Post|Stay).*|aux(?:Rim)?-?1|hook(?:Plate)?-?1|intake-?1)$/.test(short))
    return "bumperF";
  if ((m = short.match(/^rd(?:Hinge|Handle|Lining)(-?1)\d*$/))) return `rearDoor${sideOf(m[1]!)}`;
  if (short === "rdGap") return "rearDoorR";
  if ((m = short.match(/^slide(?:Gap|Rail)(-?1)\d*$/))) return `sill${sideOf(m[1]!)}`;
  if (/^roof(?:Rail|Bar)/.test(short)) return "roof";
  if ((m = short.match(/^(?:sill|vent|bladeIntake|bedGap)(-?1)\d*$/)) || (m = short.match(/^blade(-?1)[\d.]+$/)))
    return `sill${sideOf(m[1]!)}`;
  if ((m = short.match(/^clad[fr](-?1)$/))) return `sill${sideOf(m[1]!)}`;
  if ((m = short.match(/^handle(-?1)$/))) return `door${sideOf(m[1]!)}`;
  if (/^(?:diffuser|fin\d+|plateRecess|plate)$/.test(short)) return "bumperR";
  if ((m = short.match(/^(?:exTube|exInner)(-?1)$/))) return `exhaust${sideOf(m[1]!)}`;
  if (short === "lip" && c.p.aero.rear.onLid) return "bootLid";
  if (/^(?:wing|endplate-?1|mount-?1\d+|lip|roofSpoiler|spoilerFin-?1|rollBar\S+)$/.test(short)) return "wing";
  if (/^(?:scoop|scoopMouth)$/.test(short)) return "roof";
  if (/^hoodScoop(?:Mouth)?$/.test(short)) return "hood";
  if ((m = short.match(/^(?:doorGap|handle2)(-?1)\d*$/))) return `door${sideOf(m[1]!)}`;
  if (/^(?:arm[fr]-?1[ul]|flap[fr]-?1)$/.test(short)) return "floor";
  return null;
}

// ---------------------------------------------------------------------------------------------------- merging

const BIG = 100;

function addMesh(soup: Soup, m: Mesh, tag: number): void {
  m.computeWorldMatrix(true);
  const wm: Matrix = m.getWorldMatrix();
  const e = wm.m;
  const pos = m.getVerticesData("position")!;
  const nor = m.getVerticesData("normal")!;
  const uv = m.getVerticesData("uv");
  const idx = m.getIndices()!;
  const P = new Float32Array(pos.length);
  const N = new Float32Array(nor.length);
  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i]!;
    const y = pos[i + 1]!;
    const z = pos[i + 2]!;
    P[i] = x * e[0]! + y * e[4]! + z * e[8]! + e[12]!;
    P[i + 1] = x * e[1]! + y * e[5]! + z * e[9]! + e[13]!;
    P[i + 2] = x * e[2]! + y * e[6]! + z * e[10]! + e[14]!;
    const nx = nor[i]!;
    const ny = nor[i + 1]!;
    const nz = nor[i + 2]!;
    N[i] = nx * e[0]! + ny * e[4]! + nz * e[8]!;
    N[i + 1] = nx * e[1]! + ny * e[5]! + nz * e[9]!;
    N[i + 2] = nx * e[2]! + ny * e[6]! + nz * e[10]!;
  }
  const det =
    e[0]! * (e[5]! * e[10]! - e[6]! * e[9]!) -
    e[1]! * (e[4]! * e[10]! - e[6]! * e[8]!) +
    e[2]! * (e[4]! * e[9]! - e[5]! * e[8]!);
  let ids: ArrayLike<number> = idx;
  if (det < 0) {
    const flipped = Array.from(idx);
    for (let i = 0; i < flipped.length; i += 3) [flipped[i + 1], flipped[i + 2]] = [flipped[i + 2]!, flipped[i + 1]!];
    ids = flipped;
  }
  appendMesh(soup, P, N, uv, ids, tag);
  m.dispose();
}

// ---------------------------------------------------------------------------------------------------- panel lines

interface Cut {
  axis: 0 | 1 | 2;
  value: number;
  box: CutBox;
}

const box3 = (x: [number, number], y: [number, number], z: [number, number]): CutBox => ({
  min: [x[0], y[0], z[0]],
  max: [x[1], y[1], z[1]],
});

/**
 * The planes the shell is cut along: only the lines across it (bumper, hood and boot ends, doors), each only where it
 * bounds a panel, so no triangle is cut for nothing. The side lines are the shell's own columns and need no cut.
 */
export function panelCuts(c: BodyCtx, pl: PanelLines): Cut[] {
  const cuts: Cut[] = [];
  const f = pl.bumperF;
  const r = pl.bumperR;
  cuts.push({ axis: 2, value: f.z, box: box3([-BIG, BIG], [-BIG, f.y], [-BIG, BIG]) });
  cuts.push({ axis: 1, value: f.y, box: box3([-BIG, BIG], [-BIG, BIG], [f.z, BIG]) });
  cuts.push({ axis: 2, value: r.z, box: box3([-BIG, BIG], [-BIG, r.y], [-BIG, BIG]) });
  cuts.push({ axis: 1, value: r.y, box: box3([-BIG, BIG], [-BIG, BIG], [-BIG, r.z]) });
  const lid = (o: Outline): void => {
    const wMax = outlineMaxHalfWidth(c, o);
    cuts.push({ axis: 2, value: o.zWideEnd, box: box3([-wMax, wMax], [-BIG, BIG], [-BIG, BIG]) });
    // the notch: the strip between the narrow and the wide side
    const nMax = 0.3 * bodySection(c, o.zNotch).w;
    const wAt = 0.6 * bodySection(c, o.zNotch).w;
    cuts.push({ axis: 2, value: o.zNotch, box: box3([nMax - 0.02, wAt + 0.02], [-BIG, BIG], [-BIG, BIG]) });
    cuts.push({ axis: 2, value: o.zNotch, box: box3([-wAt - 0.02, -nMax + 0.02], [-BIG, BIG], [-BIG, BIG]) });
  };
  lid(pl.hood);
  if (pl.bootLid) lid(pl.bootLid);
  if (pl.rearDoors) {
    // the rear doors: the cut across the tail, and the sides between the tail lights above the tail bumper's line
    const t = pl.rearDoors;
    cuts.push({ axis: 2, value: t.z, box: box3([-t.x, t.x], [r.y, BIG], [-BIG, BIG]) });
    for (const s of [-1, 1]) cuts.push({ axis: 0, value: s * t.x, box: box3([-BIG, BIG], [r.y, BIG], [-BIG, t.z]) });
  }
  if (pl.tailgate) {
    // the tailgate's sides: between the tail lights, above the tail bumper's line
    const t = pl.tailgate;
    for (const s of [-1, 1]) cuts.push({ axis: 0, value: s * t.x, box: box3([-BIG, BIG], [r.y, BIG], [-BIG, t.z]) });
  }
  const d = pl.door;
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i <= 8; i++) {
    const sec = bodySection(c, d.z0 + ((d.z1 - d.z0) * i) / 8);
    lo = Math.min(lo, sec.shell[1]![1]);
    hi = Math.max(hi, sec.shell[3]![1]);
  }
  for (const s of [-1, 1]) {
    const xs: [number, number] = s < 0 ? [-BIG, -0.6] : [0.6, BIG];
    cuts.push({ axis: 2, value: d.z0, box: box3(xs, [lo, hi], [-BIG, BIG]) });
    cuts.push({ axis: 2, value: d.z1, box: box3(xs, [lo, hi], [-BIG, BIG]) });
  }
  return cuts;
}

// ---------------------------------------------------------------------------------------------------- build

interface Source {
  m: Mesh;
  tag: number;
  key: MeshKey;
}

export interface DamageBuild {
  meshes: Mesh[];
  data: DamageGeometry;
}

/**
 * Builds the damage meshes from the body and detail meshes (consumes them: they are disposed). `scaleX` / `scaleZ` is the
 * spec scaling `finishStatic` would bake into the static meshes; here it is applied to the arrays.
 */
export function buildDamageMeshes(
  scene: Scene,
  n: string,
  c: BodyCtx,
  body: BodyParts,
  det: DetailParts,
  mode: DamageMode,
  scaleX: number,
  scaleZ: number,
): DamageBuild {
  const prefix = `${n}_`;
  const sources: Source[] = [];
  const claim = (list: Mesh[], key: MeshKey): void => {
    for (const m of list) {
      const short = m.name.startsWith(prefix) ? m.name.slice(prefix.length) : m.name;
      const part = partOfMesh(short, c);
      if (part === null) throw new Error(`damage geometry: no part for mesh "${m.name}"`);
      sources.push({ m, key, tag: part === "shell" ? SHELL : short === "liner" ? LINER : tagOf(part) });
    }
  };
  claim([...body.paint, ...det.paint], "paint");
  claim([...body.glass, ...det.glass], "glass");
  claim([...body.trim, ...det.trim], "trim");
  claim(det.metal, "metal");
  claim(det.lens, "lens");
  claim(det.head, "head");
  claim(det.tail, "tail");
  for (const piece of buildInner(scene, n, c, mode === "dense" ? 4 : 2, mode === "dense" ? 4 : 1))
    sources.push({ m: piece.mesh, key: piece.material, tag: tagOf(piece.id) });

  const cacheKey = `${c.spec.classId}|${mode}|${scaleX}|${scaleZ}|${JSON.stringify(c.spec)}`;
  let shared = SHARED.get(cacheKey);
  if (!shared) {
    shared = computeShared(c, mode, scaleX, scaleZ, sources);
    SHARED.set(cacheKey, shared);
  } else for (const s of sources) s.m.dispose();
  return instantiate(scene, n, mode, shared);
}

/** What every car of one class and mode shares: arrays that no car writes to, and no Babylon objects. */
interface SharedMesh {
  key: MeshKey;
  rest: Float32Array;
  restNormals: Float32Array;
  uv: Float32Array;
  indices: ArrayLike<number> & { length: number };
  ranges: PartRange[];
  bounds: Partial<Record<RangeId, Bounds>>;
  weld: Int32Array;
  /** the buffer a mesh starts with (inner structure collapsed) */
  live: Float32Array;
}
const SHARED = new Map<string, SharedMesh[]>();

/** Forgets the shared per-class geometry (tests, tools). */
export function clearDamageCache(): void {
  SHARED.clear();
}

function instantiate(scene: Scene, n: string, mode: DamageMode, shared: SharedMesh[]): DamageBuild {
  const data: DamageMeshData[] = [];
  const meshes: Mesh[] = [];
  for (const sm of shared) {
    const mesh = new Mesh(`${n}_${sm.key}Mesh`, scene);
    const vd = new VertexData();
    vd.positions = sm.live.slice();
    vd.normals = sm.restNormals.slice();
    vd.uvs = sm.uv;
    vd.indices = sm.rest.length / 3 < 65536 ? Uint16Array.from(sm.indices) : Uint32Array.from(sm.indices);
    vd.applyToMesh(mesh, true);
    meshes.push(mesh);
    data.push({
      key: sm.key,
      mesh,
      rest: sm.rest,
      restNormals: sm.restNormals,
      indices: sm.indices as DamageMeshData["indices"],
      ranges: sm.ranges,
      weld: sm.weld,
      bounds: sm.bounds,
    });
  }
  return { meshes, data: { mode, meshes: data } };
}

function computeShared(c: BodyCtx, mode: DamageMode, scaleX: number, scaleZ: number, sources: Source[]): SharedMesh[] {
  const soups = new Map<MeshKey, Soup>();
  for (const key of MESH_KEYS) soups.set(key, newSoup());
  for (const s of sources) addMesh(soups.get(s.key)!, s.m, s.tag);

  // panel lines: cut the shell, then give each piece its part
  const pl = panelLines(c);
  const paint = soups.get("paint")!;
  for (const cut of panelCuts(c, pl)) cutByPlane(paint, SHELL, cut.axis, cut.value, cut.box);
  for (let t = 0; t < paint.tag.length; t++) {
    if (paint.tag[t] !== SHELL) continue;
    let x = 0;
    let y = 0;
    let z = 0;
    for (let k = 0; k < 3; k++) {
      const v = paint.idx[t * 3 + k]!;
      x += paint.pos[v * 3]!;
      y += paint.pos[v * 3 + 1]!;
      z += paint.pos[v * 3 + 2]!;
    }
    paint.tag[t] = tagOf(shellPart(c, pl, x / 3, y / 3, z / 3) as RangeId);
  }

  // the lining under the shell reaches to the nose and the tail: those ends go with the bumpers, or they would float
  // below the car once a bumper is gone
  const trim = soups.get("trim")!;
  for (const z of [pl.bumperF.z, pl.bumperR.z])
    cutByPlane(trim, LINER, 2, z, { min: [-BIG, -BIG, -BIG], max: [BIG, BIG, BIG] });
  for (let t = 0; t < trim.tag.length; t++) {
    if (trim.tag[t] !== LINER) continue;
    let z = 0;
    for (let k = 0; k < 3; k++) z += trim.pos[trim.idx[t * 3 + k]! * 3 + 2]!;
    z /= 3;
    trim.tag[t] = tagOf(z >= pl.bumperF.z ? "bumperF" : z <= pl.bumperR.z ? "bumperR" : "floor");
  }

  // the spec scaling the plain path bakes into the meshes
  if (Math.abs(scaleX - 1) > 1e-3 || Math.abs(scaleZ - 1) > 1e-3)
    for (const soup of soups.values())
      for (let i = 0; i < soup.pos.length; i += 3) {
        soup.pos[i] = soup.pos[i]! * scaleX;
        soup.pos[i + 2] = soup.pos[i + 2]! * scaleZ;
        soup.nor[i] = soup.nor[i]! * scaleX;
        soup.nor[i + 2] = soup.nor[i + 2]! * scaleZ;
      }
  const NO_CUT = new Set<RangeId>(["wing", "mirrorL", "mirrorR"]); // separate solids: no fold line crosses them
  const order = RANGE_IDS.map((_, i) => i);
  const modelInput = (sorted: Map<MeshKey, Ranged>): ModelMesh[] =>
    MESH_KEYS.map((key) => {
      const sm = sorted.get(key)!;
      const ranges = sm.ranges.map((r) => ({ id: RANGE_IDS[r.tag]!, start: r.start, count: r.count }));
      const bounds: Partial<Record<RangeId, Bounds>> = {};
      for (const r of ranges) bounds[r.id] = rangeBounds(sm.pos, r.start, r.count);
      return { key, rest: sm.pos, restNormals: sm.nor, indices: sm.idx, ranges, bounds };
    });
  // the straight fold lines of the model cut the paint (so a crease runs along mesh edges, not through triangles)
  {
    const first = new Map<MeshKey, Ranged>();
    for (const key of MESH_KEYS) first.set(key, sortByTag(soups.get(key)!, order));
    const planes = buildFoldModel(modelInput(first), c.spec.classId, mode, false).cutPlanes(mode === "dense");
    planes.forEach((pl2, i) => cutByPlaneN(paint, (tag) => !NO_CUT.has(RANGE_IDS[tag]!), pl2.n, pl2.d, pl2.region, i));
  }
  if (mode === "dense") splitLongEdges(paint, (tag) => DENSE_EDGE_M[RANGE_IDS[tag]!] ?? Infinity);

  const sortedAll = new Map<MeshKey, Ranged>();
  for (const key of MESH_KEYS) sortedAll.set(key, sortByTag(soups.get(key)!, order));
  // paint corners are split only where the final fold model gives the triangles round them different shading
  const finalModel = buildFoldModel(modelInput(sortedAll), c.spec.classId, mode);
  sortedAll.set(
    "paint",
    splitAtCreases(sortedAll.get("paint")!, finalModel, TUNING.damage.body.deform.splitDeg[mode === "dense" ? 1 : 0]!),
  );
  rememberFoldModel(sortedAll.get("paint")!.pos, finalModel);
  const out: SharedMesh[] = [];
  for (const key of MESH_KEYS) {
    const sorted = sortedAll.get(key)!;
    const ranges: PartRange[] = sorted.ranges.map((r) => ({ id: RANGE_IDS[r.tag]!, start: r.start, count: r.count }));
    const bounds: Partial<Record<RangeId, Bounds>> = {};
    for (const r of ranges) bounds[r.id] = rangeBounds(sorted.pos, r.start, r.count);
    // the buffer the mesh starts with: inner structure collapsed to the middle of its bounds
    const live = sorted.pos.slice();
    for (const r of ranges) {
      if (!isInner(r.id)) continue;
      const b = bounds[r.id]!;
      const cx = (b.min[0] + b.max[0]) / 2;
      const cy = (b.min[1] + b.max[1]) / 2;
      const cz = (b.min[2] + b.max[2]) / 2;
      for (let v = r.start; v < r.start + r.count; v++) {
        live[v * 3] = cx;
        live[v * 3 + 1] = cy;
        live[v * 3 + 2] = cz;
      }
    }
    out.push({
      key,
      rest: sorted.pos,
      restNormals: sorted.nor,
      uv: sorted.uv,
      indices: sorted.idx,
      ranges,
      bounds,
      weld: weldGroups(sorted.pos, sorted.nor),
      live,
    });
  }
  return out;
}

function rangeBounds(pos: Float32Array, start: number, count: number): Bounds {
  const b: Bounds = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
  for (let v = start; v < start + count; v++)
    for (let k = 0; k < 3; k++) {
      const p = pos[v * 3 + k]!;
      if (p < b.min[k]!) b.min[k] = p;
      if (p > b.max[k]!) b.max[k] = p;
    }
  return b;
}

/** Group ids: vertices at the same place with the same normal (to 0.1 mm and about a degree) share one. */
export function weldGroups(pos: Float32Array, nor: Float32Array): Int32Array {
  const n = pos.length / 3;
  const out = new Int32Array(n);
  const byPos = new Map<number, number[]>();
  let next = 0;
  const q = (v: number): number => Math.round(v * 1e4) + 32768;
  for (let i = 0; i < n; i++) {
    const key = (q(pos[i * 3]!) * 65536 + q(pos[i * 3 + 1]!)) * 65536 + q(pos[i * 3 + 2]!);
    const list = byPos.get(key);
    let found = -1;
    if (list)
      for (const j of list) {
        // against the first vertex of each group only, so a group cannot drift by chaining
        if (
          Math.abs(nor[j * 3]! - nor[i * 3]!) < 0.02 &&
          Math.abs(nor[j * 3 + 1]! - nor[i * 3 + 1]!) < 0.02 &&
          Math.abs(nor[j * 3 + 2]! - nor[i * 3 + 2]!) < 0.02
        ) {
          found = out[j]!;
          break;
        }
      }
    if (found < 0) found = next++;
    out[i] = found;
    if (found === next - 1 && out[i] === found && !(list && list.some((j) => out[j] === found))) {
      if (list) list.push(i);
      else byPos.set(key, [i]);
    }
  }
  return out;
}
