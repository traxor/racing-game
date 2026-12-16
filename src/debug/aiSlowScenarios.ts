// `ai: passes a slow car` (v32 WP5): a car drives 60 km/h on the racing line, a bot comes up behind it at 20 m/s. The bot must
// get 10 m clear of it without touching. Spots are lap distances where the road has room: the straights of Pinewood Ridge and
// Skyline Loop, and Skyline 357 m, the slalom whose racing line swings 10 m across the road (the bot used to hold the inside of
// the next corner against that swing and followed for 12 s hard / 21 s medium: Tactics `swingSideM`). Measured with
// scripts/probes/aiBlocked.ts `slow`. Headless and deterministic.
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { racingLine } from "../ai/RacingLine";
import type { BotDifficulty } from "../ai/types";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { TUNING } from "../config/tuning";
import { getMap } from "../maps";
import { RaceSession } from "../race/RaceSession";

const DT = TUNING.sim.fixedDt;
/** The bot starts this far behind the slow car (m) at 20 m/s; the run ends when it is this far ahead (m) or after the cap (s). */
const BEHIND_M = 60;
const CLEAR_M = 10;
const CAP_S = 30;
const SLOW_KMH = 60;

interface Ctx {
  engine: NullEngine;
  wasmBinary: ArrayBuffer;
}

export interface SlowSpot {
  map: string;
  /** Where the bot starts (lap distance, m). */
  arc: number;
  /** Seconds from the start to 10 m clear of the slow car, at most. */
  limitS: number;
}

export const SLOW_SPOTS: SlowSpot[] = [
  { map: "pinewood-ridge", arc: 389, limitS: 8 },
  { map: "pinewood-ridge", arc: 907, limitS: 8 },
  { map: "skyline-loop", arc: 1071, limitS: 8 },
  { map: "skyline-loop", arc: 1547, limitS: 8 },
  { map: "skyline-loop", arc: 357, limitS: 10 },
];
export const SLOW_DIFFICULTIES: BotDifficulty[] = ["hard", "medium"];

export interface SlowRun {
  passedS: number;
  touched: boolean;
}

const wrap = (d: number, L: number): number => ((d % L) + L) % L;
const wrapHalf = (d: number, L: number): number => wrap(d + L / 2, L) - L / 2;

export async function slowSession(ctx: Ctx, map: string, difficulty: BotDifficulty): Promise<RaceSession> {
  return RaceSession.create({
    engine: ctx.engine,
    map: getMap(map)!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary: ctx.wasmBinary,
    racers: [
      { name: "bot", control: "ai", carClass: "striker", ai: { difficulty } },
      { name: "slow", control: "autopilot", carClass: "striker", autopilotSpeedKmh: SLOW_KMH },
    ],
    gridSeed: 1,
    dummies: false,
    laps: 3,
  });
}

/** One run on a session of `slowSession`; passedS is the cap when the bot never got clear. */
export function runSlow(s: RaceSession, spot: SlowSpot): SlowRun {
  const track = s.track;
  const L = track.length;
  const d = s.debug;
  d.reset({ laps: 3 });
  (s.botOf(0) as unknown as { combatOff?: boolean }).combatOff = true;
  const line = racingLine(track);
  const h = L / line.n;
  const lineAt = (arc: number): number => line.offset[Math.round(wrap(arc, L) / h) % line.n]!;
  const put = (i: number, arc: number, speed: number): void => {
    const sp = track.spotAt(wrap(arc, L), lineAt(arc), 0);
    d.teleportCar(i, sp.position.x, sp.position.z, sp.heading, speed);
  };
  put(1, spot.arc + BEHIND_M, SLOW_KMH / 3.6);
  put(0, spot.arc, 20);
  let sn = d.snapshot();
  const t0 = sn.tick;
  const hp0 = sn.racers[0]!.health;
  const arcOf = (r: { pos: ArrayLike<number> }): number =>
    track.nearest({ x: r.pos[0], y: r.pos[1], z: r.pos[2] } as never).progress * L;
  let passedS = CAP_S;
  for (let k = 0; k < Math.round(CAP_S / DT); k++) {
    sn = d.advance(DT);
    if (wrapHalf(arcOf(sn.racers[0]!) - arcOf(sn.racers[1]!), L) >= CLEAR_M) {
      passedS = (sn.tick - t0) * DT;
      break;
    }
  }
  return { passedS, touched: hp0 - sn.racers[0]!.health > 0.5 };
}
