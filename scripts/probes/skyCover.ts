// The bots' cover map (ai/coverMap.ts) against the real cover rays (weapons/cover.ts) along each menu map's centreline.
//   node scripts/run-ts.mjs scripts/probes/skyCover.ts [map ...]
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { coverMap, coveredIn } from "../../src/ai/coverMap";
import { MAPS, getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";
import { coveredAt } from "../../src/weapons/cover";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const ids = args.length ? args : MAPS.map((m) => m.id);
  for (const id of ids) {
    const s = await RaceSession.create({
      engine: new NullEngine(),
      map: getMap(id)!,
      graphics: HEADLESS_GRAPHICS,
      headless: true,
      wasmBinary,
      racers: [{ name: "a", control: "external", carClass: "striker" }],
    });
    const track = s.track;
    const t0 = performance.now();
    const map = coverMap(track);
    const ms = performance.now() - t0;
    let real = 0;
    let mine = 0;
    let missed = 0;
    let extra = 0;
    let n = 0;
    const missedAt: number[] = [];
    for (let a = 0; a < track.length; a += 2) {
      const sp = track.spotAt(a, 0, 0);
      const r = coveredAt(s, sp.position.x, sp.position.y, sp.position.z) || track.inTunnel(a) > 0.5;
      const m = coveredIn(map, a);
      n++;
      if (r) real++;
      if (m) mine++;
      if (r && !m) {
        missed++;
        missedAt.push(Math.round(a));
      }
      if (m && !r) extra++;
    }
    const ranges = Array.from(map.from)
      .map((f, i) => `${f.toFixed(0)}..${map.to[i]!.toFixed(0)}`)
      .join(" ");
    console.log(
      `${id}: ranges ${map.from.length} (${ranges}) real ${real}/${n} mine ${mine} missed ${missed} extra ${extra} build ${ms.toFixed(1)} ms${missed ? " missedAt " + missedAt.slice(0, 12).join(",") : ""}`,
    );
    s.dispose();
  }
}
