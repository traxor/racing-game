// Manual probe: the balance limit autopilot's clean lap on Five Boroughs (time, where it wrecks).
//   node scripts/run-ts.mjs scripts/probes/nycAutopilot.ts <class> <lateralAccel>
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";
import { resolveCarSpec } from "../../src/vehicle/CarClass";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const [cls = "striker", accel = "13"] = args;
  const spec = resolveCarSpec(cls as never);
  const s = await RaceSession.create({
    engine: new NullEngine(),
    map: { ...getMap("five-boroughs")!, events: [] },
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary,
    racers: [
      { name: cls, control: "autopilot", carClass: cls as never, autopilotSpeedKmh: spec.maxSpeedKmh, autopilotLateralAccel: Number(accel) },
    ],
  });
  const d = s.debug;
  d.reset({ laps: 1 });
  let wasWrecked = false;
  let sn = d.snapshot();
  const ev = getMap("five-boroughs")!.events ?? [];
  const seen = new Set<string>();
  while (sn.phase !== "finished" && sn.raceTime < 900) {
    sn = d.advance(1 / 30);
    for (const e of ev) {
      const m = sn.progress * s.track.length;
      if (!seen.has(e.id) && m >= e.crossings[0]! && m < e.crossings[0]! + 200) {
        seen.add(e.id);
        console.log("PASS", e.id, "at lap m", e.crossings[0]!.toFixed(0), "t", sn.raceTime.toFixed(1));
      }
    }
    if (sn.player.wrecked && !wasWrecked) console.log("WRECK t", sn.raceTime.toFixed(1), "m", (sn.progress * s.track.length).toFixed(0), "v", sn.player.speedKmh.toFixed(0), "off", sn.offCentre.toFixed(1));
    wasWrecked = sn.player.wrecked;
  }
  console.log(cls, "lap time", sn.raceTime.toFixed(1), "phase", sn.phase);
  s.dispose();
}
