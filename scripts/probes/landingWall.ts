// Probe: looks for "invisible walls" on landing. Every ramp of the menu maps x car class x speed x lateral line x boost is
// flown once; then the last 0.25 s before the touchdown is replayed with the car pitched / rolled / yawed. Reported: a loss
// of horizontal speed in one tick (with the chassis contact that caused it) while no wall was touched.
//   node scripts/run-ts.mjs scripts/probes/landingWall.ts [map,map|all] [class,class|all] [--quick]
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { IPhysicsCollisionEvent } from "@babylonjs/core/Physics/v2/IPhysicsEnginePlugin";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { TUNING } from "../../src/config/tuning";
import { MAPS } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";
import { CAR_CLASSES } from "../../src/vehicle/CarClass";
import type { CarState } from "../../src/vehicle/CarState";

const DT = TUNING.sim.fixedDt;
const LOSS = 1.5; // m/s of horizontal speed in one tick
const deg = Math.PI / 180;

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const trace = args.includes("--trace");
  const quick = args.includes("--quick");
  const pos = args.filter((a) => !a.startsWith("--"));
  const maps = MAPS.filter((m) => m.ramps?.length && (!pos[0] || pos[0] === "all" || pos[0].split(",").includes(m.id)));
  const classes = CAR_CLASSES.filter((c) => !pos[1] || pos[1] === "all" || pos[1].split(",").includes(c));
  const speeds = quick ? [30, 45] : [22, 27, 31, 36, 42, 48, 55, 62];
  const only = args.find((a) => a.startsWith("--v="));
  if (only) speeds.splice(0, 99, Number(only.slice(4)));
  const poses: [number, number, number][] = quick
    ? [[0, 0, 0], [12, 0, 0]]
    : trace ? [[0, 0, 0], [8, 0, 0]] : [[0, 0, 0], [8, 0, 0], [16, 0, 0], [-10, 0, 0], [0, 10, 0], [0, -10, 0], [6, 8, 0], [0, 0, 15], [8, 0, -15]];
    let total = 0;
  const horiz = new Map<string, number>();
  let landings = 0;
  for (const map of maps) {
    const s = await RaceSession.create({
      engine: new NullEngine(), map, graphics: HEADLESS_GRAPHICS, headless: true, wasmBinary, laps: 3, dummies: false,
      racers: classes.map((c) => ({ name: c, control: "external" as const, carClass: c })),
    });
    const d = s.debug;
    const t = s.track;
    // a jump that is only there now and then (Tower Bridge half raised): wait for the moment it comes on
    const cond = map.jumps?.find((j) => j.conditional)?.id;
    const isOn = (): boolean => d.jumps().find((j) => j.id === cond)?.enabled ?? false;
    let contacts: { name: string; n: number[]; p: number[]; imp: number }[] = [];
    s.cars.forEach((c) =>
      c.body.getCollisionObservable().add((e: IPhysicsCollisionEvent) => {
        const other = e.collider === c.body ? e.collidedAgainst : e.collider;
        if (e.normal && e.point) contacts.push({ name: other.transformNode.name, n: e.normal.asArray(), p: e.point.asArray(), imp: e.impulse });
      }),
    );
    const byRamp = new Map<string, { hits: number; runs: number; worst: number; ex: string; ground: number }>();
    for (const [ri, fr] of t.rampFrames.entries()) {
      const spec = fr.spec;
      const lats = quick ? [0] : [0, -(spec.width / 2 - 1.2), spec.width / 2 - 1.2];
      for (const [ci, cls] of classes.entries())
        for (const v of speeds)
          for (const lat of lats)
            for (const boost of v > 50 ? [true] : [false]) {
              d.reset();
              while (d.snapshot().phase !== "racing") d.advance(DT);
              if (cond) {
                while (isOn()) d.advance(DT);
                while (!isOn()) d.advance(DT);
              }
              s.cars.forEach((_, k) => {
                if (k === ci) return;
                const p = t.spotAt((spec.distance + t.length / 2 + 25 * k) % t.length, 0);
                d.teleportCar(k, p.position.x, p.position.z, p.heading, 0);
              });
              const st = t.spotAt(spec.distance - spec.length - 12, spec.lateral + lat);
              d.teleportCar(ci, st.position.x, st.position.z, st.heading, v);
              const hist: CarState[] = [];
              const step = (): ReturnType<typeof d.snapshot>["racers"][number] => {
                const p = d.snapshot().racers[ci]!;
                d.setRacerInput(ci, { throttle: p.forwardSpeed < v ? 1 : 0, steer: 0 });
                contacts = [];
                return d.advance(DT).racers[ci]!;
              };
              let air = 0;
              let td = -1;
              for (let k = 0; k < 6 / DT; k++) {
                const c = d.carState(ci);
                if (boost) { c.vehicle.boostTimeLeft = 1; d.setCarState(ci, c); }
                hist.push(c);
                const q = step();
                if (q.wrecked || q.waterDepth > 0) break;
                if (q.wheelsGrounded === 0) air += DT;
                else { if (air > 0.25) { td = k; break; } air = 0; }
              }
              if (td < 0) continue;
              const from = hist[Math.max(0, td - Math.round(0.25 / DT))]!;
              if (args.includes("--launch")) {
                // the flight itself, to compare two versions: state 0.25 s before the touchdown
                const f = new Vector3(0, 0, 1).applyRotationQuaternion(new Quaternion(...from.rot));
                const up = new Vector3(0, 1, 0).applyRotationQuaternion(new Quaternion(...from.rot));
                console.log(`LAUNCH ${map.id}/${ri} ${cls} v=${v} lat=${lat.toFixed(1)} td ${td} vel ${from.linVel.map((x) => x.toFixed(2)).join(" ")} yaw ${((Math.atan2(f.x, f.z) / deg)).toFixed(1)} up ${up.asArray().map((x) => x.toFixed(2)).join(" ")} y ${from.pos[1].toFixed(2)}`);
                continue;
              }
              for (const [pi, ro, ya] of poses) {
                if (cond && !isOn()) break; // the bridge moved on
                const c: CarState = JSON.parse(JSON.stringify(from));
                const q0 = new Quaternion(...c.rot);
                const q1 = q0.multiply(Quaternion.RotationYawPitchRoll(ya * deg, pi * deg, ro * deg));
                c.rot = [q1.x, q1.y, q1.z, q1.w];
                d.setCarState(ci, c);
                landings++;
                const key = `${map.id} ramp ${ri}`;
                const b = byRamp.get(key) ?? { hits: 0, runs: 0, worst: 0, ex: "", ground: 0 };
                byRamp.set(key, b);
                b.runs++;
                let hit = false;
                for (let k = 0; k < 1.2 / DT; k++) {
                  const v0state = d.carState(ci);
                  const v0 = v0state.linVel;
                  step();
                  const s1 = d.carState(ci);
                  if (trace && k < 0.45 / DT) {
                    const sp = s.cars[ci]!.spec;
                    const m = Quaternion.Identity().set(...v0state.rot);
                    let low = 9;
                    for (const x of [-1, 1]) for (const z of [-1, 1]) {
                      const w = new Vector3((x * sp.width) / 2, sp.chassisCenterY - sp.height / 2, (z * sp.length) / 2).applyRotationQuaternion(m);
                      const px = v0state.pos[0] + w.x, pz = v0state.pos[2] + w.z;
                      low = Math.min(low, v0state.pos[1] + w.y - t.heightAt(px, pz));
                    }
                    console.log(`  ${k} low corner ${low.toFixed(3)} vy ${v0[1].toFixed(2)} vh ${Math.hypot(v0[0], v0[2]).toFixed(1)} -> ${Math.hypot(s1.linVel[0], s1.linVel[2]).toFixed(1)} wheels ${d.snapshot().racers[ci]!.wheelsGrounded} | ${contacts.map((x) => `${x.name} ${x.n.map((y) => y.toFixed(2))} ${x.imp.toFixed(0)}`).join("; ")}`);
                  }
                  const h0 = Math.hypot(v0[0], v0[2]);
                  if (h0 < 5) break;
                  const loss = h0 - (s1.linVel[0] * v0[0] + s1.linVel[2] * v0[2]) / h0;
                  if (loss < LOSS) continue;
                  const names = [...new Set(contacts.map((x) => x.name))];
                  if (names.some((x) => /obstacle|wall|bound|barrier|tunnel/i.test(x))) break; // something visible, or off the road
                  const n = t.nearest({ x: s1.pos[0], y: s1.pos[1], z: s1.pos[2] } as never);
                  const wall = contacts.filter((x) => Math.abs(x.n[1]!) < 0.5 && x.imp > 100);
                  const kind = wall.length ? `ghost edge on ${[...new Set(wall.map((x) => x.name.replace(/[\d_]+$/, "")))].join("+")}` : contacts.length ? "other contact" : "no contact";
                  if (Math.abs(n.lateral) > t.halfWidthAt(Math.floor(n.progress * t.waypoints.length) % t.waypoints.length)) break; // off the road: banks and slopes are visible
                  if (args.includes("--list") && !hit) console.log(`${kind} | ${cls} v=${v} lat=${lat.toFixed(1)} pose=${[pi, ro, ya]} t+${(k * DT).toFixed(2)} ${h0.toFixed(1)} loss ${loss.toFixed(1)} dvy ${(s1.linVel[1] - v0[1]).toFixed(1)} at ${(n.progress * t.length).toFixed(1)}/${n.lateral.toFixed(1)} hw ${t.halfWidthAt(Math.floor(n.progress * t.waypoints.length) % t.waypoints.length).toFixed(1)} wheels ${d.snapshot().racers[ci]!.wheelsGrounded} low ${s1.pos[1].toFixed(2)} road ${t.heightAt(s1.pos[0], s1.pos[2]).toFixed(2)} | ${names.join(",")}`);
                  if (!hit) { hit = true; b.hits++; total++; horiz.set(kind, (horiz.get(kind) ?? 0) + 1); }
                  if (loss > b.worst) {
                    b.worst = loss;
                    b.ex = `${cls} v=${v} lat=${lat.toFixed(1)} boost=${boost} pose=${[pi, ro, ya]} t+${(k * DT).toFixed(2)}s speed ${h0.toFixed(1)} loss ${loss.toFixed(1)} dvy ${(s1.linVel[1] - v0[1]).toFixed(1)} at ${(n.progress * t.length).toFixed(1)} m lat ${n.lateral.toFixed(1)} | ` +
                      contacts.slice(0, 5).map((x) => `${x.name} n=${x.n.map((y) => y.toFixed(2))} imp=${x.imp.toFixed(0)}`).join("; ");
                  }
                }
              }
              d.setRacerInput(ci, null);
            }
    }
    for (const [k, b] of byRamp) console.log(`${k}: ${b.hits}/${b.runs} landings lose >= ${LOSS} m/s in a tick; worst: ${b.ex}`);
    s.dispose();
  }
  for (const [k, n] of horiz) console.log(`  first hit: ${k}: ${n}`);
  console.log(`TOTAL ${total} of ${landings}`);
}
