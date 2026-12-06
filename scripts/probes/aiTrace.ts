// Traces one lone bot: node scripts/run-ts.mjs scripts/probes/aiTrace.ts <class> <map> <difficulty> [seconds] [everyTicks]
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { getMap } from "../../src/maps";
import { TUNING } from "../../src/config/tuning";
import { RaceSession } from "../../src/race/RaceSession";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const [cls = "striker", map = "test-oval", diff = "expert", secs = "40", every = "30"] = args;
  // OVR='{"steerLagMs":0}' overrides fields of the difficulty row; HUM='{"reactionShare":0}' of TUNING.ai.human
  if (process.env.OVR) Object.assign(TUNING.ai.difficulty[diff as "expert"], JSON.parse(process.env.OVR));
  if (process.env.HUM) Object.assign(TUNING.ai.human, JSON.parse(process.env.HUM));
  const s = await RaceSession.create({
    engine: new NullEngine(),
    map: getMap(map)!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary,
    racers: [{ name: "b", control: "ai", carClass: cls as never, ai: { difficulty: diff as never } }],
  });
  const d = s.debug;
  d.reset({ laps: 3 });
  const n = Math.round(Number(secs) * 60);
  for (let i = 0; i < n; i++) {
    const sn = d.advance(1 / 60);
    if (i % Number(every) === 0) {
      const p = sn.player;
      const a = sn.racers[0]!.ai!;
      console.log(
        `t ${sn.raceTime.toFixed(2)} lap ${sn.lap} prog ${sn.progress.toFixed(3)} v ${p.speedKmh.toFixed(0)} v* ${(a.targetSpeed * 3.6).toFixed(0)} ` +
          `lat ${p.lateralSpeed.toFixed(1)} off ${sn.offCentre.toFixed(1)} line ${a.targetOffset.toFixed(1)} grip ${a.gripScale.toFixed(2)} thr ${s.appliedInputs[0]!.throttle.toFixed(2)} brk ${s.appliedInputs[0]!.brake.toFixed(2)} st ${s.appliedInputs[0]!.steer.toFixed(2)} up ${p.upY.toFixed(2)} hp ${p.health.toFixed(0)} wo ${p.wheelsOffRoad} plan ${JSON.stringify(s.botOf(0)!.human.currentPlan)} mods ${JSON.stringify(s.botOf(0)!.human.mods)}${p.wrecked ? " WRECKED" : ""}${sn.missedCheckpoint ? " MISSED" : ""}`,
      );
    }
  }
  s.dispose();
}
