// Pack race damage log: every non-weapon health loss and wreck, with lap distance.
//   node scripts/run-ts.mjs scripts/probes/aiPackDamage.ts <map> [seed] [items 1|0] [laps]
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { getMap } from "../../src/maps";
import { RaceSession } from "../../src/race/RaceSession";
import { packSpecs } from "../../src/debug/aiScenarios";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const [map = "skyline-loop", seed = "4242", items = "1", lapsArg = "3"] = args;
  const s = await RaceSession.create({
    engine: new NullEngine(),
    map: getMap(map)!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary,
    racers: packSpecs(),
    gridSeed: Number(seed),
  });
  if (items === "0") for (let i = 0; i < s.racers.length; i++) s.botOf(i)!.combatOff = true;
  const d = s.debug;
  const laps = Number(lapsArg);
  d.reset({ laps });
  const N = s.racers.length;
  const L = s.track.length;
  const prevH = s.racers.map((r) => r.health);
  const prevW = s.racers.map(() => false);
  const hitCount = s.racers.map((r) => r.hitCount);
  const lastHit = s.racers.map(() => -1e9);
  let lap1Contact = 0;
  let spiralLoss = 0; // non-weapon HP lost in the spiral entry window (lap distance 1200-1480), all laps
  let lap1Loss = 0; // non-weapon HP lost anywhere on lap 1
  const byLap1: string[] = [];
  let snap = d.snapshot();
  while (snap.phase !== "finished" && snap.raceTime < 400 && !snap.racers.every((r) => r.finished)) {
    // TRACEI=i,t0,t1: one racer at every tick (position, height, heading, velocity)
    if (process.env.TRACEI) {
      const [ti, a, b] = process.env.TRACEI.split(",").map(Number) as [number, number, number];
      if (snap.raceTime >= a! - 0.2 && snap.raceTime <= b!) {
        for (let k = 0; k < 6; k++) {
          snap = d.advance(1 / 60);
          const r = s.racers[ti!]!;
          const nr = s.track.nearest(r.position);
          const v = (r as unknown as { body: { getLinearVelocity(): { x: number; y: number; z: number } } }).body.getLinearVelocity();
          console.log(
            `I ${snap.raceTime.toFixed(3)} d ${(nr.progress * L).toFixed(1)} lat ${nr.lateral.toFixed(2)} y ${r.position.y.toFixed(2)} road ${nr.height.toFixed(2)} hdg ${r.heading.toFixed(3)} road ${nr.heading.toFixed(3)} v ${v.x.toFixed(1)},${v.y.toFixed(1)},${v.z.toFixed(1)} hp ${r.health.toFixed(1)}`,
          );
        }
        continue;
      }
    }
    snap = d.advance(0.1);
    // TRACE=t0,t1: every racer's lap distance, lateral offset (- = left), speed, steer and health each 0.1 s
    if (process.env.TRACE) {
      const [t0, t1] = process.env.TRACE.split(",").map(Number) as [number, number];
      if (snap.raceTime >= t0! && snap.raceTime <= t1!)
        console.log(
          `T ${snap.raceTime.toFixed(1)} ` +
            s.racers
              .map((r, i) => {
                const nr = s.track.nearest(r.position);
                return `${i}:${(nr.progress * L).toFixed(0)}/${nr.lateral.toFixed(1)}/${r.speedKmh.toFixed(0)}/line${(snap.racers[i]!.ai?.targetOffset ?? 0).toFixed(1)}=${s.botOf(i)!.control.lineOffset.toFixed(1)}+${s.botOf(i)!.human.mods.offsetM.toFixed(1)}+${s.botOf(i)!.tactic.offset.toFixed(1)}/v*${((snap.racers[i]!.ai?.targetSpeed ?? 0) * 3.6).toFixed(0)}${r.wheelsOffRoad > 0 ? "o" : ""}`;
              })
              .join(" "),
        );
    }
    for (let i = 0; i < N; i++) {
      const r = s.racers[i]!;
      if (r.hitCount > hitCount[i]!) lastHit[i] = snap.raceTime;
      hitCount[i] = r.hitCount;
      const loss = prevH[i]! - r.health;
      let nearest = Infinity;
      for (let j = 0; j < N; j++)
        if (j !== i) nearest = Math.min(nearest, Math.hypot(snap.racers[j]!.pos[0] - snap.racers[i]!.pos[0], snap.racers[j]!.pos[2] - snap.racers[i]!.pos[2]));
      const near = s.track.nearest(r.position);
      const dist = near.progress * L;
      const byWeapon = snap.raceTime - lastHit[i]! < 2;
      if (loss > 1e-6 && !byWeapon) {
        const lap = snap.racers[i]!.lap + 1;
        const tag = nearest < 6.5 ? "CONTACT" : "solo";
        console.log(
          `t ${snap.raceTime.toFixed(1)} r${i} lap ${lap} d ${dist.toFixed(0)} lat ${near.lateral.toFixed(1)} loss ${loss.toFixed(1)} hp ${r.health.toFixed(0)} near ${nearest.toFixed(1)} ${r.speedKmh.toFixed(0)}kmh ${tag}`,
        );
        if (dist >= 1200 && dist <= 1480) spiralLoss += loss;
        if (lap === 1) lap1Loss += loss;
        if (lap === 1 && tag === "CONTACT") {
          lap1Contact += loss;
          byLap1.push(dist.toFixed(0));
        }
      }
      if (r.wrecked && !prevW[i]) {
        console.log(
          `WRECK t ${snap.raceTime.toFixed(1)} r${i} lap ${snap.racers[i]!.lap + 1} d ${dist.toFixed(0)} lat ${near.lateral.toFixed(1)} near ${nearest.toFixed(1)} ${r.speedKmh.toFixed(0)}kmh sinceHit ${(snap.raceTime - lastHit[i]!).toFixed(1)} wheelsOff ${r.wheelsOffRoad}`,
        );
      }
      prevH[i] = r.health;
      prevW[i] = r.wrecked;
    }
  }
  console.log(
    `SUMMARY lap1 contact HP ${lap1Contact.toFixed(1)} at [${byLap1.join(",")}]; lap1 non-weapon HP ${lap1Loss.toFixed(0)}; spiral-window HP (all laps) ${spiralLoss.toFixed(0)}`,
  );
  s.dispose();
}
