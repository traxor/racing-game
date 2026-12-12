// Debug: parallel face pairs of touching boxes (landmark boxes + buildings) near a point, full precision.
//   node scripts/run-ts.mjs scripts/probes/buildingSnap2.ts stockholm 268 -39 [radius]
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { initPhysics } from "../../src/core/Physics";
import { getMap } from "../../src/maps";
import { Track } from "../../src/track/Track";

interface B {
  x: number;
  z: number;
  halfWidth: number;
  halfDepth: number;
  heading: number;
  tag: string;
}
const faces = (b: B): { n: [number, number]; hn: number; ht: number }[] => {
  const c = Math.cos(b.heading);
  const s = Math.sin(b.heading);
  return [
    { n: [c, -s], hn: b.halfWidth, ht: b.halfDepth },
    { n: [-c, s], hn: b.halfWidth, ht: b.halfDepth },
    { n: [s, c], hn: b.halfDepth, ht: b.halfWidth },
    { n: [-s, -c], hn: b.halfDepth, ht: b.halfWidth },
  ];
};

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }) {
  const map = getMap(args[0] ?? "stockholm")!;
  const px = Number(args[1] ?? 268);
  const pz = Number(args[2] ?? -39);
  const rad = Number(args[3] ?? 80);
  const scene = new Scene(new NullEngine());
  await initPhysics(scene, wasmBinary);
  const track = new Track(scene, map, { lite: true });
  const city = track.city!;
  const all: B[] = [
    ...city.landmarkBoxes.map((b, i) => ({ ...b, tag: `L${i}` })),
    ...city.buildings.map((b, i) => ({ ...b, tag: `b${i}` })),
  ].filter((b) => Math.hypot(b.x - px, b.z - pz) < rad);
  for (let i = 0; i < all.length; i++)
    for (let j = i + 1; j < all.length; j++)
      for (const fa of faces(all[i]!))
        for (const fb of faces(all[j]!)) {
          const dot = fa.n[0] * fb.n[0] + fa.n[1] * fb.n[1];
          if (dot < Math.cos((2 * Math.PI) / 180)) continue;
          const a = all[i]!;
          const b = all[j]!;
          const t = [-fa.n[1], fa.n[0]];
          const ta = a.x * t[0]! + a.z * t[1]!;
          const tb = b.x * t[0]! + b.z * t[1]!;
          const gap = Math.max(ta - fa.ht, tb - fb.ht) - Math.min(ta + fa.ht, tb + fb.ht);
          if (gap > 0.1) continue;
          const dA = a.x * fa.n[0] + a.z * fa.n[1] + fa.hn;
          const dB = b.x * fa.n[0] + b.z * fa.n[1] + fb.hn;
          if (Math.abs(dA - dB) > 1) continue;
          const mx = a.x + fa.n[0] * fa.hn;
          const mz = a.z + fa.n[1] * fa.hn;
          const rd = track.distanceToRoad(mx + fa.n[0] * 2, mz + fa.n[1] * 2) - track.distanceToRoad(mx, mz);
          console.log(
            `${a.tag}-${b.tag} (${a.x.toFixed(0)},${a.z.toFixed(0)}) step ${(dA - dB).toFixed(5)} gap ${gap.toFixed(4)} angle ${((Math.acos(Math.min(1, dot)) * 180) / Math.PI).toFixed(3)} roadDelta ${rd.toFixed(2)}`,
          );
        }
  scene.dispose();
}
