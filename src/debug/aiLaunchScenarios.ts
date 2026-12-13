// AI launch scenario: 8 bots of one difficulty on a two-wide grid started the way the server starts a race (restartRace
// with the countdown), measured per bot from GO: the first tick the bot's applied throttle is >= FULL_THROTTLE, and the
// time to 30 km/h. The reference is a lone car of the same class on the grid's front slot driven by a scripted full
// throttle input. Headless and deterministic. Used by the ai: suite and scripts/probes/aiLaunch.ts.
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { TUNING } from "../config/tuning";
import { getMap } from "../maps";
import { RaceSession } from "../race/RaceSession";
import type { BotDifficulty } from "../ai/types";
import type { RacerSpec } from "../types";
import type { CarClassId } from "../vehicle/CarClass";

const DT = TUNING.sim.fixedDt;
export const LAUNCH_FULL_THROTTLE = 0.95;
export const LAUNCH_KMH = 30;
/** Seconds after GO that the launch is watched. */
export const LAUNCH_WATCH_S = 5;
const CLASSES: readonly CarClassId[] = ["striker", "bulwark", "wasp", "lance"];

interface Ctx {
  engine: NullEngine;
  wasmBinary: ArrayBuffer;
}

export interface BotLaunch {
  carClass: CarClassId;
  /** No car within 14 m ahead in its lane at GO. */
  clear: boolean;
  /** Seconds from GO to the applied throttle >= LAUNCH_FULL_THROTTLE (Infinity: never in the watch time). */
  fullS: number;
  /** Seconds from GO to LAUNCH_KMH (Infinity: never). */
  kmhS: number;
  /** Health lost in the watch time (a car contact or a crash). */
  healthLost: number;
}

export interface LaunchResult {
  bots: BotLaunch[];
}

async function create(ctx: Ctx, map: string, gridSeed: number, racers: RacerSpec[]): Promise<RaceSession> {
  return RaceSession.create({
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
}

/** Eight bots of one difficulty (classes cycling through the four), measured from GO. */
export async function runLaunch(ctx: Ctx, map: string, diff: BotDifficulty, gridSeed: number): Promise<LaunchResult> {
  const racers: RacerSpec[] = Array.from({ length: 8 }, (_, i) => ({
    name: `Bot ${i}`,
    control: "ai" as const,
    carClass: CLASSES[i % CLASSES.length]!,
    ai: { difficulty: diff },
  }));
  const session = await create(ctx, map, gridSeed, racers);
  try {
    const d = session.debug;
    session.restartRace({ countdown: true });
    while (d.snapshot().phase === "countdown") d.advance(DT);
    let s = d.snapshot();
    const track = session.track;
    const L = track.length;
    const pos = s.racers.map((r) => track.nearest({ x: r.pos[0], y: r.pos[1], z: r.pos[2] } as never));
    const bots: BotLaunch[] = racers.map((r, i) => {
      let clear = true;
      for (let j = 0; j < pos.length; j++) {
        if (j === i) continue;
        let ds = (pos[j]!.progress - pos[i]!.progress) * L;
        ds -= L * Math.round(ds / L);
        if (ds > 0 && ds < 14 && Math.abs(pos[j]!.lateral - pos[i]!.lateral) < 3.5) clear = false;
      }
      return { carClass: r.carClass!, clear, fullS: Infinity, kmhS: Infinity, healthLost: 0 };
    });
    const hp0 = s.racers.map((r) => r.health);
    const t0 = s.raceTime;
    const kmh = LAUNCH_KMH;
    for (let tick = 1; s.raceTime - t0 < LAUNCH_WATCH_S - 1e-9; tick++) {
      s = d.advance(DT);
      const t = tick * DT;
      for (let i = 0; i < bots.length; i++) {
        const b = bots[i]!;
        if (b.fullS === Infinity && session.appliedInputs[i]!.throttle >= LAUNCH_FULL_THROTTLE) b.fullS = t;
        if (b.kmhS === Infinity && s.racers[i]!.speedKmh >= kmh) b.kmhS = t;
        b.healthLost = Math.max(b.healthLost, hp0[i]! - s.racers[i]!.health);
      }
    }
    return { bots };
  } finally {
    session.dispose();
  }
}

/** Seconds from GO to LAUNCH_KMH of a lone car of `carClass` on the front slot driven by a scripted full throttle. */
export async function runLaunchReference(ctx: Ctx, map: string, carClass: CarClassId): Promise<number> {
  const session = await create(ctx, map, 0, [{ name: "Ref", control: "external", carClass }]);
  try {
    const d = session.debug;
    session.restartRace({ countdown: true });
    d.setInput({ throttle: 1, brake: 0, steer: 0 });
    while (d.snapshot().phase === "countdown") d.advance(DT);
    for (let tick = 1; tick * DT < LAUNCH_WATCH_S; tick++) {
      const s = d.advance(DT);
      if (s.racers[0]!.speedKmh >= LAUNCH_KMH) return tick * DT;
    }
    return Infinity;
  } finally {
    session.dispose();
  }
}
