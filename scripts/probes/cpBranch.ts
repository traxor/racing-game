// Container Port: the branches and the lane geometry.   node scripts/run-ts.mjs scripts/probes/cpBranch.ts
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { initPhysics } from "../../src/core/Physics";
import { getMap } from "../../src/maps";
import { Track } from "../../src/track/Track";

export default async function ({ wasmBinary }: { wasmBinary: ArrayBuffer }): Promise<void> {
  const map = getMap("container-port")!;
  const scene = new Scene(new NullEngine());
  await initPhysics(scene, wasmBinary);
  const track = new Track(scene, map, { lite: true });
  console.log("length", track.length.toFixed(1));
  for (const b of track.branches) {
    console.log(`branch ${b.id} piece ${b.piece} ${b.from.toFixed(0)}..${b.to.toFixed(0)} length ${b.length.toFixed(1)} points ${b.waypoints.length}`);
    for (let i = 0; i < b.waypoints.length; i += 4) {
      const w = b.waypoints[i]!;
      console.log("  ", w.x.toFixed(1), w.z.toFixed(1));
    }
  }
  track.pickupSpots.forEach((p, i) => { const n = track.nearest(p); console.log("box", i, (n.progress * track.length).toFixed(0), "lat", n.lateral.toFixed(1), "piece", n.piece); });
  for (let z = -130; z <= -90; z += 4) console.log('h', z, track.heightAt(-198, z).toFixed(2), track.heightAt(-215, z).toFixed(2), track.heightAt(-206.5, z).toFixed(2));
  const [px, pz, rad] = (process.env.NEAR ?? "").split(",").map(Number);
  if (px !== undefined && !Number.isNaN(px)) {
    for (const o of track.obstacles) if (Math.hypot(o.x - px, o.z - pz!) < rad!) console.log("obstacle", o.kind, o.x.toFixed(1), o.z.toFixed(1), "r", o.radius.toFixed(1), JSON.stringify(o).slice(0, 160));
    for (const b of track.city?.blockades ?? []) if (Math.hypot(b.x - px, b.z - pz!) < rad!) console.log("blockade", JSON.stringify(b).slice(0, 200));
    for (const b of track.city?.containers ?? []) if (Math.hypot(b.x - px, b.z - pz!) < rad!) console.log("bay", b.x.toFixed(1), b.z.toFixed(1), "n", b.n, "lv", b.levels, "hw", b.halfWidth.toFixed(1), "hd", b.halfDepth.toFixed(1), "h", b.heading.toFixed(2));
  }
}
