// Probe (v22 WP3): flip table of the blast roll. Hits a car with a weapon's direct-hit blast from every angle around it
// (15 degree steps, just outside the half extents) at rest and at speed, and prints the minimum up.y over the next 2.5 s
// (< 0.3 = on its side or roof) and the share of hits that did so. Mines: offsets beside / in front of the centre, below it.
//   node scripts/run-ts.mjs scripts/probes/knockRoll.ts [class,class] [kmh,kmh] [seeker|tailgunner|darts|mine|all]
//   ROLL_SEEKER / ROLL_TAILGUNNER / ROLL_DARTS / ROLL_MINE = n overrides a roll number; VERBOSE=1 prints every angle
//   (suffix R / L = the car's top leaned right / left 0.2 s after the hit, f / b = forward / backward: it tips away from the blast)
import "../../src/babylonSideEffects";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { TUNING } from "../../src/config/tuning";
import { getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";
import type { CarClassId } from "../../src/vehicle/CarClass";

interface Spec {
  impulse: number;
  upFraction: number;
  spin: number;
  roll: number;
  hp: number;
  partGain: number;
  kind: "missile" | "rocket";
}

function specOf(w: string): Spec {
  const T = TUNING;
  const env = (k: string, d: number): number => (process.env[`ROLL_${k}`] ? Number(process.env[`ROLL_${k}`]) : d);
  if (w === "seeker")
    return {
      impulse: T.missile.explosionImpulse,
      upFraction: T.missile.upFraction,
      spin: T.missile.spin,
      roll: env("SEEKER", T.missile.roll),
      hp: 45,
      partGain: T.damage.parts.missileGain,
      kind: "missile",
    };
  if (w === "tailgunner") {
    const M = T.weapons.tailgunner;
    return { impulse: M.impulse, upFraction: M.upFraction, spin: M.spin, roll: env("TAILGUNNER", M.roll), hp: M.hp, partGain: M.partGain, kind: "missile" };
  }
  if (w === "darts") {
    const M = T.weapons.darts;
    return { impulse: M.impulse, upFraction: M.upFraction, spin: M.spin, roll: env("DARTS", M.roll), hp: M.hp, partGain: M.partGain, kind: "rocket" };
  }
  const M = T.weapons.mine;
  return { impulse: M.impulse, upFraction: M.upFraction, spin: M.spin, roll: env("MINE", M.roll), hp: M.hp, partGain: M.partGain, kind: "missile" };
}

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const classes = (args[0] ?? "striker").split(",");
  const speeds = (args[1] ?? "0,100").split(",").map(Number);
  const weapons = !args[2] || args[2] === "all" ? ["seeker", "tailgunner", "darts", "mine"] : [args[2]];
  const map = getMap("test-oval")!;
  for (const cls of classes) {
    const s = await RaceSession.create({
      engine: new NullEngine(),
      map,
      graphics: HEADLESS_GRAPHICS,
      headless: true,
      wasmBinary,
      racers: [{ name: "p", control: "local", carClass: cls as CarClassId }],
    });
    const d = s.debug;
    const car = s.racers[0]!;
    const hw = car.spec.width / 2;
    const hl = car.spec.length / 2;
    const DT = 1 / 60;
    const trial = (spec: Spec, kmh: number, right: number, fwd: number, below: boolean): { minUp: number; tilt: number; pitchT: number } => {
      d.reset();
      d.teleport(TUNING.track.turnRadius, -80, 0, kmh / 3.6);
      d.setInput({ throttle: 0 });
      for (let t = 0; t < 0.4; t += DT) d.advance(DT);
      const at = car.position.clone().addInPlace(car.right.scale(right)).addInPlace(car.forward.scale(fwd));
      if (below) at.y = car.position.y - 0.5;
      const away = new Vector3(car.position.x - at.x, 0, car.position.z - at.z);
      if (away.lengthSquared() < 1e-4) away.set(car.velocity.x, 0, car.velocity.z);
      if (away.lengthSquared() < 1e-6) away.set(0, 0, 1);
      away.normalize();
      const dir = away.scale(Math.sqrt(1 - spec.upFraction ** 2));
      dir.y = spec.upFraction;
      car.onHit(dir.scale(spec.impulse), at, { hp: spec.hp, partGain: spec.partGain, kind: spec.kind }, spec.spin, 1, undefined, spec.roll);
      let minUp = 1;
      let tilt = 0;
      let pitchT = 0;
      let k = 0;
      for (let t = 0; t < 2.5; t += DT, k++) {
        d.advance(DT);
        if (car.up.y < minUp) minUp = car.up.y;
        if (k === 6) {
          tilt = car.up.x; // the car starts at heading 0: world +x = its right, +z = its front
          pitchT = car.up.z;
        } // early: the first lean, before bounces
      }
      return { minUp, tilt, pitchT };
    };
    for (const w of weapons) {
      const spec = specOf(w);
      for (const kmh of speeds) {
        if (w === "mine" && kmh === 0) continue;
        const rows: string[] = [];
        let flips = 0;
        let n = 0;
        if (w === "mine") {
          for (const lat of [-1.2, -0.6, 0, 0.6, 1.2]) {
            for (const fwd of [0, 0.8, 1.6]) {
              const r = trial(spec, kmh, lat, fwd, true);
              n++;
              if (r.minUp < 0.3) flips++;
              rows.push(`lat ${lat} fwd ${fwd}: up ${r.minUp.toFixed(2)}`);
            }
          }
        } else {
          for (let deg = -180; deg < 180; deg += 15) {
            const a = (deg * Math.PI) / 180;
            const r = trial(spec, kmh, Math.sin(a) * hw * 1.2, Math.cos(a) * hl * 1.2, false);
            n++;
            if (r.minUp < 0.3) flips++;
            rows.push(`${String(deg).padStart(4)}:${r.minUp.toFixed(2)}${r.tilt >= 0 ? "R" : "L"}${r.pitchT >= 0 ? "f" : "b"}${process.env.RAW ? `(${r.tilt.toFixed(3)},${r.pitchT.toFixed(3)})` : ""}`);
          }
        }
        console.log(`${cls} ${w} roll ${spec.roll} @ ${kmh} km/h: flipped ${flips}/${n} (${((flips / n) * 100).toFixed(0)}%)`);
        if (process.env.VERBOSE) console.log("  " + rows.join("  "));
      }
    }
    s.dispose();
  }
}
