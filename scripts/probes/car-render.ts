// Software renderer for the procedural car (no GPU): writes PNG views of the model, for judging shapes headless.
//   node scripts/run-ts.mjs scripts/probes/car-render.ts <outDir> [views: front34,rear34,side,front,rear,top,under,wheel,nose,tail,flank,roofv] [class id | all] [damage: off|base|dense] [hide: part ids | all] [levels]
// `levels` applies the deformer (v35 WP3): zone=level pairs, e.g. `front=4,right=2` or `all=7` (zones as in bodyDamage.ts; use `-` for
// no hide). Env: W / H set the image size (default 960 x 540), CAM / CAMNAME add a view (see below).
// With a damage mode the body is built with its damage geometry; `hide` collapses the named parts (comma separated, or
// `all` = every part that can come off) and unfolds the inner structure they uncover. Files are named <class>_<mode>[_hide]_<view>.png.
import "../../src/babylonSideEffects";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { Vector3, Matrix } from "@babylonjs/core/Maths/math.vector";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import type { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { buildCarModel } from "../../src/vehicle/CarModel";
import { CAR_CLASSES, resolveCarSpec } from "../../src/vehicle/CarClass";
import { PARTS, isInner } from "../../src/vehicle/carBody/damageParts";
import type { PartId } from "../../src/vehicle/carBody/damageParts";
import type { DamageGeometry } from "../../src/vehicle/carBody/damageBuild";
import { deformDimsOf, prepareDeform } from "../../src/vehicle/carBody/deform";
import { BODY_ZONES } from "../../src/vehicle/bodyDamage";
import type { CarClassId } from "../../src/vehicle/CarClass";

function crc32(buf: Buffer): number {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]!) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function png(w: number, h: number, rgba: Uint8Array): Buffer {
  const chunk = (t: string, d: Buffer): Buffer => {
    const len = Buffer.alloc(4); len.writeUInt32BE(d.length);
    const td = Buffer.concat([Buffer.from(t), d]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 4 + 1)] = 0; Buffer.from(rgba.buffer, y * w * 4, w * 4).copy(raw, y * (w * 4 + 1) + 1); }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

interface Tri { a: Vector3; b: Vector3; c: Vector3; na: Vector3; nb: Vector3; nc: Vector3; col: number[]; spec: number; }

export default async function ({ args }: { wasmBinary: ArrayBuffer; args: string[] }) {
  const which = args[2] ?? "striker";
  const mode = (args[3] ?? "off") as "off" | "base" | "dense";
  const hide = args[4] && args[4] !== "-" ? args[4] : "";
  const levels = args[5] ?? "";
  for (const cls of which === "all" ? CAR_CLASSES : [which as CarClassId]) await renderClass(cls, args[0]!, args[1], mode, hide, levels);
}

/** Collapses the hidden parts and unfolds the inner structure they uncover (positions only; normals stay). */
function hideParts(g: DamageGeometry, hide: string): void {
  const gone = new Set<string>(hide === "all" ? PARTS.filter((p) => p.gone !== null).map((p) => p.id) : hide.split(","));
  const open = new Set<string>();
  for (const p of PARTS) if (gone.has(p.id)) for (const i of p.uncovers) open.add(i);
  for (const d of g.meshes) {
    const pos = d.rest.slice();
    for (const r of d.ranges) {
      const hidden = gone.has(r.id as PartId);
      const folded = isInner(r.id) && !open.has(r.id);
      if (!hidden && !folded) continue;
      const b = d.bounds[r.id]!;
      for (let v = r.start; v < r.start + r.count; v++)
        for (let k = 0; k < 3; k++) pos[v * 3 + k] = (b.min[k]! + b.max[k]!) / 2;
    }
    d.mesh.updateVerticesData(VertexBuffer.PositionKind, pos);
  }
}

/** `front=4,right=2` / `all=7` -> 10 levels. */
export function parseLevels(text: string): number[] {
  const out = new Array<number>(10).fill(0);
  for (const part of text.split(",")) {
    const [k, v] = part.split("=");
    if (!k || v === undefined) continue;
    if (k === "all") out.fill(Number(v));
    else {
      const i = (BODY_ZONES as readonly string[]).indexOf(k);
      if (i >= 0) out[i] = Number(v);
    }
  }
  return out;
}

