// AI powerslide scenario: a lone bot laps a map with and without drifting (`BotDriver.driftOff`) and the slides are
// measured from the car: ticks in a drift phase, the peak slip angle, wheels off the road, health. Headless, deterministic.
// Used by the ai: suite (`ai: bots powerslide`) and, for the numbers, scripts/probes/driftLap.ts.
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { TUNING } from "../config/tuning";
import { getMap } from "../maps";
import { RaceSession } from "../race/RaceSession";
import type { BotDifficulty } from "../ai/types";
import { resolveCarSpec } from "../vehicle/CarClass";
import type { CarClassId } from "../vehicle/CarClass";

const DT = TUNING.sim.fixedDt;

interface Ctx {
  engine: NullEngine;
  wasmBinary: ArrayBuffer;
}

export interface SlideRun {
  laps: number[];
  /** Best of laps 2.. (s), -1 when they did not finish. */
  best: number;
  /** Ticks the car spent in a drift phase, ticks the bot's drift button was down, and the slides that began. */
  driftTicks: number;
  pressTicks: number;
  slides: number;
  /** Longest single slide (ticks). */
  longestSlide: number;
  /** Peak |slip angle| (deg) while sliding. */
  peakSlipDeg: number;
  slipCapDeg: number;
  /** Ticks with a wheel off the road, health lost, wrecked. */
  offRoadTicks: number;
  healthLost: number;
  wrecked: boolean;
  /** Recovery states entered besides racing. */
  recoveries: number;
}

/** One lone bot, `laps` laps, with drifting on or off. */
export async function runSlideLaps(
  ctx: Ctx,
  cls: CarClassId,
  map: string,
  difficulty: BotDifficulty,
  laps: number,
  driftOff: boolean,
): Promise<SlideRun> {
  const session = await RaceSession.create({
    engine: ctx.engine,
    map: getMap(map)!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary: ctx.wasmBinary,
    racers: [{ name: `${cls}-${difficulty}`, control: "ai", carClass: cls, ai: { difficulty } }],
  });
  try {
    const d = session.debug;
    const bot = session.botOf(0)!;
    bot.combatOff = true;
    bot.combat.forceRampTake = false;
    bot.driftOff = driftOff;
    d.reset({ laps });
    const car = session.racers[0]!;
    const out: SlideRun = {
      laps: [],
      best: -1,
      driftTicks: 0,
      pressTicks: 0,
      slides: 0,
      longestSlide: 0,
      peakSlipDeg: 0,
      slipCapDeg: resolveCarSpec(cls).driftSlipCap,
      offRoadTicks: 0,
      healthLost: 0,
      wrecked: false,
      recoveries: 0,
    };
    let s = d.snapshot();
    const hp0 = s.player.health;
    let minHp = hp0;
    let lastLap = 0;
    let lapStart = 0;
    let run = 0;
    const cap = 400 * laps;
    while (s.phase !== "finished" && s.raceTime < cap) {
      s = d.advance(DT);
      if (session.appliedInputs[0]!.drift) out.pressTicks++;
      if (car.driftPhase !== 0) {
        out.driftTicks++;
        if (run === 0) out.slides++;
        run++;
        out.longestSlide = Math.max(out.longestSlide, run);
        out.peakSlipDeg = Math.max(out.peakSlipDeg, Math.abs(car.slipAngle) * (180 / Math.PI));
      } else run = 0;
      if (s.player.wheelsOffRoad > 0) out.offRoadTicks++;
      out.wrecked ||= s.player.wrecked;
      minHp = Math.min(minHp, s.player.health);
      if (s.lap !== lastLap) {
        out.laps.push(s.raceTime - lapStart);
        lapStart = s.raceTime;
        lastLap = s.lap;
      }
    }
    out.healthLost = hp0 - minHp;
    out.recoveries = bot.recover.machine.recoveryTicks;
    out.best = out.laps.length >= laps ? Math.min(...out.laps.slice(1, laps)) : -1;
    return out;
  } finally {
    session.dispose();
  }
}
