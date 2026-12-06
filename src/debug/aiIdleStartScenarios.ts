// AI idle-start scenario: one parked "external" racer (a human who never touches the controls) and three hard bots on a
// two-wide grid. Whatever the grid order, a bot that starts behind or beside the parked car must pull out and get going:
// every bot has to be above MIN_KMH at SECONDS after GO, with no car contact and no wreck. Started the way the server
// starts a race (restartRace with the countdown), so the bots have also thought through the 3-2-1 hold. Headless and
// deterministic (fixed ticks, seeded bots, no clock). Used by the ai: suite.
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { TUNING } from "../config/tuning";
import { getMap } from "../maps";
import { RaceSession } from "../race/RaceSession";
import type { RacerSpec } from "../types";
import type { CarClassId } from "../vehicle/CarClass";

const DT = TUNING.sim.fixedDt;
/** Seconds after GO at which the bots are judged, and the speed they must have. */
export const IDLE_START_SECONDS = 8;
export const IDLE_START_MIN_KMH = 40;
/** The bot classes (the parked car is a striker): different lengths and widths on the grid. */
const BOT_CLASSES: readonly CarClassId[] = ["bulwark", "wasp", "lance"];

interface Ctx {
  engine: NullEngine;
  wasmBinary: ArrayBuffer;
}

export interface IdleStartResult {
  map: string;
  gridSeed: number;
  /** Speed (km/h) of each bot at the end, and the slowest of them. */
  speeds: number[];
  slowest: number;
  /** Health lost by any racer (a car contact or a crash), and wrecks. */
  healthLost: number;
  wrecks: number;
  /** The parked car's drift from its grid spot (m): it must not be pushed. */
  parkedMoved: number;
}

export async function runIdleStart(ctx: Ctx, map: string, gridSeed: number): Promise<IdleStartResult> {
  const racers: RacerSpec[] = [
    { name: "Host", control: "external" },
    ...BOT_CLASSES.map((c, i) => ({
      name: `Bot ${i}`,
      control: "ai" as const,
      carClass: c,
      ai: { difficulty: "hard" as const },
    })),
  ];
  const session = await RaceSession.create({
    engine: ctx.engine,
    map: getMap(map)!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary: ctx.wasmBinary,
    racers,
    dummies: false,
    laps: 2,
    gridSeed,
  });
  try {
    const d = session.debug;
    session.restartRace({ countdown: true });
    while (d.snapshot().phase === "countdown") d.advance(DT);
    let s = d.snapshot();
    const t0 = s.raceTime;
    const p0 = s.racers[0]!.pos;
    const hp0 = s.racers.map((r) => r.health);
    const hits0 = s.racers.map((r) => r.hitCount);
    let lost = 0;
    let wrecks = 0;
    while (s.raceTime - t0 < IDLE_START_SECONDS - 1e-9) {
      s = d.advance(6 * DT);
      for (let i = 0; i < s.racers.length; i++) {
        // health lost to a weapon (a bot with a box item shooting the parked car) is not a contact or a crash
        if (s.racers[i]!.hitCount === hits0[i]!) lost = Math.max(lost, hp0[i]! - s.racers[i]!.health);
        if (s.racers[i]!.wrecked) wrecks++;
      }
    }
    const speeds = s.racers.slice(1).map((r) => r.speedKmh);
    return {
      map,
      gridSeed,
      speeds,
      slowest: Math.min(...speeds),
      healthLost: lost,
      wrecks,
      parkedMoved: Math.hypot(s.racers[0]!.pos[0] - p0[0], s.racers[0]!.pos[2] - p0[2]),
    };
  } finally {
    session.dispose();
  }
}
