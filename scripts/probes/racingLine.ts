// Prints per map the racing line stats and per-class predicted laps; optional SVG dump of each line.
//   node scripts/run-ts.mjs scripts/probes/racingLine.ts [svgDir]
import "../../src/babylonSideEffects";
import { mkdirSync, writeFileSync } from "node:fs";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { TUNING } from "../../src/config/tuning";
import { initPhysics } from "../../src/core/Physics";
import { MAPS } from "../../src/maps";
import { racingLine } from "../../src/ai/RacingLine";
import { predictedLapTime, speedProfile } from "../../src/ai/SpeedProfile";
import { Track } from "../../src/track/Track";
import { CAR_CLASSES, resolveCarSpec } from "../../src/vehicle/CarClass";
import { LIMIT_CAP, LIMIT_FACTOR } from "../../src/debug/carScenarios";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const svgDir = args[0];
  if (svgDir) mkdirSync(svgDir, { recursive: true });
  const engine = new NullEngine();
  const best = Math.max(...Object.values(TUNING.ai.classGrip));
  const factor = Math.min(LIMIT_FACTOR, LIMIT_CAP / best);
  for (const map of MAPS) {
    const scene = new Scene(engine);
    await initPhysics(scene, wasmBinary);
    const track = new Track(scene, map, { lite: true });
    const line = racingLine(track);
    const n = line.n;
    const k = TUNING.ai.line.curvatureSpan;
    let sumC = 0;
    let maxC = 0;
    let sumL = 0;
    let maxL = 0;
    let minEdge = Infinity;
    for (let i = 0; i < n; i++) {
      const a = track.waypoints[(i - k + n) % n]!;
      const b = track.waypoints[i]!;
      const c = track.waypoints[(i + k) % n]!;
      const cross = Math.abs((b.x - a.x) * (c.z - b.z) - (b.z - a.z) * (c.x - b.x));
      const den = Math.hypot(b.x - a.x, b.z - a.z) * Math.hypot(c.x - b.x, c.z - b.z) * Math.hypot(c.x - a.x, c.z - a.z);
      const kc = den > 1e-9 ? (2 * cross) / den : 0;
      sumC += kc;
      maxC = Math.max(maxC, kc);
      sumL += Math.abs(line.kappa[i]!);
      maxL = Math.max(maxL, Math.abs(line.kappa[i]!));
      minEdge = Math.min(minEdge, -track.distanceToRoad(line.x[i]!, line.z[i]!));
    }
    console.log(
      `${map.id}: n=${n} centre len ${track.length.toFixed(0)} m line len ${line.length.toFixed(0)} m | mean k centre ${(sumC / n).toFixed(5)} line ${(sumL / n).toFixed(5)} | max k centre ${maxC.toFixed(4)} line ${maxL.toFixed(4)} | min edge ${minEdge.toFixed(2)} m`,
    );
    for (const cls of CAR_CLASSES) {
      const spec = resolveCarSpec(cls);
      const prof = speedProfile(line, spec, TUNING.ai.classGrip[cls] * factor);
      let lo = Infinity;
      for (const v of prof) lo = Math.min(lo, v);
      console.log(`  ${cls}: predicted lap ${predictedLapTime(line, prof).toFixed(2)} s, min speed ${(lo * 3.6).toFixed(0)} km/h`);
    }
    if (svgDir) {
      let xmin = Infinity, xmax = -Infinity, zmin = Infinity, zmax = -Infinity;
      for (const w of track.waypoints) {
        xmin = Math.min(xmin, w.x); xmax = Math.max(xmax, w.x); zmin = Math.min(zmin, w.z); zmax = Math.max(zmax, w.z);
      }
      const pad = 20;
      const pts = (xs: ArrayLike<number>, zs: ArrayLike<number>): string => {
        let d = "";
        for (let i = 0; i < n; i++) d += `${i ? "L" : "M"}${xs[i]!.toFixed(1)},${(-zs[i]!).toFixed(1)}`;
        return d + "Z";
      };
      const cxs = track.waypoints.map((w) => w.x);
      const czs = track.waypoints.map((w) => w.z);
      const edge = (sign: number): string => {
        const xs: number[] = [];
        const zs: number[] = [];
        for (let i = 0; i < n; i++) {
          const a = track.waypoints[(i - 1 + n) % n]!;
          const b = track.waypoints[(i + 1) % n]!;
          const len = Math.hypot(b.x - a.x, b.z - a.z) || 1;
          const hw = track.halfWidthAt(i) * sign;
          xs.push(track.waypoints[i]!.x + ((b.z - a.z) / len) * hw);
          zs.push(track.waypoints[i]!.z - ((b.x - a.x) / len) * hw);
        }
        return pts(xs, zs);
      };
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${xmin - pad} ${-zmax - pad} ${xmax - xmin + 2 * pad} ${zmax - zmin + 2 * pad}" width="1000"><rect x="${xmin - pad}" y="${-zmax - pad}" width="100%" height="100%" fill="#222"/><path d="${edge(1)}" fill="none" stroke="#888" stroke-width="0.8"/><path d="${edge(-1)}" fill="none" stroke="#888" stroke-width="0.8"/><path d="${pts(cxs, czs)}" fill="none" stroke="#555" stroke-width="0.4"/><path d="${pts(line.x, line.z)}" fill="none" stroke="#f33" stroke-width="1.0"/></svg>`;
      writeFileSync(`${svgDir}/${map.id}.svg`, svg);
    }
    scene.dispose();
  }
  engine.dispose();
}
