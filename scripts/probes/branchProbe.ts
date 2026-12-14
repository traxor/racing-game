// Prints the branch-test track: lengths, ratios, gate twins, nearest() mapping along each route.
//   node scripts/run-ts.mjs scripts/probes/branchProbe.ts [map-id]
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Scene } from "@babylonjs/core/scene";
import { initPhysics } from "../../src/core/Physics";
import { getMap } from "../../src/maps";
import { Track } from "../../src/track/Track";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  await initPhysics(scene, wasmBinary);
  const map = getMap(args[0] ?? "branch-test")!;
  const t0 = Date.now();
  const track = new Track(scene, map, { lite: true });
  console.log(`built in ${Date.now() - t0} ms, lap ${track.length.toFixed(1)} m, boundary contours ${track.boundary.length}`);
  for (const b of track.branchRoutes) {
    const main = b.to - b.from;
    console.log(
      `branch ${b.id}: ${b.from.toFixed(1)}..${b.to.toFixed(1)} main ${main.toFixed(1)} m, branch ${b.length.toFixed(1)} m, ratio ${(b.length / main).toFixed(2)}`,
    );
    // walk the branch and check nearest() maps it monotonically
    let prev = -1;
    let bad = 0;
    let wrongPiece = 0;
    for (let s = 0; s <= b.length; s += 3) {
      const f = b.spline.frame(s);
      const n = track.nearest(new Vector3(f.x, f.y, f.z));
      if (n.piece !== b.piece) wrongPiece++;
      const lap = n.progress * track.length;
      if (lap < prev - 2) bad++;
      prev = lap;
    }
    console.log(`  nearest along branch: ${wrongPiece} samples on another piece, ${bad} non-monotonic`);
  }
  console.log(
    "gates:",
    track.checkpoints.map((g) => `${g.index}@${g.distance.toFixed(0)}${g.alts ? `+${g.alts.map((a) => a.piece).join(",")}` : ""}`).join(" "),
  );
  console.log("pickups", track.pickupSpots.length, "kits", track.repairKitSpots.length);
  engine.dispose();
}
