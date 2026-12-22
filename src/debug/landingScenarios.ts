// Landing scenarios ("landing: ..."): no invisible wall where a jump comes down on a smooth road (RaycastVehicle.guardGround).
// Headless only (npm run sim -- landing). Every ramp of every menu map is flown at speeds that clear it, on three lines; the last
// quarter second before the touchdown is then played with the car level, nose down and rolled, and no tick may take a chunk out of
// the car's speed. Before the ground guard a body that came down hard was stopped dead by the seam of a road triangle ahead of it
// (up to 60 m/s in one tick). The wide sweep (all classes, more speeds and poses) is scripts/probes/landingWall.ts.
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Quaternion } from "@babylonjs/core/Maths/math.vector";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { TUNING } from "../config/tuning";
import { MAPS } from "../maps";
import type { MapDefinition } from "../maps/types";
import { RaceSession } from "../race/RaceSession";
import type { CarClassId } from "../vehicle/CarClass";
import type { CarState } from "../vehicle/CarState";
import type { Check, ScenarioResult } from "./scenarios";

const DT = TUNING.sim.fixedDt;
const DEG = Math.PI / 180;
/** The reference car, the heaviest and the lightest. */
const CLASSES: readonly CarClassId[] = ["striker", "bulwark", "wasp"];
/** Take-off speeds, m/s: the slowest that clears every gap with room, a fast car, a boosting one. */
const SPEEDS = [38, 48, 62];
/** Nose-down and roll angles the car is given a quarter second before it touches down, degrees. */
const POSES: readonly [number, number][] = [
  [0, 0],
  [8, 0],
  [16, 0],
  [6, 8],
];
const BEFORE_S = 0.25;
const AFTER_S = 0.8;
/** The most speed one tick may take, m/s: hard tyre scrub on a crooked landing stays under it, a wall does not. */
const MAX_LOSS = 5;

const landingMaps = (): MapDefinition[] => MAPS.filter((m) => (m.ramps?.length ?? 0) > 0);
const nameOf = (m: MapDefinition): string => `landing: ${m.id}, no invisible wall on the road after a jump`;

export async function runLandingScenarios(
  ctx: { engine: NullEngine; wasmBinary: ArrayBuffer },
  filter?: string,
  verbose = false,
): Promise<ScenarioResult[]> {
  const out: ScenarioResult[] = [];
  for (const map of landingMaps()) {
    const name = nameOf(map);
    if (filter && !name.toLowerCase().includes(filter.toLowerCase())) continue;
    const session = await RaceSession.create({
      engine: ctx.engine,
      map,
      graphics: HEADLESS_GRAPHICS,
      headless: true,
      wasmBinary: ctx.wasmBinary,
      dummies: false,
      racers: CLASSES.map((c) => ({ name: c, control: "external" as const, carClass: c })),
    });
    try {
      const { landings, worst, where } = flyMap(session, map);
      if (verbose) console.log(`  ${map.id}: ${landings} landings, worst tick -${worst.toFixed(2)} m/s ${where}`);
      const checks: Check[] = [
        { name: "landings on the road measured", ok: landings >= 40, value: String(landings), expect: ">= 40" },
        {
          name: "most speed lost in one tick after a touchdown (m/s)",
          ok: worst <= MAX_LOSS,
          value: `${worst.toFixed(2)} ${where}`,
          expect: `<= ${MAX_LOSS}`,
        },
      ];
      out.push({ name, ok: checks.every((c) => c.ok), checks });
    } finally {
      session.dispose();
    }
  }
  return out;
}

function flyMap(session: RaceSession, map: MapDefinition): { landings: number; worst: number; where: string } {
  const d = session.debug;
  const track = session.track;
  // a jump that is only there now and then (Tower Bridge half raised)
  const conditional = map.jumps?.find((j) => j.conditional)?.id;
  const jumpOn = (): boolean => d.jumps().find((j) => j.id === conditional)?.enabled ?? false;
  let landings = 0;
  let worst = 0;
  let where = "";
  for (const { spec } of track.rampFrames) {
    const edge = spec.width / 2 - 1.2;
    CLASSES.forEach((cls, car) => {
      for (const v of SPEEDS) {
        for (const lateral of [0, -edge, edge]) {
          d.reset();
          while (d.snapshot().phase !== "racing") d.advance(DT);
          if (conditional) {
            while (jumpOn()) d.advance(DT);
            while (!jumpOn()) d.advance(DT);
          }
          CLASSES.forEach((_, k) => {
            if (k === car) return;
            const p = track.spotAt((spec.distance + track.length / 2 + 25 * k) % track.length, 0);
            d.teleportCar(k, p.position.x, p.position.z, p.heading, 0);
          });
          const start = track.spotAt(spec.distance - spec.length - 12, spec.lateral + lateral);
          d.teleportCar(car, start.position.x, start.position.z, start.heading, v);
          const step = () => {
            const p = d.snapshot().racers[car]!;
            d.setRacerInput(car, { throttle: p.forwardSpeed < v ? 1 : 0 });
            return d.advance(DT).racers[car]!;
          };
          // the flight, up to the first touchdown
          const flight: CarState[] = [];
          let air = 0;
          let down = false;
          for (let t = 0; t < 5 && !down; t += DT) {
            const s = d.carState(car);
            if (v > 50) {
              s.vehicle.boostTimeLeft = 1;
              d.setCarState(car, s);
            }
            flight.push(s);
            const p = step();
            if (p.wrecked || p.waterDepth > 0) break;
            if (p.wheelsGrounded === 0) air += DT;
            else if (air > BEFORE_S) down = true;
            else air = 0;
          }
          const from = down ? flight[flight.length - 1 - Math.round(BEFORE_S / DT)] : undefined;
          if (!from) continue;
          for (const [pitch, roll] of POSES) {
            const q = new Quaternion(...from.rot).multiply(Quaternion.RotationYawPitchRoll(0, pitch * DEG, roll * DEG));
            d.setCarState(car, { ...from, rot: [q.x, q.y, q.z, q.w] });
            let counted = false;
            for (let t = 0; t < AFTER_S; t += DT) {
              const a = d.carState(car).linVel;
              const p = step();
              const s = d.carState(car);
              const n = track.nearest({ x: s.pos[0], y: s.pos[1], z: s.pos[2] } as never);
              // off the road (a bank, a barrier) something visible may stop the car: only the middle of the road counts
              const half = track.halfWidthAt(Math.floor(n.progress * track.waypoints.length) % track.waypoints.length);
              if (Math.abs(n.lateral) > half - 1.5 || p.wrecked) break;
              const h = Math.hypot(a[0], a[2]);
              if (h < 5) break;
              if (p.wheelsGrounded > 0 && !counted) {
                counted = true;
                landings++;
              }
              const loss = h - (s.linVel[0] * a[0] + s.linVel[2] * a[2]) / h;
              if (loss > worst) {
                worst = loss;
                where = `(${cls} at ${(h * 3.6).toFixed(0)} km/h, nose down ${pitch} roll ${roll} deg, lap ${(n.progress * track.length).toFixed(0)} m)`;
              }
            }
          }
          d.setRacerInput(car, null);
        }
      }
    });
  }
  return { landings, worst, where };
}
