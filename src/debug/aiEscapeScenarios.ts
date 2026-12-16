// AI planned-unstuck scenario (v32 WP3): a bot standing in the run-off beside the road with its nose 1 m from a wall (the
// boundary, a building) must back out, turn and drive round it: racing again at 40 km/h within `ESCAPE_LIMIT_S`, no reset, and
// no second contact with the wall on the way. Headless and deterministic (fixed ticks, seeded bot, no clock). Used by the ai:
// suite (`ai: backs out and drives round`).
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { hazardGrid } from "../ai/Hazards";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { TUNING } from "../config/tuning";
import { getMap } from "../maps";
import { RaceSession } from "../race/RaceSession";

const DT = TUNING.sim.fixedDt;
/** Racing again (state "racing", above 40 km/h) within this many seconds from the start. */
export const ESCAPE_LIMIT_S = 9;
const RUN_CAP_S = 25;
const NOSE_GAP_M = 1;

interface Ctx {
  engine: NullEngine;
  wasmBinary: ArrayBuffer;
}

/** Where to look on each map: lap distances (m) at which the first wall within 25 m of the road edge is used. */
export const ESCAPE_SPOTS: { map: string; arcs: number[] }[] = [
  { map: "skyline-loop", arcs: [857, 1428, 2000] },
  { map: "stockholm", arcs: [262, 1309, 1832] },
  { map: "container-port", arcs: [1054, 1060] },
  { map: "canal-quarter", arcs: [692] },
];

export interface EscapeResult {
  map: string;
  arc: number;
  /** Seconds until racing again above 40 km/h; -1 when it never did. */
  seconds: number;
  resets: number;
  /** Health lost after the first recovery state began (a second knock against the wall). */
  hitsAfter: number;
  unstuck: number;
  skipped?: string;
}

const wrap = (d: number, L: number): number => ((d % L) + L) % L;

export async function runEscape(ctx: Ctx, mapId: string, arc0: number): Promise<EscapeResult> {
  const s = await RaceSession.create({
    engine: ctx.engine,
    map: getMap(mapId)!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary: ctx.wasmBinary,
    racers: [{ name: "bot", control: "ai", carClass: "striker", ai: { difficulty: "hard" } }],
    gridSeed: 1,
    dummies: false,
    laps: 3,
  });
  try {
    const track = s.track;
    const grid = hazardGrid(track);
    const L = track.length;
    const carLen = s.racers[0]!.spec.length;
    const out = (o: Partial<EscapeResult>): EscapeResult => ({ map: mapId, arc: arc0, seconds: -1, resets: 0, hitsAfter: 0, unstuck: 0, ...o });
    let spot: { x: number; z: number; heading: number } | null = null;
    for (let step = 0; step < 60 && !spot; step++) {
      const arc = wrap(arc0 + step * 12, L);
      const sp = track.spotAt(arc, 0, 0);
      const hw = track.halfWidthAt(track.nearest(sp.position).index);
      for (const side of [1, -1] as const) {
        const rx = Math.cos(sp.heading) * side;
        const rz = -Math.sin(sp.heading) * side;
        for (let u = hw + 0.5; u < hw + 25; u += 0.25) {
          if (grid.clearance(sp.position.x + rx * u, sp.position.z + rz * u, 1) > 0.1) continue;
          // the wall is at u: the car stands with its nose NOSE_GAP_M short of it, and all of it must be free
          const uc = u - NOSE_GAP_M - carLen / 2;
          if (uc < 0.5) break;
          const cx = sp.position.x + rx * uc;
          const cz = sp.position.z + rz * uc;
          let free = true;
          for (const a of [-carLen / 2, 0, carLen / 2]) if (grid.clearance(cx + rx * a, cz + rz * a, 3) < 0.6) free = false;
          if (free && !track.isOpenWater(cx, cz)) spot = { x: cx, z: cz, heading: Math.atan2(rx, rz) };
          break;
        }
        if (spot) break;
      }
    }
    if (!spot) return out({ skipped: "no wall near the road" });
    const d = s.debug;
    d.reset({ laps: 3 });
    d.teleportCar(0, spot.x, spot.z, spot.heading, 0, true);
    const bot = s.botOf(0)!;
    let sn = d.snapshot();
    const t0 = sn.tick;
    const hp0 = sn.racers[0]!.health;
    let lastHp = hp0;
    let cool = 0;
    let hitsAfter = 0;
    let recovering = false;
    let seconds = -1;
    for (let k = 0; k < Math.round(RUN_CAP_S / DT); k++) {
      sn = d.advance(DT);
      const t = (sn.tick - t0) * DT;
      const r = sn.racers[0]!;
      cool -= DT;
      const state = bot.recover.state;
      if (state !== "racing") recovering = true;
      if (r.health < lastHp - 0.5 && cool <= 0 && !r.wrecked) {
        if (recovering) hitsAfter++;
        cool = 0.4;
      }
      lastHp = r.health;
      if (t > 1 && state === "racing" && r.speedKmh > 40 && !r.wrecked) {
        seconds = t;
        break;
      }
    }
    return out({ seconds, resets: bot.recover.machine.resets, hitsAfter, unstuck: bot.recover.machine.entries.unstuck });
  } finally {
    s.dispose();
  }
}

