// Every corner (>= 25 deg) of a map and why it is or is not a drift candidate: node scripts/run-ts.mjs scripts/probes/driftCorners.ts <map>
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { getMap } from "../../src/maps";
import { TUNING } from "../../src/config/tuning";
import { RaceSession } from "../../src/race/RaceSession";
import { driftPlan } from "../../src/ai/DriftPlan";
import { findCorners, racingLine } from "../../src/ai/RacingLine";
import { inArcRange } from "../../src/track/arcRanges";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const [map = "skyline-loop"] = args;
  const s = await RaceSession.create({
    engine: new NullEngine(),
    map: getMap(map)!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary,
    racers: [{ name: "b", control: "ai", carClass: "striker", ai: { difficulty: "expert" } }],
  });
  const track = s.track;
  const line = racingLine(track);
  const n = line.n;
  const h = track.length / n;
  const plan = driftPlan(track);
  const D = TUNING.ai.drift;
  console.log(`${map}: ${track.length.toFixed(0)} m, n ${n}, ${plan.zones.length} zones`);
  for (const c of findCorners(track, 25)) {
    const len = (c.end - c.start + n) % n;
    let peakK = 0;
    for (let k = 0; k <= len; k++) peakK = Math.max(peakK, Math.abs(line.kappa[(c.start + k) % n]!));
    const why: string[] = [];
    if (Math.abs(c.netTurning) < D.netShare * c.turning) why.push("S-bend");
    if (c.turning < (D.minTurnDeg * Math.PI) / 180) why.push("turn<min");
    if (1 / Math.max(peakK, 1e-6) > D.maxRadiusM) why.push("radius");
    if (track.halfWidthAt((c.start + (len >> 1)) % n) < D.minHalfWidthM) why.push("narrow");
    const vGrip = Math.sqrt(D.refGrip / Math.max(peakK, 1e-6)) * 3.6;
    if (vGrip > D.maxGripKmh) why.push("fast");
    const from = c.start - Math.round(D.leadM / h);
    const span = Math.round(D.leadM / h) + len + Math.round(D.tailM / h);
    let blocked = "";
    for (let k = 0; k <= span && !blocked; k++) {
      const i = (((from + k) % n) + n) % n;
      const d = i * h;
      if (line.ice[i] === 1) blocked = "ice";
      for (const r of track.bridges) if (inArcRange(d, r, track.length) || inArcRange(d + D.wallLeadM, r, track.length)) blocked = "bridge";
      for (const t of track.tunnels) if (inArcRange(d, t, track.length) || inArcRange(d + D.wallLeadM, t, track.length)) blocked = "tunnel";
      for (const r of line.ramps) if (i >= r.zoneFrom - 3 && i <= r.zoneTo + 3) blocked = "ramp";
    }
    if (blocked) why.push(blocked);
    const z = plan.zones.find((q) => q.start === c.start);
    console.log(`  ${(c.start * h).toFixed(0).padStart(5)}..${(c.end * h).toFixed(0).padStart(5)} m wp ${String(c.start).padStart(4)} ${c.side > 0 ? "R" : "L"} ${((c.turning * 180) / Math.PI).toFixed(0).padStart(3)} deg r ${(1 / Math.max(peakK, 1e-6)).toFixed(0).padStart(3)} vGrip ${vGrip.toFixed(0)} hw ${track.halfWidthAt(c.peak).toFixed(1)}  ${z ? "ZONE" : why.join(",")}`);
  }
  s.dispose();
}
