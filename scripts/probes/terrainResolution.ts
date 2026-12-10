// Compares heightAt (and terrain heights) of a map at its resolution vs another one.
//   node scripts/run-ts.mjs scripts/probes/terrainResolution.ts <mapId> <altResolution>
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { initPhysics } from "../../src/core/Physics";
import { getMap } from "../../src/maps";
import { Track } from "../../src/track/Track";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }) {
  const base = getMap(args[0]!)!;
  const alt = { ...base, terrain: { ...base.terrain, resolution: Number(args[1]) } };
  const scene = new Scene(new NullEngine());
  await initPhysics(scene, wasmBinary);
  const a = new Track(scene, base, { lite: true });
  const b = new Track(scene, alt, { lite: true });
  const half = base.terrain.size / 2;
  let nearMax = 0;
  let nearAt = "";
  let farMax = 0;
  let n = 0;
  const len = a.length;
  for (let s = 0; s < len; s += 2) {
    const f = a.spline.frame(s);
    for (const off of [-30, -15, -8, -4, 0, 4, 8, 15, 30]) {
      const x = f.x + Math.cos(f.heading ?? 0) * off;
      const z = f.z - Math.sin(f.heading ?? 0) * off;
      const d = Math.abs(a.heightAt(x, z) - b.heightAt(x, z));
      n++;
      if (d > nearMax) {
        nearMax = d;
        nearAt = `${x.toFixed(1)},${z.toFixed(1)} s=${s}`;
      }
    }
  }
  let seed = 12345;
  const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  for (let i = 0; i < 40000; i++) {
    const x = (rnd() * 2 - 1) * half;
    const z = (rnd() * 2 - 1) * half;
    farMax = Math.max(farMax, Math.abs(a.heightAt(x, z) - b.heightAt(x, z)));
  }
  console.log(`${base.id} ${base.terrain.resolution} vs ${args[1]}: near-road samples ${n}, max diff ${(nearMax * 100).toFixed(3)} cm at ${nearAt}; whole map random max ${(farMax * 100).toFixed(3)} cm`);
}