// ------------------------------------------------------------------------------------------------ late crane closure (WP4)

/** A crane's container comes down late in a Container Port canyon lane in front of a lone hard bot (v32 WP4). */
export interface CraneCase {
  canyon: "C1" | "C2";
  /** "preFork": on the common road before the fork (the lane change is still open); "inLane": past the fork, in the lane that is shut. */
  start: "preFork" | "inLane";
  /** Metres before the crane's drop point where the bot is put down at rest. */
  qM: number;
  /** Seconds between the forced cycle and the placement (the bot is then about 40 m from the drop point when the container lands). */
  delayS: number;
}

export const CRANE_CASES: CraneCase[] = [
  { canyon: "C1", start: "preFork", qM: 150, delayS: 0.6 },
  { canyon: "C2", start: "preFork", qM: 150, delayS: 0.4 },
  { canyon: "C1", start: "inLane", qM: 60, delayS: 3.5 },
];

export interface CraneResult {
  reachedMerge: boolean;
  seconds: number;
  healthLost: number;
  resets: number;
}

const CRANE_CAP_S = 45;

export async function runCraneClosure(ctx: Ctx, c: CraneCase): Promise<CraneResult> {
  const s = await RaceSession.create({
    engine: ctx.engine,
    map: getMap("container-port")!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary: ctx.wasmBinary,
    racers: [{ name: "bot", control: "ai", carClass: "striker", ai: { difficulty: "hard" } }],
    gridSeed: 1,
    dummies: false,
    laps: 6,
  });
  try {
    const wh = s.worldHazards as unknown as { events: { id: string; crossings: { distance: number }[] }[] };
    const ev = wh.events.find((e) => e.id === `crane-${c.canyon.toLowerCase()}`)!;
    const br = s.track.branches!.find((b) => b.id === c.canyon)!;
    const drop = ev.crossings[0]!.distance;
    const d = s.debug;
    d.reset({ laps: 6 });
    s.botOf(0)!.combatOff = true;
    d.forceEvent(ev.id);
    if (c.delayS > 0) d.advance(c.delayS);
    const arc = drop - c.qM;
    const sp = s.track.spotAt(arc, 0, 0);
    d.teleportCar(0, sp.position.x, sp.position.z, sp.heading, 0);
    let sn = d.snapshot();
    const t0 = sn.tick;
    const hp0 = sn.racers[0]!.health;
    const bot = s.botOf(0)!;
    const L = s.track.length;
    let seconds = -1;
    for (let k = 0; k < Math.round(CRANE_CAP_S / DT); k++) {
      sn = d.advance(DT);
      const p = sn.racers[0]!.pos;
      const lap = s.track.nearest({ x: p[0], y: p[1], z: p[2] } as never).progress * L;
      if (lap >= br.to && lap < br.to + 100) {
        seconds = (sn.tick - t0) * DT;
        break;
      }
    }
    return { reachedMerge: seconds >= 0, seconds, healthLost: hp0 - sn.racers[0]!.health, resets: bot.recover.machine.resets };
  } finally {
    s.dispose();
  }
}
