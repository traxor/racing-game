// Damage probe: per-tick dv / health traces for a wall hit, and the largest dv on a clean autopilot lap.
//   node scripts/run-ts.mjs scripts/probes/damage-probe.ts [wall|laps|tree]
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";
import { TUNING } from "../../src/config/tuning";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const engine = new NullEngine();
  const mk = async (id: string): Promise<RaceSession> =>
    RaceSession.create({ engine, map: getMap(id)!, graphics: HEADLESS_GRAPHICS, headless: true, wasmBinary });
  const mode = args[0] ?? "wall";
  if (mode === "wall") {
    const s = await mk("test-oval");
    const d = s.debug;
    const R = TUNING.track.turnRadius;
    for (const sp of [14, 27.8]) {
      d.reset();
      d.teleport(R, -80, Math.PI / 2, sp);
      d.setInput({ throttle: sp > 20 ? 0.3 : 0 });
      const car = s.player;
      let last = car.health;
      for (let i = 0; i < 360; i++) {
        const before = car.speedKmh / 3.6;
        d.advance(1 / 60);
        if (before - car.speedKmh / 3.6 > 5) console.log("hit: speed", before.toFixed(1), "->", (car.speedKmh / 3.6).toFixed(1));
        if (car.health !== last) {
          console.log(`start ${sp} m/s t=${i} health ${last.toFixed(1)} -> ${car.health.toFixed(1)} speed ${car.speedKmh.toFixed(0)}`);
          last = car.health;
        }
      }
      console.log("final", car.health.toFixed(1), "wrecked", car.wrecked);
    }
    s.dispose();
  } else if (mode === "lake") {
    const s = await mk("pinewood-ridge");
    const t = s.track;
    const level = getMap("pinewood-ridge")!.terrain.waterLevel!;
    const D = getMap("pinewood-ridge")!.boundary.distance;
    let cells = 0;
    let minDr = Infinity;
    let deepest = 0;
    for (let x = -600; x <= 600; x += 4)
      for (let z = -600; z <= 600; z += 4) {
        const h = t.heightAt(x, z);
        if (h >= level - 0.5) continue;
        const dr = t.distanceToRoad(x, z);
        minDr = Math.min(minDr, dr);
        if (dr < D) {
          cells++;
          deepest = Math.max(deepest, level - h);
        }
      }
    console.log("boundary", D, "min dist to road of water", minDr.toFixed(1), "water cells inside boundary", cells, "deepest", deepest.toFixed(2));
    s.dispose();
  } else if (mode === "water") {
    const s = await mk("pinewood-ridge");
    const d = s.debug;
    const t = d.track();
    const level = getMap("pinewood-ridge")!.terrain.waterLevel!;
    d.reset();
    let best = { dr: Infinity, x: 0, z: 0 };
    for (let x = -730; x <= 730; x += 8)
      for (let z = -730; z <= 730; z += 8) {
        if (t.heightAt(x, z) >= level - 1.5) continue;
        const dr = t.distanceToRoad(x, z);
        if (dr < best.dr) best = { dr, x, z };
      }
    let bi = 0;
    let bd = Infinity;
    t.waypoints.forEach((w, i) => {
      const dd = (w.x - best.x) ** 2 + (w.z - best.z) ** 2;
      if (dd < bd) {
        bd = dd;
        bi = i;
      }
    });
    const w = t.waypoints[bi]!;
    console.log("target", best, "from waypoint", w.x.toFixed(0), w.z.toFixed(0), "level", level);
    const near = t.obstacles.filter((o) => Math.hypot(o.x - w.x, o.z - w.z) < 30);
    console.log("obstacles near start", JSON.stringify(near.map((o) => ({ ...o, x: +o.x.toFixed(1), z: +o.z.toFixed(1) }))));
    d.teleport(w.x, w.z, Math.atan2(best.x - w.x, best.z - w.z), 15);
    d.setInput({ throttle: 1 });
    const car = s.player;
    for (let i = 0; i < 60 * 12; i++) {
      d.advance(1 / 60);
      if (i % 30 === 0)
        console.log(i, "pos", car.position.x.toFixed(1), car.position.y.toFixed(2), car.position.z.toFixed(1), "ground", t.heightAt(car.position.x, car.position.z, car.position.y).toFixed(2), "speed", car.speedKmh.toFixed(0), "hp", car.health.toFixed(1), "depth", car.waterDepth.toFixed(2), "dr", t.distanceToRoad(car.position.x, car.position.z).toFixed(1));
    }
    s.dispose();
  } else if (mode === "laps") {
    for (const id of ["test-oval", "pinewood-ridge", "sunset-canyon"]) {
      const s = await mk(id);
      const d = s.debug;
      d.reset({ laps: 1 });
      d.setAutopilot(true);
      let peak = 0;
      for (let i = 0; i < 60 * 150 && d.snapshot().lap < 1; i++) {
        d.advance(1 / 60);
        peak = Math.max(peak, s.player.hp.peakDv);
      }
      console.log(id, "peak dv", peak.toFixed(2), "health", s.player.health.toFixed(2), "t", d.snapshot().time.toFixed(0));
      s.dispose();
    }
  }
}

