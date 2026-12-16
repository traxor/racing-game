// Deformer.apply bench: warm, 300 random one-zone changes from a damaged car, all zones at 7 (from rest), and repair.
//   node scripts/run-ts.mjs scripts/probes/deform-bench.ts
import "../../src/babylonSideEffects";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { buildCarModel } from "../../src/vehicle/CarModel";
import { resolveCarSpec } from "../../src/vehicle/CarClass";
import type { CarClassId } from "../../src/vehicle/CarClass";
import { deformDimsOf, prepareDeform } from "../../src/vehicle/carBody/deform";

export default async function (): Promise<void> {
  const engine = new NullEngine();
  const stat = (t: number[]): string => {
    t.sort((a, b) => a - b);
    const mean = t.reduce((a, b) => a + b, 0) / t.length;
    return `${mean.toFixed(2)} / ${t[Math.floor(t.length * 0.95)]!.toFixed(2)} / ${t[t.length - 1]!.toFixed(2)}`;
  };
  console.log("mean / p95 / max ms   (one-zone change | all 7 | repair)");
  for (const mode of (process.env.BM ? [process.env.BM] : ["base", "dense"]) as ("base" | "dense")[])
    for (const cls of (process.env.BC ? [process.env.BC] : ["striker", "bulwark", "wasp", "lance"]) as CarClassId[]) {
      const scene = new Scene(engine);
      const spec = resolveCarSpec(cls);
      const anchors = [0, 1, 2, 3].map(
        (k) => new Vector3(k % 2 === 0 ? -spec.trackHalf : spec.trackHalf, 0, k < 2 ? spec.wheelBaseHalf : -spec.wheelBaseHalf),
      );
      const m = buildCarModel(scene, new TransformNode("p", scene), "car", spec, new Color3(0.7, 0.1, 0.1), 0, anchors, { damage: mode });
      const d = prepareDeform(m.damageGeometry!, deformDimsOf(spec));
      let seed = 12345;
      const rnd = (): number => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
      const lv = new Array<number>(10).fill(0);
      for (let i = 0; i < 10; i++) lv[i] = Math.floor(rnd() * 8);
      for (let i = 0; i < 60; i++) d.apply(lv); // warm
      const one: number[] = [];
      for (let i = 0; i < 300; i++) {
        const z = Math.floor(rnd() * 10);
        let nl = Math.floor(rnd() * 8);
        if (nl === lv[z]) nl = (nl + 3) % 8;
        lv[z] = nl;
        const t0 = performance.now();
        d.apply(lv);
        one.push(performance.now() - t0);
      }
      const seven: number[] = [];
      const rep: number[] = [];
      const z0 = new Array<number>(10).fill(0);
      const z7 = new Array<number>(10).fill(7);
      for (let i = 0; i < 100; i++) {
        d.apply(z0);
        const t0 = performance.now();
        d.apply(z7);
        const t1 = performance.now();
        d.apply(z0);
        const t2 = performance.now();
        if (i >= 10) {
          seven.push(t1 - t0);
          rep.push(t2 - t1);
        }
      }
      // the sliced form on all 7: longest single step with a 0.5 ms budget
      let longest = 0;
      let nsteps = 0;
      for (let i = 0; i < 30; i++) {
        d.apply(z0);
        d.begin(z7);
        for (;;) {
          const t0 = performance.now();
          const done = d.step(0.5);
          const dt = performance.now() - t0;
          if (i >= 5 && dt > longest) longest = dt;
          nsteps++;
          if (done) break;
        }
      }
      console.log(`${mode.padEnd(5)} ${cls.padEnd(8)} one ${stat(one)} | all7 ${stat(seven)} | repair ${stat(rep)} | sliced all7: longest step ${longest.toFixed(2)} ms, ${(nsteps / 30).toFixed(1)} steps`);
    }
}
