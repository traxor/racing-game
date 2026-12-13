// AI racecraft scenarios (v25 WP3): a bot of one difficulty behind a slower one, both put on the road at a speed a few hundred
// metres before a corner, and how far it takes to get past. Two setups (`runPass`): a long approach (the pass is made on the
// straight, or on the inside at the corner) and a short one (the bot is on the inside when the braking zone starts: the late
// braking pass). Headless and deterministic (fixed ticks, seeded bots, no clock). Used by the ai: suite.
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { cornersOf } from "../ai/HumanModel";
import { racingLine } from "../ai/RacingLine";
import type { BotDifficulty } from "../ai/types";
import { TUNING } from "../config/tuning";
import { getMap } from "../maps";
import { RaceSession } from "../race/RaceSession";
import { inArcRange } from "../track/arcRanges";
import type { TrackLayout } from "../track/TrackLayout";

const DT = TUNING.sim.fixedDt;
/** Corners (turning, degrees) a pass setup may end at: a clear braking zone. */
const MIN_TURN_DEG = 45;
/** The cornering limit (m/s^2) of an autopilot lead: about 80% of the Striker's grip, so it is slow in the corners as well. */
const LEAD_LATERAL_ACCEL = 18;
/** The straight before the corner the setup needs (m of the line with |kappa| below STRAIGHT_KAPPA). */
const STRAIGHT_KAPPA = 0.004;

interface Ctx {
  engine: NullEngine;
  wasmBinary: ArrayBuffer;
}

/** A place to start a pass: `arc` (m along the lap) of the passer, `corner` = the corner it runs into. */
export interface PassSpot {
  arc: number;
  /** Start of the corner (m along the lap) and its side. */
  cornerArc: number;
  side: number;
}

/**
 * The first `count` setups of a track: corners with at least MIN_TURN_DEG of turning that are preceded by `runM` m of straight
 * line, where the passer starts `runM` before the corner. Never in the first 120 m of the lap (the grid), never on a bridge.
 */
export function passSpots(track: TrackLayout, runM: number, count: number): PassSpot[] {
  const line = racingLine(track);
  const n = line.n;
  const h = track.length / n;
  const out: PassSpot[] = [];
  for (const c of cornersOf(track)) {
    if (Math.abs(c.netTurning) < (MIN_TURN_DEG * Math.PI) / 180) continue;
    const start = Math.round(runM / h);
    let ok = c.start * h > runM + 120;
    for (let k = Math.ceil(25 / h); k <= start + 3 && ok; k++) {
      const j = (((c.start - k) % n) + n) % n;
      if (Math.abs(line.kappa[j]!) > STRAIGHT_KAPPA) ok = false;
      if (ok && track.bridges.some((b) => inArcRange(j * h, b, track.length) || inArcRange(j * h + 20, b, track.length))) ok = false;
    }
    if (!ok) continue;
    out.push({ arc: c.start * h - runM, cornerArc: c.start * h, side: c.side });
    if (out.length >= count) break;
  }
  return out;
}

/** Approach lengths (m) tried in turn: the longest that gives a map at least one setup (the city maps' blocks are short). */
const RUN_CANDIDATES = [250, 200, 150, 120, 100, 80, 60];

/** The setups of a track: up to `count` spots, with the longest run-up from RUN_CANDIDATES that has one. */
export function pickPassSpots(track: TrackLayout, count = 2): { runM: number; spots: PassSpot[] } {
  for (const runM of RUN_CANDIDATES) {
    const spots = passSpots(track, runM, count);
    if (spots.length > 0) return { runM, spots };
  }
  return { runM: RUN_CANDIDATES[RUN_CANDIDATES.length - 1]!, spots: [] };
}

export interface PassResult {
  map: string;
  difficulty: BotDifficulty;
  /** The passer got ahead of the lead (and stayed there). */
  passed: boolean;
  /** Distance the passer drove (m) until it was ahead, or until the run ended. */
  distanceM: number;
  /** Where along the way it got ahead: m before (negative) / after the corner start. */
  passAtCornerM: number;
  /** Health the passer lost (any cause: no weapons are in play). */
  healthLost: number;
  /** Largest number of wheels beyond the road edge of the passer, and the share of the ticks it had any. */
  offRoadShare: number;
  /** Late-braking decisions the passer made (Tactics.counts.lateBrakes). */
  lateBrakes: number;
  overtakes: number;
}

const wrapHalf = (x: number, L: number): number => x - L * Math.round(x / L);

/**
 * A `passer` bot `gapM` m behind a `lead` (a bot, or an autopilot with that target speed in km/h), both set on the racing line `runM` m before a corner at
 * `startMs` m/s (combat off, no dummies, no other cars). Runs until the passer has been ahead for 2 s, `maxM` m of driving or
 * 40 s.
 */
