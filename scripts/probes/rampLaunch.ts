// Probe: drops the player 40 m before each map ramp at the design speed (throttle held), straight at the ramp, and
// prints the flight (max height over the road, airborne time, landing distance from the lip vs the rampFlight
// prediction), whether it got the air box, and the damage. Sanity check only (the ramps: suite is the real test).
//   node scripts/run-ts.mjs scripts/probes/rampLaunch.ts [map-id] [speed factor]
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { TUNING } from "../../src/config/tuning";
import { ALL_MAPS } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";
import { landingZone } from "../../src/track/rampFlight";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const factor = Number(args[1] ?? 1);
  for (const map of ALL_MAPS) {
    if (!map.ramps?.length || (args[0] && args[0] !== map.id)) continue;
    const s = await RaceSession.create({ engine: new NullEngine(), map, graphics: HEADLESS_GRAPHICS, headless: true, wasmBinary, laps: 3 });
    const d = s.debug;
    const t = s.track;
    t.rampFrames.forEach((fr, i) => {
      d.reset();
      const v = TUNING.ramps.designSpeed * factor;
      const spec = fr.spec;
      const start = t.spotAt(spec.distance - 45, spec.lateral);
      d.teleport(start.position.x, start.position.z, start.heading, v);
      let maxRise = 0;
      let airT = 0;
      let landed: number | null = null;
      let wasAir = false;
      const hp0 = d.snapshot().player.health;
      const items0 = JSON.stringify(d.snapshot().player.loadout);
      let minUp = 1;
      let maxSpeedKmh = 0;
      for (let k = 0; k < 4 / TUNING.sim.fixedDt; k++) {
        // hold the speed: throttle while under it, coast above
        const sn = d.snapshot().player;
        d.setInput({ throttle: sn.forwardSpeed < v ? 1 : 0, steer: 0 });
        const p = d.advance(TUNING.sim.fixedDt).player;
        const ground = t.heightAt(p.pos[0], p.pos[2]);
        const air = p.wheelsGrounded === 0;
        maxSpeedKmh = Math.max(maxSpeedKmh, p.speedKmh);
        if (air) {
          airT += TUNING.sim.fixedDt;
          maxRise = Math.max(maxRise, p.pos[1] - ground);
        }
        minUp = Math.min(minUp, p.upY);
        if (wasAir && !air && landed === null && airT > 0.2) {
          const n = t.nearest({ x: p.pos[0], y: p.pos[1], z: p.pos[2] } as never);
          landed = n.progress * t.length - spec.distance;
        }
        wasAir = air;
      }
      const sn = d.snapshot().player;
      const pred = landingZone(spec, v, { downGrade: fr.downGrade })[1] - spec.distance;
      console.log(
        `${map.id} ramp ${i} ${spec.kind} @ ${(v * 3.6).toFixed(0)} km/h: air ${airT.toFixed(2)} s, max centre over ground ${maxRise.toFixed(2)} m, landed ${landed?.toFixed(1) ?? "-"} m past the lip (predicted wheels ${pred.toFixed(1)}), minUpY ${minUp.toFixed(2)}, hp ${hp0}->${sn.health.toFixed(0)}, damage ${JSON.stringify(sn.damage)}, item ${items0 !== JSON.stringify(sn.loadout) ? "GOT" : "none"}`,
      );
    });
    s.dispose();
  }
}
