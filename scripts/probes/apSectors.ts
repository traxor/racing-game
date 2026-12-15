// Autopilot clean lap sector times per class: node scripts/run-ts.mjs scripts/probes/apSectors.ts <map> [sectorM]
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";
import { resolveCarSpec } from "../../src/vehicle/CarClass";

const LAT: Record<string, number> = { striker: 13.35, bulwark: 12.81, wasp: 13.5, lance: 11.71 };
export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const [map = "frostline-pass", sec = "200"] = args;
  const out: Record<string, number[]> = {};
  const offs: Record<string, number[]> = {};
  for (const cls of ["striker", "bulwark", "wasp", "lance"]) {
    const s = await RaceSession.create({
      engine: new NullEngine(),
      map: { ...getMap(map)!, events: undefined, rockfall: undefined },
      graphics: HEADLESS_GRAPHICS,
      headless: true,
      wasmBinary,
      racers: [{ name: cls, control: "autopilot", carClass: cls as never, autopilotSpeedKmh: resolveCarSpec(cls as never).maxSpeedKmh, autopilotLateralAccel: LAT[cls] }],
    });
    const d = s.debug;
    d.reset({ laps: 1 });
    const L = s.track.length;
    const k = Math.ceil(L / Number(sec));
    const times: number[] = new Array(k).fill(0);
    const off: number[] = new Array(k).fill(0);
    let snap = d.snapshot();
    let cum = 0;
    let last = snap.progress;
    while (snap.phase !== "finished" && snap.raceTime < 200) {
      snap = d.advance(1 / 60);
      let dp = snap.progress - last;
      if (dp < -0.5) dp += 1;
      if (dp > 0.5) dp -= 1;
      cum += dp * L;
      last = snap.progress;
      const b = Math.min(k - 1, Math.max(0, Math.floor(cum / Number(sec))));
      if (snap.player.wheelsOffRoad > 0) off[b]! += 1 / 60;
      times[b] = snap.raceTime;
      if (cum >= L) break;
    }
    out[cls] = times;
    offs[cls] = off;
    s.dispose();
  }
  for (let i = 0; i < out.striker!.length; i++)
    console.log(`${String(i * Number(sec)).padStart(5)} m  ` + Object.keys(out).map((c) => `${c} ${out[c]![i]!.toFixed(1).padStart(6)} (off ${offs[c]![i]!.toFixed(1)})`).join("  "));
}
