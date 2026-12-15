// Prints the branch-test track: lengths, ratios, gate twins, nearest() mapping along each route.
//   node scripts/run-ts.mjs scripts/probes/branchProbe.ts [map-id]
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Scene } from "@babylonjs/core/scene";
import { initPhysics } from "../../src/core/Physics";
import { getMap } from "../../src/maps";
import { Track } from "../../src/track/Track";
import { racingLine } from "../../src/ai/RacingLine";
import { predictedLapTime, speedProfile } from "../../src/ai/SpeedProfile";
import { routeView } from "../../src/track/routeViews";
import { CAR_CLASSES, resolveCarSpec } from "../../src/vehicle/CarClass";
import { TUNING } from "../../src/config/tuning";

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
  for (const b of track.branchRoutes) {
    const out: string[] = [];
    for (let d = b.from; d <= b.to; d += 10) {
      const a = track.spotAt(d, 0, 0, 0).position;
      const c = track.spotAt(d, 0, 0, b.piece).position;
      out.push(`${(d - b.from).toFixed(0)}:${Math.hypot(a.x - c.x, a.z - c.z).toFixed(0)}`);
      if (d - b.from > 120 && d < b.to - 120) d += 30;
    }
    console.log(`gap ${b.id}: ${out.join(" ")}`);
  }
  for (const cls of CAR_CLASSES) {
    const spec = resolveCarSpec(cls);
    const out: string[] = [];
    for (let p = 0; p <= track.branches.length; p++) {
      const line = racingLine(routeView(track, p));
      out.push(`piece ${p}: line ${line.length.toFixed(0)} m, ${predictedLapTime(line, speedProfile(line, spec, TUNING.ai.classGrip[cls])).toFixed(1)} s`);
    }
    console.log(`${cls}: ${out.join(" | ")}`);
  }
  engine.dispose();
}
