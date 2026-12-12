// Wet boundary samples within 9 m of the road, off bridges, with no coping (land edge) within 1 m and no blockade within 1.5 m.
//   node scripts/run-ts.mjs scripts/probes/quayRail.ts stockholm
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { initPhysics } from "../../src/core/Physics";
import { getMap } from "../../src/maps";
import { Track } from "../../src/track/Track";

function segDist(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax;
  const dz = bz - az;
  const l2 = dx * dx + dz * dz;
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2));
  return Math.hypot(px - (ax + dx * t), pz - (az + dz * t));
}
function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
  return h;
}
export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }) {
  const map = getMap(args[0] ?? "stockholm")!;
  const scene = new Scene(new NullEngine());
  await initPhysics(scene, wasmBinary);
  const track = new Track(scene, map, { lite: true });
  const city = track.city!;
  const wl = map.terrain.waterLevel;
  const bl = city.blockades;
  console.log(
    `${map.id}: blockades ${bl.length} (railing ${bl.filter((b) => b.kind === "railing").length}) hash ${hash(JSON.stringify(bl)).toString(16)}; buildings ${city.buildings.length} hash ${hash(JSON.stringify(city.buildings)).toString(16)}`,
  );
  if (wl === undefined) return;
  const edges: number[][] = [];
  for (const poly of map.terrain.land?.polygons ?? [])
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++)
      edges.push([poly[j]![0], poly[j]![1], poly[i]![0], poly[i]![1]]);
  const bridgePts: { x: number; z: number; r: number }[] = [];
  for (const b of map.bridges ?? [])
    for (let d = b.from; d <= b.to; d += 2) {
      const f = track.spline.frame(d);
      bridgePts.push({ x: f.x, z: f.z, r: f.hw + 9 });
    }
  let bad = 0;
  let total = 0;
  const examples: string[] = [];
  for (const c of track.boundary) {
    for (let i = 0; i < c.length; i++) {
      const a = c[i]!;
      const b = c[(i + 1) % c.length]!;
      const len = Math.hypot(b.x - a.x, b.z - a.z);
      for (let t = 0; t < len; t += 2) {
        const x = a.x + ((b.x - a.x) * t) / len;
        const z = a.z + ((b.z - a.z) * t) / len;
        if (track.terrain.terrainHeight(x, z) >= wl || track.distanceToRoad(x, z) > 9) continue;
        if (bridgePts.some((p) => Math.hypot(x - p.x, z - p.z) < p.r)) continue;
        total++;
        if (edges.some((e) => segDist(x, z, e[0]!, e[1]!, e[2]!, e[3]!) < 1)) continue;
        if (bl.some((k) => segDist(x, z, k.x0, k.z0, k.x1, k.z1) < 1.5)) continue;
        bad++;
        if (examples.length < 8 && bad % 10 === 1) examples.push(`(${x.toFixed(0)},${z.toFixed(0)})`);
      }
    }
  }
  console.log(`wet reachable samples ${total}, uncovered ${bad} ${examples.join(" ")}`);
  scene.dispose();
}
