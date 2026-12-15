// AI scenarios on a grand map (plan v31 WP7): one lone expert bot drives the whole lap of `long-test` (1 lap, standing start)
// and the time over each sector is checked against the speed profile's predicted time for that sector (a band), plus
// the lap: finished, no wreck, no missed gate, not off the road more than a few percent. One full-lap run per class, each its
// own section of a parallel `npm run sim` (the grand lap is ~7 minutes of sim time per class, ~15 s of wall time).
// Per-sector bands rather than a whole-lap number: a regression names the sector (`sector 4: 1.52 x predicted`).
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { racingLine } from "../ai/RacingLine";
import { speedProfile } from "../ai/SpeedProfile";
import { TUNING } from "../config/tuning";
import { getMap } from "../maps";
import { sectorCount, sectorFractions } from "../maps/scale";
import { RaceSession } from "../race/RaceSession";
import { CAR_CLASSES } from "../vehicle/CarClass";
import type { CarClassId } from "../vehicle/CarClass";
import type { Check } from "./scenarios";

const DT = TUNING.sim.fixedDt;

interface Ctx {
  engine: NullEngine;
  wasmBinary: ArrayBuffer;
}

export const GRAND_MAPS: readonly string[] = ["long-test", "long-haul", "five-boroughs"];

export interface GrandLap {
  cls: CarClassId;
  finished: boolean;
  lapSeconds: number;
  /** Seconds spent in each sector (equal arc lengths), as driven and as the speed profile predicts. */
  sectors: number[];
  predicted: number[];
  wrecked: boolean;
  missed: boolean;
  offRoadShare: number;
  wallClockMs: number;
  ticks: number;
}

/** The time the profile predicts over line waypoints [i0, i1): sum of ds / mean speed. */
export function predictedRange(
  line: { n: number; length: number },
  prof: Float64Array,
  i0: number,
  i1: number,
): number {
  const ds = line.length / line.n;
  let t = 0;
  for (let i = i0; i < i1; i++) t += ds / (0.5 * (prof[i % line.n]! + prof[(i + 1) % line.n]!));
  return t;
}

export async function runGrandLap(ctx: Ctx, cls: CarClassId, mapId: string): Promise<GrandLap> {
  const map = getMap(mapId)!;
  const wall = performance.now();
  const session = await RaceSession.create({
    engine: ctx.engine,
    map,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary: ctx.wasmBinary,
    racers: [{ name: `${cls}-expert`, control: "ai", carClass: cls, ai: { difficulty: "expert" } }],
  });
  try {
    const d = session.debug;
    const bot = session.botOf(0)!;
    bot.combatOff = true; // pace only: no detours to boxes, no fire
    bot.combat.forceRampTake = false;
    d.reset({ laps: 1 });
    const track = session.track;
    const line = racingLine(track);
    const prof = speedProfile(line, bot.spec, bot.aLatBase, bot.skill.highSpeedFear);
    const sectorsN = sectorCount(map);
    // sector edges as lap fractions: equal parts, or the map's own region bounds
    const custom = sectorFractions(map, track.length);
    const edge = (k: number): number => (k <= 0 ? 0 : k >= sectorsN ? 1 : custom ? custom[k - 1]! : k / sectorsN);
    const predicted: number[] = [];
    for (let k = 0; k < sectorsN; k++) predicted.push(predictedRange(line, prof, Math.round(edge(k) * line.n), Math.round(edge(k + 1) * line.n)));
    const predictedLap = predicted.reduce((a, b) => a + b, 0);
    const cap = predictedLap * 2.5;
    const sectors: number[] = [];
    let s = d.snapshot();
    let sectorStart = 0;
    let ticks = 0;
    let off = 0;
    let missed = false;
    let wrecked = false;
    let next = 1;
    while (s.phase !== "finished" && s.raceTime < cap) {
      s = d.advance(DT);
      ticks++;
      const nr = track.nearest(session.racers[0]!.position, bot.control.lineIndex);
      // sector boundary crossed (progress is 0..1 of the lap; the first sector starts from standing)
      if (next < sectorsN && nr.progress >= edge(next) && nr.progress < 0.9) {
        sectors.push(s.raceTime - sectorStart);
        sectorStart = s.raceTime;
        next++;
      }
      if (s.player.wheelsOffRoad > 0) off++;
      missed ||= s.missedCheckpoint;
      wrecked ||= s.player.wrecked;
    }
    const finished = s.phase === "finished";
    if (finished) sectors.push(s.raceTime - sectorStart);
    return {
      cls,
      finished,
      lapSeconds: s.raceTime,
      sectors,
      predicted,
      wrecked,
      missed,
      offRoadShare: off / Math.max(1, ticks),
      wallClockMs: performance.now() - wall,
      ticks,
    };
  } finally {
    session.dispose();
  }
}

/** The checks of one class's grand lap. */
export function grandLapChecks(r: GrandLap): Check[] {
  const checks: Check[] = [];
  const ok = (name: string, cond: boolean, value = String(cond), expect = "true"): void => {
    checks.push({ name, ok: cond, value, expect });
  };
  const P = TUNING.longMap.pace;
  ok(`${r.cls}: the lap finishes (${r.lapSeconds.toFixed(0)} s)`, r.finished, r.lapSeconds.toFixed(1));
  ok(
    `${r.cls}: every sector timed`,
    r.sectors.length === r.predicted.length,
    String(r.sectors.length),
    String(r.predicted.length),
  );
  r.sectors.forEach((t, i) => {
    const ratio = t / r.predicted[i]!;
    // sector 1 starts from standing
    const lo = P.bandLow;
    const hi = i === 0 ? P.bandHigh + 0.1 : P.bandHigh;
    checks.push({
      name: `${r.cls}: sector ${i + 1} ${t.toFixed(1)} s = ${ratio.toFixed(3)} x predicted`,
      ok: Number.isFinite(ratio) && ratio >= lo && ratio <= hi,
      value: ratio.toFixed(3),
      expect: `${lo} .. ${hi}`,
    });
  });
  ok(`${r.cls}: not wrecked, no missed gate`, !r.wrecked && !r.missed, `${r.wrecked}/${r.missed}`, "false/false");
  checks.push({
    name: `${r.cls}: wheels off the road at most 3% of the ticks`,
    ok: r.offRoadShare <= 0.03,
    value: r.offRoadShare.toFixed(4),
    expect: "<= 0.03",
  });
  return checks;
}

/** The scenario names, one per class (each its own section of a parallel sim). */
export const GRAND_LAP_NAMES: readonly string[] = GRAND_MAPS.flatMap((m) =>
  CAR_CLASSES.map((c) => `ai: grand lap per sector (${c}, ${m})`),
);
export const grandClassOf = (name: string): CarClassId | null => CAR_CLASSES.find((c) => name.includes(`(${c},`)) ?? null;
export const grandMapOf = (name: string): string => GRAND_MAPS.find((m) => name.endsWith(`, ${m})`)) ?? GRAND_MAPS[0]!;
