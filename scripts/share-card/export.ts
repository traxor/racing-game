// Share card, step 1: writes the game's own car, weapon and damage geometry as JSON for scene.py (Blender).
//   node scripts/run-ts.mjs scripts/share-card/export.ts <out.json>
// Every mesh is in its group's frame (Babylon axes: y up, +z front, left handed; y = 0 is the road). Wheels are in their
// own frame with the pivot beside them, so the scene can steer and spin them.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import type { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { Scene } from "@babylonjs/core/scene";
import "../../src/babylonSideEffects";
import type { ItemId } from "../../src/types";
import { resolveCarSpec } from "../../src/vehicle/CarClass";
import type { CarClassId } from "../../src/vehicle/CarClass";
import { buildCarModel } from "../../src/vehicle/CarModel";
import { restHeightOf, wheelAnchorOf, wheelRestPivotOf } from "../../src/vehicle/restPose";
import { buildHazardModel, buildProjectileModel } from "../../src/weapons/models/weaponModels";
import type { ModelBuf } from "../../src/weapons/models/weaponModels";

interface Out {
  group: string;
  name: string;
  mat: string;
  pivot?: number[];
  pos: number[];
  nor: number[];
  idx: number[];
  col?: number[];
}
const r4 = (v: number): number => Math.round(v * 1e5) / 1e5;
const out: Out[] = [];

function pushMesh(group: string, name: string, m: Mesh, frame: TransformNode, pivot?: Vector3): void {
  m.computeWorldMatrix(true);
  frame.computeWorldMatrix(true);
  const w = m.getWorldMatrix().multiply(frame.getWorldMatrix().clone().invert());
  const p = m.getVerticesData("position");
  const n = m.getVerticesData("normal");
  const all = m.getIndices();
  if (!p || !n || !all) return;
  const sm = m.subMeshes?.[0];
  const idx = sm ? Array.from(all).slice(sm.indexStart, sm.indexStart + sm.indexCount) : Array.from(all);
  const pos: number[] = [];
  const nor: number[] = [];
  const t = new Vector3();
  for (let i = 0; i < p.length; i += 3) {
    Vector3.TransformCoordinatesFromFloatsToRef(p[i]!, p[i + 1]!, p[i + 2]!, w, t);
    pos.push(r4(t.x), r4(t.y), r4(t.z));
    Vector3.TransformNormalFromFloatsToRef(n[i]!, n[i + 1]!, n[i + 2]!, w, t);
    t.normalize();
    nor.push(r4(t.x), r4(t.y), r4(t.z));
  }
  const col = m.getVerticesData("color");
  const o: Out = { group, name, mat: (m.material?.name ?? "none").replace(/^.*_/, ""), pos, nor, idx };
  if (col) o.col = Array.from(col, r4);
  if (pivot) o.pivot = [r4(pivot.x), r4(pivot.y), r4(pivot.z)];
  out.push(o);
}

function car(
  scene: Scene,
  group: string,
  cls: CarClassId,
  o: {
    roof?: [ItemId, number];
    front?: [ItemId, number];
    rear?: [ItemId, number];
    levels?: number[];
    gun?: number;
    shields?: boolean;
    parts?: boolean;
  },
): void {
  const spec = resolveCarSpec(cls);
  const rest = restHeightOf(spec);
  const root = new TransformNode(group, scene);
  const chassis = new TransformNode(`${group}_ch`, scene);
  chassis.parent = root;
  chassis.position.y = rest;
  const anchors = [0, 1, 2, 3].map((i) => wheelAnchorOf(spec, i));
  const model = buildCarModel(scene, chassis, group, spec, new Color3(1, 1, 1), -rest, anchors, {
    damage: o.levels ? "dense" : "off",
  });
  model.wheels.forEach((w, i) => w.pivot.position.copyFrom(wheelRestPivotOf(spec, i)));
  const item = (x?: [ItemId, number]) => (x ? { id: x[0], charges: x[1] } : null);
  model.setWeapons(item(o.roof), item(o.front), item(o.rear));
  if (o.gun !== undefined) model.setGun(o.gun, 0.3);
  if (o.shields) model.setShields({ id: "ramplate", hp: 1 } as never, null, 1);
  if (o.parts && model.damageGeometry) {
    // the loose panels: every part at rest, about its own centre
    for (const d of model.damageGeometry.meshes)
      for (const r of d.ranges) {
        const keep: number[] = [];
        for (let i = 0; i < d.indices.length; i += 3)
          if (d.indices[i]! >= r.start && d.indices[i]! < r.start + r.count)
            keep.push(d.indices[i]! - r.start, d.indices[i + 1]! - r.start, d.indices[i + 2]! - r.start);
        out.push({
          group: `${group}Part_${r.id}`,
          name: `${r.id}_${d.key}`,
          mat: d.key === "metal" ? "rim" : d.key,
          pos: Array.from(d.rest.slice(r.start * 3, (r.start + r.count) * 3), r4),
          nor: Array.from(d.restNormals.slice(r.start * 3, (r.start + r.count) * 3), r4),
          idx: keep,
        });
      }
  }
  if (o.levels) model.bodyShape!.apply(o.levels);
  const wheelOf = (m: Mesh): number =>
    model.wheels.findIndex((w) => m.parent === w.pivot || m.parent === (w.spin as unknown));
  for (const m of model.meshes) {
    if (!m.isEnabled()) continue;
    const w = wheelOf(m);
    if (w >= 0) {
      const pv = model.wheels[w]!.pivot;
      const spins = m.parent === model.wheels[w]!.spin;
      pv.computeWorldMatrix(true);
      pushMesh(group, `wheel${w}_${spins ? "spin" : "fixed"}_${m.name}`, m, pv, pv.getAbsolutePosition());
    } else pushMesh(group, m.name, m, root);
  }
  console.log(
    group,
    cls,
    "L",
    spec.length,
    "W",
    spec.width,
    "materials",
    model.materials
      .map(
        (x: PBRMaterial) =>
          `${x.name.replace(/^.*_/, "")} m${x.metallic} r${x.roughness} ${x.albedoColor.asArray().map((c) => c.toFixed(3))}`,
      )
      .join(" | "),
  );
}

function model(group: string, b: ModelBuf): void {
  out.push({
    group,
    name: group,
    mat: "weapons",
    pos: Array.from(b.buf.pos, r4),
    nor: Array.from(b.buf.nor, r4),
    idx: Array.from(b.buf.idx),
    col: Array.from(b.buf.col, r4),
  });
}

export default async function (ctx: { args: string[] }): Promise<void> {
  const file = ctx.args[0] ?? "share-card.json";
  const engine = new NullEngine();
  // the weapon mounts are only built for an engine with a canvas
  engine.getRenderingCanvas = () => ({}) as HTMLCanvasElement;
  const scene = new Scene(engine);
  car(scene, "hero", "striker", { roof: ["hornet", 5] });
  //                                    F FR  R RR Re RL  L FL roof under
  car(scene, "wreck", "lance", { levels: [6, 5, 3, 4, 6, 3, 2, 5, 2, 2], parts: true });
  for (const k of ["missile", "hornet", "dart", "skyhammer"] as const)
    model(`proj_${k}`, buildProjectileModel(k, "near"));
  model("hazard_mine", buildHazardModel("mine", { length: 1, width: 1, height: 1 }));
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(out));
  const groups = new Map<string, number>();
  for (const o of out) groups.set(o.group, (groups.get(o.group) ?? 0) + o.idx.length / 3);
  console.log([...groups].map(([g, n]) => `${g}:${n}`).join(" "));
}
