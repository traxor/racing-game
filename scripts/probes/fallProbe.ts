// Probe: drops a car into the jump-test chasm and prints its height and wreck state.
//   node scripts/run-ts.mjs scripts/probes/fallProbe.ts
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { TUNING } from "../../src/config/tuning";
import { getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";

export default async function ({ wasmBinary }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const s = await RaceSession.create({
    engine: new NullEngine(),
    map: getMap("jump-test")!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary,
    dummies: false,
  });
  const d = s.debug;
  const plan = s.track.jumps[0]!;
  d.reset();
  while (d.snapshot().phase !== "racing") d.advance(TUNING.sim.fixedDt);
  const p = s.track.spotAt(plan.lip + plan.gap / 2, 0);
  console.log("spot y", p.position.y, "heightAt", s.track.heightAt(p.position.x, p.position.z));
  for (const lat of [0, 5, 12, 20, 30])
    for (const a of [-20, 0, 13, 26, 40]) {
      const q = s.track.spotAt(plan.lip + a, lat);
      console.log("lat", lat, "a", a, "h", s.track.heightAt(q.position.x, q.position.z).toFixed(2));
    }
  d.teleport(p.position.x, p.position.z, p.heading, 0);
  for (let i = 0; i < 200; i++) {
    const r = d.advance(TUNING.sim.fixedDt).player;
    if (i % 20 === 0) console.log(i, r.pos[1].toFixed(2), r.wrecked, r.health);
  }
  s.dispose();
}
