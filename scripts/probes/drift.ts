// Drift measurement probe: node scripts/run-ts.mjs scripts/probes/drift.ts [class] [kmh]   (V=1 for a time series)
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";

type Step = { t: number; input: Record<string, unknown> };

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const classes = args[0] ? [args[0]] : ["striker", "bulwark", "wasp", "lance"];
  const speeds = args[1] ? [Number(args[1])] : [100];
  for (const cls of classes) {
    const s = await RaceSession.create({
      engine: new NullEngine(),
      map: getMap("test-oval")!,
      graphics: HEADLESS_GRAPHICS,
      headless: true,
      wasmBinary,
      racers: [{ name: "p", control: "external", carClass: cls as never }],
    });
    const d = s.debug;
    const cases: Record<string, Step[]> = {
      grip_full: [{ t: 0, input: { throttle: 1, steer: 1 } }],
      drift_full: [{ t: 0, input: { throttle: 1, steer: 1, drift: true } }],
      drift_half: [{ t: 0, input: { throttle: 1, steer: 0.5, drift: true } }],
      drift_nosteer: [{ t: 0, input: { throttle: 1, steer: 0, drift: true } }],
      drift_coast: [{ t: 0, input: { throttle: 0, steer: 1, drift: true } }],
      drift_counter: [
        { t: 0, input: { throttle: 1, steer: 1, drift: true } },
        { t: 1.2, input: { throttle: 1, steer: -1, drift: true } },
      ],
      drift_rel_steer: [
        { t: 0, input: { throttle: 1, steer: 1, drift: true } },
        { t: 1.2, input: { throttle: 1, steer: 1, drift: false } },
      ],
      drift_release: [
        { t: 0, input: { throttle: 1, steer: 1, drift: true } },
        { t: 1.2, input: { throttle: 1, steer: 0, drift: false } },
      ],
    };
    for (const kmh of speeds) {
      console.log(`\n=== ${cls} @ ${kmh} km/h ===`);
      for (const [name, steps] of Object.entries(cases)) {
        d.reset();
        d.teleport(0, -120, 0, kmh / 3.6);
        let prevH = d.snapshot().player.heading;
        const v0 = d.snapshot().player.speedKmh;
        const N = 150; // 2.5 s
        let maxSlip = 0;
        let maxYaw = 0;
        const rows: string[] = [];
        let si = 0;
        for (let i = 0; i < N; i++) {
          const t = i / 60;
          while (si < steps.length && steps[si]!.t <= t + 1e-9) d.setInput(steps[si++]!.input as never);
          const sn = d.advance(1 / 60);
          const p = sn.player;
          let dh = p.heading - prevH;
          while (dh > Math.PI) dh -= 2 * Math.PI;
          while (dh < -Math.PI) dh += 2 * Math.PI;
          prevH = p.heading;
          const yaw = dh * 60;
          const slip = (Math.atan2(p.lateralSpeed, Math.max(0.1, p.forwardSpeed)) * 180) / Math.PI;
          maxSlip = Math.max(maxSlip, Math.abs(slip));
          maxYaw = Math.max(maxYaw, Math.abs(yaw));
          if ((i + 1) % (process.env.V === "12" ? 5 : 15) === 0)
            rows.push(`${((i + 1) / 60).toFixed(2)}s yaw ${yaw.toFixed(2)} slip ${slip.toFixed(1)}° v ${p.speedKmh.toFixed(0)}`);
        }
        const p = d.snapshot().player;
        console.log(
          `${name.padEnd(14)} maxYaw ${maxYaw.toFixed(2)} rad/s  maxSlip ${maxSlip.toFixed(1)}°  speed ${v0.toFixed(0)}->${p.speedKmh.toFixed(0)} km/h (${((p.speedKmh / v0) * 100).toFixed(0)}%)  heading ${((p.heading * 180) / Math.PI).toFixed(0)}° upY ${p.upY.toFixed(2)}`,
        );
        if (process.env.V) for (const r of rows) console.log("    " + r);
      }
    }
    s.dispose();
  }
}
