// Traces the limit autopilot: node scripts/run-ts.mjs scripts/probes/apTrace.ts <map> <class> <fromS> <toS> [everyS]
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";
import { resolveCarSpec } from "../../src/vehicle/CarClass";

const LAT: Record<string, number> = { striker: 13.35, bulwark: 12.81, wasp: 13.5, lance: 11.71 };
export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const [map = "meridian-international", cls = "striker", from = "90", to = "130", every = "1"] = args;
  const s = await RaceSession.create({
    engine: new NullEngine(),
    map: getMap(map)!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary,
    racers: [{ name: cls, control: "autopilot", carClass: cls as never, autopilotSpeedKmh: resolveCarSpec(cls as never).maxSpeedKmh, autopilotLateralAccel: LAT[cls] }],
  });
  const d = s.debug;
  d.reset({ laps: 1 });
  if (process.env.TP) {
    const [tx, tz, th] = process.env.TP.split(",").map(Number);
    d.teleport(tx!, tz!, th!);
  }
  let snap = d.snapshot();
  let nextPrint = Number(from);
  while (snap.raceTime < Number(to)) {
    snap = d.advance(1 / 60);
    if (snap.raceTime >= nextPrint) {
      const p = snap.player;
      console.log(
        `t ${snap.raceTime.toFixed(1)} prog ${(snap.progress * s.track.length).toFixed(0)} pos ${p.pos[0].toFixed(0)},${p.pos[2].toFixed(0)} v ${p.speedKmh.toFixed(0)} off ${snap.offCentre.toFixed(1)} up ${p.upY.toFixed(2)} hp ${p.health.toFixed(0)}${p.wrecked ? " WRECKED" : ""}`,
      );
      nextPrint += Number(every);
    }
  }
  s.dispose();
}
