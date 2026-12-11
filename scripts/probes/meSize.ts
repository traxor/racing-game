// Prints the JSON size of the protocol v9 `me` (own-car state) as sent and with candidate reductions, for a car driving a lap.
//   node scripts/run-ts.mjs scripts/probes/meSize.ts [seconds]
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { getMap } from "../../src/maps";
import { ME_DIGITS, roundDeep } from "../../src/net/protocol";
import { RaceSession } from "../../src/race/RaceSession";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const secs = Number(args[0] ?? 20);
  const s = await RaceSession.create({
    engine: new NullEngine(),
    map: getMap("test-oval")!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary,
    racers: [{ name: "b", control: "autopilot" }],
  });
  const d = s.debug;
  d.reset({ laps: 3 });
  let n = 0;
  const sum = { raw: 0, r6: 0, r4: 0, noZero: 0 };
  const zeroless = (x: unknown): unknown => {
    if (Array.isArray(x)) return x.map(zeroless);
    if (x && typeof x === "object") {
      const o: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(x)) if (!(v === 0 || v === false || v === null)) o[k] = zeroless(v);
      return o;
    }
    return x;
  };
  let sample = "";
  for (let i = 0; i < secs * 60; i++) {
    d.advance(1 / 60);
    if (i % 2 || i < 300) continue;
    const st = s.racers[0]!.getState();
    sum.raw += JSON.stringify(st).length;
    const r6 = roundDeep(st, ME_DIGITS);
    sum.r6 += JSON.stringify(r6).length;
    sum.r4 += JSON.stringify(roundDeep(st, 4)).length;
    sum.noZero += JSON.stringify(zeroless(r6)).length;
    if (!sample) sample = JSON.stringify(r6);
    n++;
  }
  console.log(`${n} states; mean bytes: raw ${(sum.raw / n).toFixed(0)}, rounded to ${ME_DIGITS} ${(sum.r6 / n).toFixed(0)}, to 4 ${(sum.r4 / n).toFixed(0)}, zero/false/null fields omitted ${(sum.noZero / n).toFixed(0)}`);
  console.log(sample);
  s.dispose();
}