async function renderClass(cls: CarClassId, out: string, only: string | undefined, mode: "off" | "base" | "dense", hide: string, levelsText: string) {
  const eng = new NullEngine();
  // WEAPONS=1: the mounts are only built for an engine with a canvas; a stub is enough
  if (process.env.WEAPONS) (eng as unknown as { getRenderingCanvas: () => object }).getRenderingCanvas = () => ({});
  const scene = new Scene(eng);
  const spec = resolveCarSpec(cls);
  const parent = new TransformNode("p", scene);
  const anchors = [0, 1, 2, 3].map((i) => new Vector3(i % 2 === 0 ? -spec.trackHalf : spec.trackHalf, 0, i < 2 ? spec.wheelBaseHalf : -spec.wheelBaseHalf));
  const model = buildCarModel(scene, parent, "car", spec, new Color3(0.75, 0.08, 0.06), 0, anchors, { damage: mode });
  // WEAPONS=1 mounts a roof, a front and a rear item (the real weapon models), to see where they stand
  if (process.env.WEAPONS) model.setWeapons({ id: "gatling", charges: 1 }, { id: "ramplate", charges: 1 }, { id: "barrier", charges: 1 });
  if (model.damageGeometry && hide) hideParts(model.damageGeometry, hide);
  if (model.damageGeometry && levelsText) {
    const def = prepareDeform(model.damageGeometry, deformDimsOf(spec));
    def.apply(parseLevels(levelsText));
    model.damageGeometry.meshes.forEach((d, i) => {
      d.mesh.updateVerticesData(VertexBuffer.PositionKind, def.out[i]!.positions);
      d.mesh.updateVerticesData(VertexBuffer.NormalKind, def.out[i]!.normals);
    });
  }
  model.wheels.forEach((w, i) => { w.pivot.position.set(anchors[i]!.x, spec.wheelRadius, anchors[i]!.z); w.pivot.rotation.y = i < 2 ? 0.25 : 0; });
  model.setBraking(true);
  scene.meshes.forEach((m) => m.computeWorldMatrix(true));
  const tris: Tri[] = [];
  for (const m of model.meshes as Mesh[]) {
    const mat = m.material as PBRMaterial;
    const alb = mat.albedoColor ?? { r: 0.25, g: 0.27, b: 0.3 }; const em = mat.emissiveColor ?? { r: 0, g: 0, b: 0 }; // weapon mounts: a plain dark grey
    let col = [alb.r, alb.g, alb.b];
    let spec_ = mat.name.endsWith("paint") ? 0.35 : mat.name.endsWith("glass") ? 0.8 : mat.name.endsWith("_rim") ? 0.7 : mat.name.endsWith("dark") ? 0.4 : 0.06;
    const emissive = (em.r + em.g + em.b) > 0.01 ? [Math.min(1, em.r / 4), Math.min(1, em.g / 4), Math.min(1, em.b / 4)] : null;
    if (mat.name.endsWith("_rim")) col = [0.6, 0.6, 0.63];
    const wm = m.getWorldMatrix();
    const pos = m.getVerticesData(VertexBuffer.PositionKind)!; const nor = m.getVerticesData(VertexBuffer.NormalKind)!; const idx = m.getIndices()!;
    const P = (i: number) => Vector3.TransformCoordinates(new Vector3(pos[i * 3]!, pos[i * 3 + 1]!, pos[i * 3 + 2]!), wm);
    const N = (i: number) => Vector3.TransformNormal(new Vector3(nor[i * 3]!, nor[i * 3 + 1]!, nor[i * 3 + 2]!), wm).normalize();
    const ranges = process.env.PART_COLORS ? model.damageGeometry?.meshes.find((d) => d.mesh === m)?.ranges : undefined;
    const partCol = (v: number): number[] | null => {
      const r = ranges?.find((q) => v >= q.start && v < q.start + q.count);
      if (!r) return null;
      let h = 0; for (const ch of r.id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
      return [0.25 + ((h >> 3) & 7) / 10, 0.25 + ((h >> 6) & 7) / 10, 0.25 + ((h >> 9) & 7) / 10];
    };
    for (let t = 0; t < idx.length; t += 3) {
      const i0 = idx[t]!, i1 = idx[t + 1]!, i2 = idx[t + 2]!;
      tris.push({ a: P(i0), b: P(i1), c: P(i2), na: N(i0), nb: N(i1), nc: N(i2), col: partCol(i0) ?? emissive ?? col, spec: emissive ? -1 : spec_ });
    }
  }
  // ground
  const G = 30;
  const gn = new Vector3(0, 1, 0);
  tris.push({ a: new Vector3(-G, 0, -G), b: new Vector3(-G, 0, G), c: new Vector3(G, 0, G), na: gn, nb: gn, nc: gn, col: [0.28, 0.3, 0.27], spec: 0 });
  tris.push({ a: new Vector3(-G, 0, -G), b: new Vector3(G, 0, G), c: new Vector3(G, 0, -G), na: gn, nb: gn, nc: gn, col: [0.28, 0.3, 0.27], spec: 0 });

  const W = Number(process.env.W ?? 960), H = Number(process.env.H ?? 540), SS = 2;
  const light = new Vector3(0.4, 0.8, -0.35).normalize();
  const views: { name: string; eye: Vector3; target: Vector3; fov: number }[] = [
    { name: "front34", eye: new Vector3(-4.6, 1.6, 5.6), target: new Vector3(0, 0.6, 0), fov: 0.27 },
    { name: "rear34", eye: new Vector3(4.4, 1.7, -5.6), target: new Vector3(0, 0.6, 0), fov: 0.27 },
    { name: "side", eye: new Vector3(9, 0.8, 0), target: new Vector3(0, 0.65, 0), fov: 0.2 },
    { name: "front", eye: new Vector3(0.0, 0.9, 8), target: new Vector3(0, 0.65, 0), fov: 0.17 },
    { name: "rear", eye: new Vector3(0.0, 0.9, -8), target: new Vector3(0, 0.65, 0), fov: 0.17 },
    { name: "top", eye: new Vector3(0.001, 9, 0), target: new Vector3(0, 0, 0), fov: 0.4 },
    { name: "under", eye: new Vector3(-3.5, 0.12, 4), target: new Vector3(0, 0.3, 0), fov: 0.5 },
    { name: "nose", eye: new Vector3(3.4, 1.3, 4.4), target: new Vector3(0, 0.55, 1.5), fov: 0.2 },
    { name: "tail", eye: new Vector3(3.3, 1.3, -4.2), target: new Vector3(0, 0.6, -1.5), fov: 0.2 },
    { name: "flank", eye: new Vector3(5.2, 1.0, 1.2), target: new Vector3(0, 0.55, 0.15), fov: 0.2 },
    { name: "roofv", eye: new Vector3(-2.4, 4.4, -2.6), target: new Vector3(0, 0.95, -0.3), fov: 0.2 },
    { name: "wheel", eye: new Vector3(2.6, 0.5, 2.4), target: new Vector3(0.9, 0.38, 1.35), fov: 0.4 },
  ];
  // CAM=ex,ey,ez,tx,ty,tz,fov (car frame, nominal length) adds a view "cam" for close-ups; CAMNAME=<name> renames it
  if (process.env.CAM) {
    const [ex, ey, ez, tx, ty, tz, fov] = process.env.CAM.split(",").map(Number) as [number, number, number, number, number, number, number];
    views.push({ name: process.env.CAMNAME ?? "cam", eye: new Vector3(ex, ey, ez), target: new Vector3(tx, ty, tz), fov });
  }
  const sc = spec.length / 4.4;
  for (const v of views) {
    if (only && !only.split(",").includes(v.name)) continue;
    const w = W * SS, h = H * SS;
    const fb = new Float32Array(w * h * 3); const zb = new Float32Array(w * h).fill(Infinity);
    for (let i = 0; i < w * h; i++) { const y = Math.floor(i / w) / h; fb[i * 3] = 0.45 + 0.2 * (1 - y); fb[i * 3 + 1] = 0.58 + 0.15 * (1 - y); fb[i * 3 + 2] = 0.8; }
    const eye = v.eye.multiplyByFloats(sc, 1, sc).add(new Vector3(0, v.eye.y * (sc - 1), 0)); // keep the framing for longer / shorter cars
    const f = v.target.subtract(eye).normalize();
    const right = Vector3.Cross(new Vector3(0, 1, 0), f).normalize();
    const up = Vector3.Cross(f, right);
    const tanf = Math.tan(v.fov), aspect = w / h;
    const proj = (p: Vector3) => { const d = p.subtract(eye); const z = Vector3.Dot(d, f); return { x: (Vector3.Dot(d, right) / (z * tanf * aspect) * 0.5 + 0.5) * w, y: (0.5 - Vector3.Dot(d, up) / (z * tanf) * 0.5) * h, z }; };
    for (const t of tris) {
      const g = Vector3.Cross(t.a.subtract(t.b), t.c.subtract(t.b));
      if (Vector3.Dot(g, eye.subtract(t.a)) <= 0) continue;
      const A = proj(t.a), B = proj(t.b), C = proj(t.c);
      if (A.z < 0.1 || B.z < 0.1 || C.z < 0.1) continue;
      const minx = Math.max(0, Math.floor(Math.min(A.x, B.x, C.x))), maxx = Math.min(w - 1, Math.ceil(Math.max(A.x, B.x, C.x)));
      const miny = Math.max(0, Math.floor(Math.min(A.y, B.y, C.y))), maxy = Math.min(h - 1, Math.ceil(Math.max(A.y, B.y, C.y)));
      const den = (B.y - C.y) * (A.x - C.x) + (C.x - B.x) * (A.y - C.y);
      if (Math.abs(den) < 1e-9) continue;
      for (let y = miny; y <= maxy; y++) for (let x = minx; x <= maxx; x++) {
        const px = x + 0.5, py = y + 0.5;
        const l1 = ((B.y - C.y) * (px - C.x) + (C.x - B.x) * (py - C.y)) / den;
        const l2 = ((C.y - A.y) * (px - C.x) + (A.x - C.x) * (py - C.y)) / den;
        const l3 = 1 - l1 - l2;
        if (l1 < 0 || l2 < 0 || l3 < 0) continue;
        const iz = l1 / A.z + l2 / B.z + l3 / C.z; const z = 1 / iz;
        const k = y * w + x; if (z >= zb[k]!) continue; zb[k] = z;
        const n = new Vector3(t.na.x * l1 + t.nb.x * l2 + t.nc.x * l3, t.na.y * l1 + t.nb.y * l2 + t.nc.y * l3, t.na.z * l1 + t.nb.z * l2 + t.nc.z * l3).normalize();
        let r: number, gg: number, b: number;
        if (t.spec < 0) { [r, gg, b] = t.col as [number, number, number]; r = r * 1.3; }
        else {
          const diff = Math.max(0, Vector3.Dot(n, light)); const hemi = 0.5 + 0.5 * n.y;
          const sh = 0.18 * hemi + 0.8 * diff;
          r = t.col[0]! * sh; gg = t.col[1]! * sh; b = t.col[2]! * sh;
          if (t.spec > 0) {
            const pos = t.a.scale(l1).add(t.b.scale(l2)).add(t.c.scale(l3));
            const vdir = eye.subtract(pos).normalize();
            const refl = n.scale(2 * Vector3.Dot(n, vdir)).subtract(vdir);
            const s = Math.min(1, Math.max(0, refl.y * 2 + 0.5));
            const fres = 0.04 + 0.96 * Math.pow(1 - Math.max(0, Vector3.Dot(n, vdir)), 5);
            const k2 = t.spec * (0.25 + fres);
            r += k2 * (0.2 + 0.4 * s); gg += k2 * (0.2 + 0.5 * s); b += k2 * (0.2 + 0.7 * s);
          }
        }
        fb[k * 3] = r; fb[k * 3 + 1] = gg; fb[k * 3 + 2] = b;
      }
    }
    const img = new Uint8Array(W * H * 4);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      for (let c = 0; c < 3; c++) { let s = 0; for (let dy = 0; dy < SS; dy++) for (let dx = 0; dx < SS; dx++) s += fb[((y * SS + dy) * w + x * SS + dx) * 3 + c]!; img[(y * W + x) * 4 + c] = Math.round(255 * Math.pow(Math.min(1, s / (SS * SS)), 1 / 2.2)); }
      img[(y * W + x) * 4 + 3] = 255;
    }
    const lv = levelsText ? `L${levelsText.replace(/[=]/g, "").replace(/,/g, "-")}_` : "";
    const label = mode === "off" ? "" : `${mode}_${hide ? (hide === "all" ? "all" : "hide") + "_" : ""}${lv}`;
    writeFileSync(`${out}/${cls}_${label}${v.name}.png`, png(W, H, img));
    console.log("wrote", cls, v.name);
  }
}
