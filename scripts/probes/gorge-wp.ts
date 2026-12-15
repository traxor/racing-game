// Waypoints of iron-gorge around a lap distance: node scripts/run-ts.mjs scripts/probes/gorge-wp.ts [from] [to]
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const [from = "3800", to = "3900"] = args;
  const s = await RaceSession.create({
    engine: new NullEngine(),
    map: getMap("iron-gorge")!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary,
    dummies: false,
    racers: [{ name: "x", control: "autopilot", carClass: "striker" }],
  });
  const t = s.track;
  const n = t.waypoints.length;
  const sp = t.length / n;
  console.log(`waypoints ${n} spacing ${sp.toFixed(2)}`);
  for (let i = 0; i < n; i++) {
    const d = i * sp;
    if (d < Number(from) || d > Number(to)) continue;
    const a = t.waypoints[(i - 2 + n) % n]!;
    const b = t.waypoints[i]!;
    const c = t.waypoints[(i + 2) % n]!;
    const cross = Math.abs((b.x - a.x) * (c.z - b.z) - (b.z - a.z) * (c.x - b.x));
    const den = Math.hypot(b.x - a.x, b.z - a.z) * Math.hypot(c.x - b.x, c.z - b.z) * Math.hypot(c.x - a.x, c.z - a.z);
    console.log(`${d.toFixed(0)} ${b.x.toFixed(1)},${b.z.toFixed(1)} curv ${(den > 1e-9 ? (2 * cross) / den : 0).toFixed(4)}`);
  }
  s.dispose();
}
