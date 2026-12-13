// Powerslide lap probe: node scripts/run-ts.mjs scripts/probes/driftLap.ts <class> <map> <difficulty> [laps=3] [seed=0]
// Env: DRIFTOFF=1 (grip only), TRACE=1 (a line per tick while a slide runs or the car is in a drift phase), GAIN=1.3, OVR='{...}' (difficulty row),
// DRV='{...}' (TUNING.ai.drift fields). Prints each lap time and every slide (start / end, speed in / out, peak slip, lateral error).
import "../../src/babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../../src/app/GraphicsConfig";
import { getMap } from "../../src/maps";
import { TUNING } from "../../src/config/tuning";
import { RaceSession } from "../../src/race/RaceSession";

export default async function ({ wasmBinary, args }: { wasmBinary: ArrayBuffer; args: string[] }): Promise<void> {
  const [cls = "striker", map = "skyline-loop", diff = "expert", lapsS = "3", seedS = "0"] = args;
  if (process.env.OVR) Object.assign(TUNING.ai.difficulty[diff as "expert"], JSON.parse(process.env.OVR));
  if (process.env.DRV) Object.assign(TUNING.ai.drift, JSON.parse(process.env.DRV));
  if (process.env.CTL) Object.assign(TUNING.ai.control, JSON.parse(process.env.CTL));
  const s = await RaceSession.create({
    engine: new NullEngine(),
    map: getMap(map)!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary,
    racers: [{ name: "b", control: "ai", carClass: cls as never, ai: { difficulty: diff as never } }],
  });
  const d = s.debug;
  const laps = Number(lapsS);
  d.reset({ laps });
  const bot = s.botOf(0)!;
  bot.combatOff = !process.env.COMBAT;
  bot.combat.forceRampTake = false;
  if (process.env.DRIFTOFF) bot.driftOff = true;
  if (Number(seedS) !== 0) bot.setSeed(TUNING.sim.rngSeed + Number(seedS) * 7919);
  const trace = !!process.env.TRACE;
  let lastLap = 0;
  let lapStart = 0;
  let sn = d.snapshot();
  let prevPhase = 0;
  let slideStart = 0;
  let vIn = 0;
  let peak = 0;
  let maxLat = 0;
  let maxOver = -99;
  let hpIn = 100;
  let hp0 = sn.player.health;
  const car = s.racers[0]!;
  const dm = bot.control.drift;
  let lastHp = 1e9;
  let prevRec = "racing";
  while (sn.phase !== "finished" && sn.raceTime < 400) {
    sn = d.advance(1 / 60);
    const rst = String((bot.recover.machine as unknown as { state: string }).state);
    if (rst !== prevRec) console.log(`  RECOVERY ${prevRec} -> ${rst} t ${sn.raceTime.toFixed(2)} m ${(sn.progress * s.track.length).toFixed(0)} v ${sn.player.speedKmh.toFixed(0)} off ${sn.offCentre.toFixed(1)} hp ${sn.player.health.toFixed(0)}`);
    prevRec = rst;
    if (sn.player.health < lastHp - 0.01) console.log(`  HP ${lastHp.toFixed(1)} -> ${sn.player.health.toFixed(1)} t ${sn.raceTime.toFixed(2)} m ${(sn.progress * s.track.length).toFixed(0)} v ${sn.player.speedKmh.toFixed(0)} off ${sn.offCentre.toFixed(1)} ph ${car.driftPhase} dm ${bot.mem.drift.state}`);
    lastHp = sn.player.health;
    const ph = car.driftPhase;
    const inp = s.appliedInputs[0]!;
    if (ph !== 0 && prevPhase === 0) {
      slideStart = sn.raceTime;
      vIn = sn.player.speedKmh;
      peak = 0;
      maxLat = 0;
      maxOver = -99;
      hpIn = sn.player.health;
    }
    if (ph !== 0) {
      peak = Math.max(peak, Math.abs(car.slipAngle) * 57.3);
      maxLat = Math.max(maxLat, Math.abs(sn.offCentre));
      maxOver = Math.max(maxOver, Math.abs(sn.offCentre) - s.track.halfWidthAt(Math.min(s.track.waypoints.length - 1, Math.max(0, Math.round(sn.progress * s.track.waypoints.length)))));
    }
    if (ph === 0 && prevPhase !== 0) {
      console.log(
        `  slide lap ${sn.lap} prog ${(sn.progress * s.track.length).toFixed(0)}m t ${slideStart.toFixed(2)}..${sn.raceTime.toFixed(2)} (${(sn.raceTime - slideStart).toFixed(2)} s) v ${vIn.toFixed(0)} -> ${sn.player.speedKmh.toFixed(0)} peakSlip ${peak.toFixed(0)} maxOff ${maxLat.toFixed(1)} over ${maxOver.toFixed(1)} dhp ${(hpIn - sn.player.health).toFixed(0)} wo ${sn.player.wheelsOffRoad} hp ${sn.player.health.toFixed(0)}`,
      );
    }
    prevPhase = ph;
    if (trace && (ph !== 0 || dm.state !== 0)) {
      console.log(
        `    t ${sn.raceTime.toFixed(2)} m ${(sn.progress * s.track.length).toFixed(0)} v ${sn.player.speedKmh.toFixed(0)} ph ${ph} st ${dm.state} slip ${(car.slipAngle * 57.3).toFixed(0)} e ${(dm.e * 57.3).toFixed(0)} off ${sn.offCentre.toFixed(1)} line ${sn.racers[0]!.ai!.targetOffset.toFixed(1)} in st ${inp.steer.toFixed(2)} dr ${inp.drift ? 1 : 0} thr ${inp.throttle.toFixed(2)} brk ${inp.brake.toFixed(2)} yaw ${car.yawRate.toFixed(2)}`,
      );
    }
    if (sn.lap !== lastLap) {
      console.log(`lap ${lastLap} ${(sn.raceTime - lapStart).toFixed(2)} s  slides so far ${dm.slides} hp ${sn.player.health.toFixed(0)}/${hp0.toFixed(0)} off ${sn.player.wheelsOffRoad}`);
      lapStart = sn.raceTime;
      lastLap = sn.lap;
    }
  }
  console.log(`done t ${sn.raceTime.toFixed(2)} slides ${dm.slides} hp ${sn.player.health.toFixed(0)} wrecked ${sn.player.wrecked}`);
  s.dispose();
}