export async function runPass(
  ctx: Ctx,
  map: string,
  spotIndex: number,
  runM: number,
  passer: BotDifficulty,
  lead: BotDifficulty | number = "easy",
  gapM = 25,
  startMs = 30,
  maxM = 1100,
  log?: (line: string) => void,
): Promise<PassResult | null> {
  const session = await RaceSession.create({
    engine: ctx.engine,
    map: getMap(map)!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary: ctx.wasmBinary,
    racers: [
      typeof lead === "number"
        ? { name: "lead", control: "autopilot", carClass: "striker", autopilotSpeedKmh: lead, autopilotLateralAccel: LEAD_LATERAL_ACCEL }
        : { name: "lead", control: "ai", carClass: "striker", ai: { difficulty: lead } },
      { name: "passer", control: "ai", carClass: "striker", ai: { difficulty: passer } },
    ],
    dummies: false,
    laps: 3,
    gridSeed: 1,
  });
  try {
    const track = session.track;
    const spots = passSpots(track, runM, spotIndex + 1);
    const spot = spots[spotIndex];
    if (!spot) return null;
    for (let i = 0; i < 2; i++) {
      const b = session.botOf(i);
      if (b) b.combatOff = true;
    }
    const d = session.debug;
    d.reset({ laps: 3 });
    const L = track.length;
    const line = racingLine(track);
    const h = L / line.n;
    const place = (i: number, arc: number): void => {
      const a = (((arc % L) + L) % L) / h;
      const off = line.offset[Math.round(a) % line.n]!;
      const sp = track.spotAt(((arc % L) + L) % L, off, 0);
      d.teleportCar(i, sp.position.x, sp.position.z, sp.heading, startMs);
    };
    place(0, spot.arc + gapM);
    place(1, spot.arc);
    let s = d.snapshot();
    const hp0 = [s.racers[0]!.health, s.racers[1]!.health];
    let lost = 0;
    let travelled = 0;
    let prevArc = spot.arc;
    let aheadTicks = 0;
    let passedAt = -1;
    let passAtCorner = NaN;
    let offTicks = 0;
    let ticks = 0;
    const progressArc = (i: number): number => {
      const r = s.racers[i]!;
      const nr = track.nearest(session.racers[i]!.position);
      void r;
      return nr.progress * L;
    };
    for (let t = 0; t < Math.round(40 / DT) && travelled < maxM; t++) {
      s = d.advance(DT);
      ticks++;
      if (s.racers[1]!.wheelsOffRoad > 0) offTicks++;
      lost = Math.max(lost, hp0[1]! - s.racers[1]!.health); // the passer's: the autopilot lead is crude and may hit a wall on its own
      const a0 = progressArc(0);
      const a1 = progressArc(1);
      travelled += Math.max(0, wrapHalf(a1 - prevArc, L));
      prevArc = a1;
      const diff = wrapHalf(a1 - a0, L); // > 0: the passer is ahead
      if (log && t % 30 === 0)
        log(
          `t${(t * DT).toFixed(1)} gap ${diff.toFixed(1)} passer v${s.racers[1]!.speedKmh.toFixed(0)} ${s.racers[1]!.ai?.state} lat ${track.nearest(session.racers[1]!.position).lateral.toFixed(1)} | lead v${s.racers[0]!.speedKmh.toFixed(0)} lat ${track.nearest(session.racers[0]!.position).lateral.toFixed(1)} ${s.racers[0]!.ai?.state} | arc ${a1.toFixed(0)} corner ${spot.cornerArc.toFixed(0)}`,
        );
      if (diff > 3) {
        if (passedAt < 0) {
          passedAt = travelled;
          passAtCorner = wrapHalf(a1 - spot.cornerArc, L);
        }
        if (++aheadTicks > Math.round(2 / DT)) break;
      } else {
        aheadTicks = 0;
        passedAt = -1;
      }
    }
    const bot = session.botOf(1)!;
    return {
      map,
      difficulty: passer,
      passed: passedAt >= 0 && aheadTicks > Math.round(2 / DT),
      distanceM: passedAt >= 0 ? passedAt : travelled,
      passAtCornerM: passAtCorner,
      healthLost: lost,
      offRoadShare: ticks > 0 ? offTicks / ticks : 0,
      lateBrakes: bot.tactic.counts.lateBrakes,
      overtakes: bot.tactic.counts.overtakes,
    };
  } finally {
    session.dispose();
  }
}

/** The setups of a map (see `pickPassSpots`), found on a throw-away session. */
export async function spotsFor(ctx: Ctx, map: string, count = 2): Promise<{ runM: number; spots: PassSpot[] }> {
  const s = await RaceSession.create({
    engine: ctx.engine,
    map: getMap(map)!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary: ctx.wasmBinary,
    racers: [{ name: "a", control: "ai" }],
    dummies: false,
  });
  try {
    return pickPassSpots(s.track, count);
  } finally {
    s.dispose();
  }
}
