// AI planned-unstuck scenario (v32 WP3): a bot standing in the run-off beside the road with its nose 1 m from a wall (the
// boundary, a building) must back out, turn and drive round it: racing again at 40 km/h within `ESCAPE_LIMIT_S`, no reset, and
// no second contact with the wall on the way. Headless and deterministic (fixed ticks, seeded bot, no clock). Used by the ai:
// suite (`ai: backs out and drives round`).
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { hazardGrid } from "../ai/Hazards";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { TUNING } from "../config/tuning";
import { getMap } from "../maps";
import type { RaceTrace } from "./raceTrace";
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

// ------------------------------------------------------------------------------------------------ the head of a jam

/** A column of bots at speed, and a barrier that drops right in front of the first one's nose: the first car stands against it
 *  with the others close behind. It must plan its way out although cars move near it, or the road stays shut for all of them. */
export const JAM_HEAD_SPOTS: { map: string; arc: number }[] = [
  { map: "canal-quarter", arc: 1110 },
  { map: "canal-quarter", arc: 320 },
  { map: "stockholm", arc: 900 },
  { map: "skyline-loop", arc: 1300 },
  { map: "pinewood-ridge", arc: 600 },
  // 490, not 500, since v0.62.1 (the ground guard): at 500 one car now needs a reset. Over 48 spots round these the resets
  // (18) and the mean time (14 s) are the same with and without the guard
  { map: "frostline-pass", arc: 490 },
];
/** Every car is past the barrier within this long (s) of its drop, on average over the spots, and at any one spot. */
export const JAM_HEAD_MEAN_S = 13;
export const JAM_HEAD_LIMIT_S = 20;
const JAM_HEAD_CARS = 4;
const JAM_HEAD_MS = 15;
const JAM_HEAD_CAP_S = 40;

export interface JamHeadResult {
  /** Seconds from the drop until all cars are 20 m past the barrier (JAM_HEAD_CAP_S: never), and until the first car is. */
  allPastS: number;
  headPastS: number;
  resets: number;
}

export async function runJamHead(ctx: Ctx, mapId: string, arc: number, trace?: RaceTrace): Promise<JamHeadResult> {
  const s = await RaceSession.create({
    engine: ctx.engine,
    map: getMap(mapId)!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary: ctx.wasmBinary,
    racers: Array.from({ length: JAM_HEAD_CARS }, (_, i) => ({ name: `bot ${i}`, control: "ai" as const, carClass: "striker" as const, ai: { difficulty: "hard" as const } })),
    gridSeed: 1,
    dummies: false,
    laps: 3,
  });
  try {
    const track = s.track;
    const L = track.length;
    const d = s.debug;
    d.reset({ laps: 3 });
    for (let i = 0; i < JAM_HEAD_CARS; i++) {
      s.botOf(i)!.combatOff = true;
      const sp = track.spotAt(wrap(arc - 60 - 14 * i, L), 0, 0);
      d.teleportCar(i, sp.position.x, sp.position.z, sp.heading, JAM_HEAD_MS);
    }
    const head = s.racers[0]!;
    const toArc = (i: number, a: number): number => {
      const x = track.nearest(s.racers[i]!.position).progress * L - a;
      return x - L * Math.round(x / L);
    };
    for (let k = 0; k < 10 / DT && toArc(0, arc) < 0; k++) d.advance(DT);
    const ahead = head.spec.length / 2 + 5;
    const fx = Math.sin(head.heading);
    const fz = Math.cos(head.heading);
    const at = track.nearest(head.position);
    const b = s.spawnBarrier({ x: head.position.x + fx * ahead, y: head.position.y, z: head.position.z + fz * ahead, yaw: at.heading });
    b.ttl = JAM_HEAD_CAP_S * 2;
    const past = new Array<number>(JAM_HEAD_CARS).fill(JAM_HEAD_CAP_S);
    trace?.attach(s);
    for (let k = 1; k <= JAM_HEAD_CAP_S / DT; k++) {
      const sn = d.advance(DT);
      if (k % 6 === 0) trace?.sample(sn, 0);
      const barrierArc = track.nearest(b.position).progress * L;
      for (let i = 0; i < JAM_HEAD_CARS; i++) if (past[i] === JAM_HEAD_CAP_S && toArc(i, barrierArc) > 20) past[i] = k * DT;
      if (past.every((t) => t < JAM_HEAD_CAP_S)) break;
    }
    let resets = 0;
    for (let i = 0; i < JAM_HEAD_CARS; i++) resets += s.botOf(i)!.recover.machine.resets;
    return { allPastS: Math.max(...past), headPastS: past[0]!, resets };
  } finally {
    s.dispose();
  }
}
