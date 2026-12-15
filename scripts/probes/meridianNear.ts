// Samples the track along a line: node scripts/run-ts.mjs scripts/probes/meridianNear.ts <x0> <x1> <z> [step]
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const [x0 = "740", x1 = "650", z = "-390", step = "4"] = args;
  const s = await RaceSession.create({
    engine: new NullEngine(),
    map: getMap("meridian-international")!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary,
    racers: [{ name: "a", control: "external", carClass: "striker" }],
  });
  const t = s.track;
  console.log("length", t.length, "tunnels", JSON.stringify(t.tunnels.map((u) => ({ from: u.from, to: u.to }))));
  const dir = Number(x1) < Number(x0) ? -1 : 1;
  for (let x = Number(x0); dir * x <= dir * Number(x1); x += dir * Number(step)) {
    console.log(x, "h", t.heightAt(x, Number(z)).toFixed(2), "inTunnel", (t.inTunnel as unknown as (x: number, z: number) => number)?.call?.(t, x, Number(z)));
  }
  s.dispose();
}
