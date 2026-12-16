// Unit suites: the car body deformer (vehicle/carBody/deform.ts, plan v35 WP3): level 0 is the rest pose to the bit, the
// result depends on the levels only (no memory of earlier calls), crush limits, no vertex inside a tyre, attached
// welded copies coincide, gone parts collapse and inner structure unfolds only when uncovered, mirrored hits mirror,
// no NaN and unit normals, and the time one update takes.
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer";
import { CAR_CLASSES, resolveCarSpec } from "../vehicle/CarClass";
import type { CarClassId } from "../vehicle/CarClass";
import { deformDimsOf, prepareDeform } from "../vehicle/carBody/deform";
import type { Deformer } from "../vehicle/carBody/deform";
import { PARTS, isInner } from "../vehicle/carBody/damageParts";
import type { PartDef, RangeId } from "../vehicle/carBody/damageParts";
import type { DamageMode } from "../vehicle/carBody/damageBuild";
import { carProfile } from "../vehicle/carBody/profiles";
import { build } from "./unitChecksDamageParts";
import type { UnitContext, UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const Z = {
  front: 0,
  frontRight: 1,
  right: 2,
  rearRight: 3,
  rear: 4,
  rearLeft: 5,
  left: 6,
  frontLeft: 7,
  roof: 8,
  under: 9,
};
const lv = (o: Partial<Record<keyof typeof Z, number>>): number[] => {
  const a = new Array<number>(10).fill(0);
  for (const [k, v] of Object.entries(o)) a[Z[k as keyof typeof Z]] = v as number;
  return a;
};
const all = (n: number): number[] => new Array<number>(10).fill(n);
const SCENES: number[][] = [
  lv({ front: 4 }),
  lv({ front: 7 }),
  lv({ right: 7 }),
  lv({ left: 7 }),
  lv({ rear: 7 }),
  lv({ roof: 7 }),
  lv({ frontRight: 6, front: 4, right: 4 }),
  all(3),
  all(7),
];

function rig(
  ctx: UnitContext,
  cls: CarClassId,
  mode: DamageMode,
): Deformer & { geo: NonNullable<ReturnType<typeof build>["model"]["damageGeometry"]> } {
  const b = build(ctx, cls, mode);
  const geo = b.model.damageGeometry!;
  return { ...prepareDeform(geo, deformDimsOf(resolveCarSpec(cls))), geo };
}

const copy = (d: Deformer): Float32Array[] => d.out.flatMap((o) => [o.positions.slice(), o.normals.slice()]);
const same = (a: Float32Array[], b: Float32Array[]): boolean =>
  a.every((x, i) => x.length === b[i]!.length && x.every((v, k) => v === b[i]![k]));
const partLevel = (def: PartDef, l: number[]): number => Math.max(...def.zones.map((z) => l[z]!));
/** state of a range under levels: 0 attached, 1 hung, 2 gone (parts); inner: 1 when a covering part hangs or is gone */
function stateOf(id: RangeId, l: number[]): number {
  const p = PARTS.find((q) => q.id === id);
  if (p) {
    const v = partLevel(p, l);
    return p.gone !== null && v >= p.gone ? 2 : p.hang !== null && v >= p.hang ? 1 : 0;
  }
  if (isInner(id))
    return PARTS.some((q) => (q.uncovers as readonly string[]).includes(id) && stateOf(q.id, l) > 0) ? 1 : 0;
  return 0;
}

function tyreInside(x: number, y: number, z: number, cls: CarClassId): boolean {
  const spec = resolveCarSpec(cls);
  const hw = carProfile(cls).wheel.tyreHalfWidth;
  for (const sx of [-1, 1])
    for (const sz of [-1, 1]) {
      const cx = sx * spec.trackHalf;
      const cz = sz * spec.wheelBaseHalf;
      const m = spec.maxSteerAngle;
      const steers = sz > 0 ? [0, 0.5 * m, -0.5 * m, m, -m] : [0];
      for (const s of steers) {
        const rx = x - cx;
        const rz = z - cz;
        const lx = rx * Math.cos(s) - rz * Math.sin(s);
        const lz = rx * Math.sin(s) + rz * Math.cos(s);
        if (Math.abs(lx) < hw && Math.hypot(y - spec.wheelRadius, lz) < spec.wheelRadius) return true;
      }
    }
  return false;
}

function checks(r: UnitRecorder, ctx: UnitContext, mode: DamageMode): void {
  for (const cls of CAR_CLASSES) {
    const t = (s: string): string => `deform ${cls} ${mode}: ${s}`;
    const def = rig(ctx, cls, mode);
    const g = def.geo;
    const live = g.meshes.map((d) => d.mesh.getVerticesData(VertexBuffer.PositionKind)!);
    const liveN = g.meshes.map((d) => d.mesh.getVerticesData(VertexBuffer.NormalKind)!);
    for (const l of [all(0), all(1)]) {
      def.apply(l);
      r.ok(
        t(`levels ${l[0]} give the build's rest pose and normals bit for bit`),
        def.out.every(
          (o, i) => o.positions.every((v, k) => v === live[i]![k]) && o.normals.every((v, k) => v === liveN[i]![k]),
        ),
      );
    }
    def.apply(SCENES[0]!);
    const a1 = copy(def);
    for (const s of [SCENES[8]!, SCENES[2]!, SCENES[6]!, all(0)]) def.apply(s);
    def.apply(SCENES[0]!);
    r.ok(t("the same levels give the same arrays after other calls"), same(a1, copy(def)));
    def.apply(SCENES[8]!);
    const a2 = copy(def);
    def.apply(SCENES[1]!);
    def.apply(SCENES[8]!);
    r.ok(t("all 7 is reproducible"), same(a2, copy(def)));

    let over = "";
    let inTyre = 0;
    let bad = 0;
    let badN = 0;
    for (const s of SCENES) {
      def.apply(s);
      const sideOnly = (s[Z.right] === 7 || s[Z.left] === 7) && s.filter((q) => q > 0).length === 1;
      const roofOnly = s[Z.roof] === 7 && s.filter((q) => q > 0).length === 1;
      g.meshes.forEach((d, mi) => {
        const o = def.out[mi]!;
        for (const rg of d.ranges) {
          const st = stateOf(rg.id, s);
          for (let v = rg.start; v < rg.start + rg.count; v++) {
            for (let k = 0; k < 3; k++)
              if (!Number.isFinite(o.positions[v * 3 + k]!) || !Number.isFinite(o.normals[v * 3 + k]!)) bad++;
            const nl = Math.hypot(o.normals[v * 3]!, o.normals[v * 3 + 1]!, o.normals[v * 3 + 2]!);
            const rl = Math.hypot(d.restNormals[v * 3]!, d.restNormals[v * 3 + 1]!, d.restNormals[v * 3 + 2]!);
            if (Math.abs(nl - 1) > 1e-3 && Math.abs(rl - 1) < 1e-3) badN++;
            if (isInner(rg.id) ? st === 0 : st !== 0) continue;
            const x = o.positions[v * 3]!;
            const y = o.positions[v * 3 + 1]!;
            const z = o.positions[v * 3 + 2]!;
            const rx = d.rest[v * 3]!;
            const ry = d.rest[v * 3 + 1]!;
            const rz = d.rest[v * 3 + 2]!;
            const disp = Math.hypot(x - rx, y - ry, z - rz);
            let lim = s[Z.roof] > 0 ? 0.26 + 0.08 : 0.26; // the roof's push adds to a corner's where the two meet
            if ((rg.id === "doorL" || rg.id === "doorR") && sideOnly) lim = 0.1;
            if (rg.id === "roof" && roofOnly) lim = 0.08;
            if (disp > lim + 1e-4) over = `${rg.id} ${disp.toFixed(4)} > ${lim}`;
            if (tyreInside(x, y, z, cls) && !tyreInside(rx, ry, rz, cls)) inTyre++;
          }
        }
      });
    }
    r.ok(t("crush stays within 0.26 / 0.10 doors / 0.08 roof"), over === "", over || "ok", "ok");
    r.ok(t("no vertex enters a tyre's swept volume"), inTyre === 0, String(inTyre), "0");
    r.ok(t("no NaN"), bad === 0, String(bad), "0");
    r.ok(t("normals are unit length"), badN === 0, String(badN), "0");

    for (const s of [all(3), all(7), lv({ front: 7, right: 7 })]) {
      def.apply(s);
      let apart = 0;
      let notCollapsed = 0;
      let innerWrong = 0;
      g.meshes.forEach((d, mi) => {
        const o = def.out[mi]!;
        const first = new Map<number, number>();
        for (const rg of d.ranges) {
          if (stateOf(rg.id, s) !== 0 || isInner(rg.id)) continue;
          for (let v = rg.start; v < rg.start + rg.count; v++) {
            const f = first.get(d.weld[v]!);
            if (f === undefined) first.set(d.weld[v]!, v);
            else
              for (let k = 0; k < 3; k++)
                if (Math.abs(o.positions[v * 3 + k]! - o.positions[f * 3 + k]!) > 2e-3) apart++;
          }
        }
        for (const rg of d.ranges) {
          const st = stateOf(rg.id, s);
          let spread = 0;
          for (let v = rg.start; v < rg.start + rg.count; v++)
            for (let k = 0; k < 3; k++)
              spread = Math.max(spread, Math.abs(o.positions[v * 3 + k]! - o.positions[rg.start * 3 + k]!));
          const collapsed = spread < 1e-6;
          if ((!isInner(rg.id) && st === 2) || (isInner(rg.id) && st === 0)) {
            if (!collapsed) notCollapsed++;
          } else if (isInner(rg.id) && st === 1 && collapsed) innerWrong++;
        }
      });
      r.ok(t(`levels ${s.join("")}: attached weld copies coincide`), apart === 0, String(apart), "0");
      r.ok(
        t(`levels ${s.join("")}: gone parts and covered inner structure are collapsed`),
        notCollapsed === 0,
        String(notCollapsed),
        "0",
      );
      r.ok(t(`levels ${s.join("")}: uncovered inner structure is unfolded`), innerWrong === 0, String(innerWrong), "0");
    }

    const left = lv({ frontLeft: 5, rearLeft: 3, left: 4, roof: 2 });
    const right = lv({ frontRight: 5, rearRight: 3, right: 4, roof: 2 });
    def.apply(left);
    const L = def.out.map((o) => o.positions.slice());
    def.apply(right);
    const paint = g.meshes.findIndex((d) => d.key === "paint");
    const d = g.meshes[paint]!;
    const key = (x: number, y: number, z: number): string =>
      `${Math.round(x * 500)},${Math.round(y * 500)},${Math.round(z * 500)}`;
    const byPos = new Map<string, number>();
    for (let v = 0; v < d.weld.length; v++) byPos.set(key(d.rest[v * 3]!, d.rest[v * 3 + 1]!, d.rest[v * 3 + 2]!), v);
    let matched = 0;
    let worst = 0;
    const errs: number[] = [];
    let n = 0;
    const o = def.out[paint]!.positions;
    for (const rg of d.ranges) {
      if (stateOf(rg.id, right) !== 0 || isInner(rg.id)) continue;
      for (let v = rg.start; v < rg.start + rg.count; v++) {
        n++;
        const m = byPos.get(key(-d.rest[v * 3]!, d.rest[v * 3 + 1]!, d.rest[v * 3 + 2]!));
        if (m === undefined) continue;
        matched++;
        const Lm = L[paint]!;
        const e = Math.max(
          Math.abs(o[v * 3]! - d.rest[v * 3]! + (Lm[m * 3]! - d.rest[m * 3]!)),
          Math.abs(o[v * 3 + 1]! - d.rest[v * 3 + 1]! - (Lm[m * 3 + 1]! - d.rest[m * 3 + 1]!)),
          Math.abs(o[v * 3 + 2]! - d.rest[v * 3 + 2]! - (Lm[m * 3 + 2]! - d.rest[m * 3 + 2]!)),
        );
        errs.push(e);
        worst = Math.max(worst, e);
      }
    }
    errs.sort((a, b) => a - b);
    const p99 = errs[Math.floor(errs.length * 0.99)] ?? 0;
    r.ok(
      t("a left hit is the mirror of a right hit (paint, matched vertices)"),
      matched > n * 0.5 && p99 < 0.004,
      `${matched}/${n} p99 ${p99.toFixed(4)} max ${worst.toFixed(4)}`,
      "p99 < 0.004",
    );
  }
}

function timing(r: UnitRecorder, ctx: UnitContext): void {
  for (const cls of CAR_CLASSES)
    for (const mode of ["base", "dense"] as const) {
      const def = rig(ctx, cls, mode);
      const times: number[] = [];
      for (let i = 0; i < 49; i++) {
        const s = SCENES[i % SCENES.length]!;
        const t0 = performance.now();
        def.apply(s);
        if (i >= 9) times.push(performance.now() - t0);
      }
      times.sort((a, b) => a - b);
      const mean = times.reduce((a, b) => a + b, 0) / times.length;
      r.ok(
        `deform ${cls} ${mode}: apply() ${mean.toFixed(2)} ms mean, p95 ${times[Math.floor(times.length * 0.95)]!.toFixed(2)} ms`,
        mean < 10,
        mean.toFixed(2),
        "< 10 ms",
      );
    }
}

export function deformSuites(): UnitSuite[] {
  return [
    { name: "unit: deform base", run: (r, ctx) => checks(r, ctx, "base") },
    { name: "unit: deform dense", run: (r, ctx) => checks(r, ctx, "dense") },
    { name: "unit: deform time", run: timing },
  ];
}
