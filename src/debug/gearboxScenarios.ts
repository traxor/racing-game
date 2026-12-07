// Gearbox scenarios ("gearbox: ..."): a real car driven by the autopilot on the test oval shifts up through the gears in
// order, the gearbox never changes the driving (covered by the lap / balance suites staying identical), and its state
// survives a getState / setState round trip. Headless only (npm run sim, filter "gearbox").
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { TUNING } from "../config/tuning";
import { getMap } from "../maps";
import { RaceSession } from "../race/RaceSession";
import { CAR_CLASSES } from "../vehicle/CarClass";
import type { Check, ScenarioResult } from "./scenarios";

const DT = TUNING.sim.fixedDt;

interface Ctx {
  engine: NullEngine;
  wasmBinary: ArrayBuffer;
}

export async function runGearboxScenarios(ctx: Ctx, filter?: string): Promise<ScenarioResult[]> {
  const results: ScenarioResult[] = [];
  for (const id of CAR_CLASSES) {
    const name = `gearbox: ${id} autopilot lap shifts up in order and the state round-trips`;
    if (filter && !name.toLowerCase().includes(filter.toLowerCase())) continue;
    const session = await RaceSession.create({
      engine: ctx.engine,
      map: getMap("test-oval")!,
      graphics: HEADLESS_GRAPHICS,
      headless: true,
      wasmBinary: ctx.wasmBinary,
      racers: [{ name: "a", control: "autopilot", carClass: id, autopilotSpeedKmh: 400 }],
      dummies: false,
    });
    const checks: Check[] = [];
    const ok = (n: string, c: boolean, value = String(c), expect = "true"): void => {
      checks.push({ name: n, ok: c, value, expect });
    };
    let error: string | undefined;
    try {
      const d = session.debug;
      d.reset();
      const car = session.racers[0]!;
      ok("starts in neutral on the grid", car.gear === 0, String(car.gear), "0");
      const gears: number[] = [];
      let maxRpm = 0;
      let finite = true;
      for (let t = 0; t < 20; t += DT) {
        d.advance(DT);
        if (gears[gears.length - 1] !== car.gear) gears.push(car.gear);
        maxRpm = Math.max(maxRpm, car.rpm);
        if (!Number.isFinite(car.rpm)) finite = false;
      }
      const top = Math.max(...gears);
      ok(`reaches at least gear 4 (${gears.join(">")})`, top >= 4, String(top), ">= 4");
      const ups = gears.filter((g) => g >= 1);
      let inOrder = true;
      for (let i = 1; i < ups.length && ups[i]! > ups[i - 1]!; i++) if (ups[i] !== ups[i - 1]! + 1) inOrder = false;
      ok("upshifts step one gear at a time from 1st", ups[0] === 1 && inOrder);
      ok("rpm finite and under the limiter", finite && maxRpm <= car.gearboxSpec.limiterRpm + 1e-6, maxRpm.toFixed(0));
      ok("shiftSeq counts the shifts", car.shiftSeq >= top - 1, String(car.shiftSeq), `>= ${top - 1}`);
      // state round trip
      const st = d.carState(0);
      ok("getState carries the gearbox", st.gearbox !== undefined && st.gearbox.gear === car.gear);
      const gear = car.gear;
      const rpm = car.rpm;
      const seq = car.shiftSeq;
      d.advance(2);
      d.setCarState(0, st);
      ok("setState restores gear, rpm and shiftSeq", car.gear === gear && car.rpm === rpm && car.shiftSeq === seq);
    } catch (e) {
      error = e instanceof Error ? `${e.message}\n${e.stack ?? ""}` : String(e);
    }
    session.dispose();
    results.push({ name, ok: !error && checks.length > 0 && checks.every((c) => c.ok), checks, error });
  }
  return results;
}
