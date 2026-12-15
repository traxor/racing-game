// Wreck laps of the limit autopilot on iron-gorge: node scripts/run-ts.mjs scripts/probes/gorge-wreck.ts [class]
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";
import { resolveCarSpec } from "../../src/vehicle/CarClass";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const cls = (args[0] ?? "striker") as never;
  for (const fr of [-1, 0.2, 0.4, 0.6, 0.8]) {
    const s = await RaceSession.create({
      engine: new NullEngine(),
      map: getMap("iron-gorge")!,
      graphics: HEADLESS_GRAPHICS,
      headless: true,
      wasmBinary,
      dummies: false,
      racers: [{ name: "x", control: "autopilot", carClass: cls, autopilotSpeedKmh: resolveCarSpec(cls).maxSpeedKmh, autopilotLateralAccel: 13 }],
    });
    const d = s.debug;
    d.reset({ laps: 1 });
    let pending = fr > 0;
    let last = d.snapshot().progress;
    let cum = 0;
    let t = -1;
    let log = "";
    for (let i = 0; i < 300 * 60; i++) {
      const snap = d.advance(1 / 60);
      if (pending && snap.raceTime >= fr * 117) {
        d.setHealth(0);
        pending = false;
        log += ` wreck at ${snap.raceTime.toFixed(1)} prog ${snap.progress.toFixed(3)};`;
      }
      let dp = snap.progress - last;
      if (dp < -0.5) dp += 1;
      else if (dp > 0.5) dp -= 1;
      cum += dp;
      last = snap.progress;
      if (cum >= 1) {
        t = snap.raceTime;
        break;
      }
    }
    console.log(`fraction ${fr}: lap ${t.toFixed(1)}${log}`);
    s.dispose();
  }
}
