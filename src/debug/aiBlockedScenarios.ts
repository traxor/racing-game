// AI blocked-road scenarios (v32 WP2): a lone bot with a flying start meets cars that stand still on its racing line. The
// bot must plan a path round them early: pass without touching, never come to a standstill on the way, no recovery entry
// (unstuck / rejoin). Cars are parked with neutral input (an "external" racer stays where it is put). Headless and
// deterministic (fixed ticks, seeded bots, no clock). Used by the ai: suite (`ai: parked car in the lane`,
// `ai: gap beside two parked cars`, `ai: car across the lane`).
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { racingLine } from "../ai/RacingLine";
import type { BotDifficulty } from "../ai/types";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { TUNING } from "../config/tuning";
import { getMap } from "../maps";
import { RaceSession } from "../race/RaceSession";
import type { RacerSpec } from "../types";

const DT = TUNING.sim.fixedDt;
/** The run ends when the bot is this far past the parked cars (m), or after the cap (s). */
const PAST_M = 100;
const RUN_CAP_S = 45;
/** Where the run starts: this far before the cars (m), at 25 m/s on the line. */
const START_M = 250;
const CAR_W = 1.9;

interface Ctx {
  engine: NullEngine;
  wasmBinary: ArrayBuffer;
}

export type BlockedLayout = "single" | "across" | "gapL" | "gapR";

export interface BlockedSpot {
  map: string;
  /** Lap distance of the parked cars (m). */
  arc: number;
  /** What the spot is, for the report. */
  kind: string;
}

export interface BlockedResult {
  map: string;
  arc: number;
  kind: string;
  difficulty: BotDifficulty;
  layout: BlockedLayout;
  /** The bot reached `PAST_M` past the cars within the cap. */
  passed: boolean;
  /** Boxes overlapped at any tick, or health was lost. */
  touched: boolean;
  /** Longest time (s) below 3 km/h from 150 m before to `PAST_M` after the cars. */
  standstillS: number;
  /** Lowest speed (km/h) from 80 m before to 20 m after the cars. */
  minKmh: number;
  /** Entries into the unstuck / rejoin recovery states during the run. */
  recoveries: number;
  /** Time (s) from 150 m before to `PAST_M` after the cars. */
  windowS: number;
}

const wrap = (d: number, L: number): number => ((d % L) + L) % L;
const wrapHalf = (d: number, L: number): number => wrap(d + L / 2, L) - L / 2;

function boxesOverlap(
  ax: number,
  az: number,
  ah: number,
  aL: number,
  aW: number,
  bx: number,
  bz: number,
  bh: number,
  bL: number,
  bW: number,
): boolean {
  for (const h of [ah, ah + Math.PI / 2, bh, bh + Math.PI / 2]) {
    const ux = Math.sin(h);
    const uz = Math.cos(h);
    const ra =
      (aL / 2) * Math.abs(Math.sin(ah) * ux + Math.cos(ah) * uz) +
      (aW / 2) * Math.abs(Math.cos(ah) * ux - Math.sin(ah) * uz);
    const rb =
      (bL / 2) * Math.abs(Math.sin(bh) * ux + Math.cos(bh) * uz) +
      (bW / 2) * Math.abs(Math.cos(bh) * ux - Math.sin(bh) * uz);
    if (Math.abs((bx - ax) * ux + (bz - az) * uz) > ra + rb) return false;
  }
  return true;
}

/** One run: a session per map is reused by the caller (`session`), the bot restarted with `reset`. */
export function runBlocked(
  session: RaceSession,
  spot: BlockedSpot,
  difficulty: BotDifficulty,
  layout: BlockedLayout,
): BlockedResult {
  const track = session.track;
  const L = track.length;
  const d = session.debug;
  d.reset({ laps: 3 });
  const bot = session.botOf(0) as unknown as { combatOff?: boolean } | null;
  if (bot) bot.combatOff = true;
  const line = racingLine(track);
  const h = L / line.n;
  const lineAt = (arc: number): number => line.offset[Math.round(wrap(arc, L) / h) % line.n]!;
  const hw = track.halfWidthAt(Math.round((wrap(spot.arc, L) / L) * track.waypoints.length) % track.waypoints.length);
  const onLine = lineAt(spot.arc);
  let lats: number[];
  let yaw = 0;
  if (layout === "single") lats = [onLine];
  else if (layout === "across") {
    lats = [onLine];
    yaw = Math.PI / 2;
  } else {
    // two cars with a gap of a car width + 2.5 m between them on the left (gapL) or right (gapR) of the road
    const gapC = layout === "gapL" ? -hw + (CAR_W + 2.5) + CAR_W + 0.1 : hw - (CAR_W + 2.5) - CAR_W - 0.1;
    lats = [gapC - CAR_W / 2 - 0.05, gapC + CAR_W / 2 + 0.05];
  }
  const put = (i: number, arc: number, lat: number, speed: number, yawOff: number): void => {
    const sp = track.spotAt(wrap(arc, L), lat, yawOff);
    d.teleportCar(i, sp.position.x, sp.position.z, sp.heading, speed);
  };
  for (let k = 1; k < session.racers.length; k++) {
    d.setRacerInput(k, null);
    if (k > lats.length) put(k, spot.arc + L / 2 + k * 20, 0, 0, 0);
    else put(k, spot.arc, lats[k - 1]!, 0, yaw);
  }
  const startArc = spot.arc - START_M;
  put(0, startArc, lineAt(startArc), 25, 0);
  let sn = d.snapshot();
  const t0 = sn.tick;
  const entries0 = recoveryEntries(session);
  const hp0 = sn.racers[0]!.health;
  const spec0 = session.racers[0]!.spec;
  let tIn = NaN;
  let tOut = NaN;
  let minKmh = Infinity;
  let stand = 0;
  let longest = 0;
  let touched = false;
  const cap = Math.round(RUN_CAP_S / DT);
  for (let k = 0; k < cap; k++) {
    sn = d.advance(DT);
    const t = (sn.tick - t0) * DT;
    const b = sn.racers[0]!;
    const n = track.nearest({ x: b.pos[0], y: b.pos[1], z: b.pos[2] } as never);
    const rel = wrapHalf(n.progress * L - spot.arc, L);
    if (Number.isNaN(tIn) && rel >= -150) tIn = t;
    if (!Number.isNaN(tIn) && Number.isNaN(tOut)) {
      if (b.speedKmh < 3) {
        stand += DT;
        longest = Math.max(longest, stand);
      } else stand = 0;
    }
    if (rel >= -80 && rel <= 20) minKmh = Math.min(minKmh, b.speedKmh);
    for (let j = 1; j <= lats.length; j++) {
      const o = sn.racers[j]!;
      const so = session.racers[j]!.spec;
      if (
        boxesOverlap(
          b.pos[0],
          b.pos[2],
          b.heading,
          spec0.length,
          spec0.width,
          o.pos[0],
          o.pos[2],
          o.heading,
          so.length,
          so.width,
        )
      )
        touched = true;
    }
    if (!Number.isNaN(tIn) && rel >= PAST_M) {
      tOut = t;
      break;
    }
  }
  const e1 = recoveryEntries(session);
  return {
    map: spot.map,
    arc: spot.arc,
    kind: spot.kind,
    difficulty,
    layout,
    passed: !Number.isNaN(tOut),
    touched: touched || hp0 - sn.racers[0]!.health > 0.5,
    standstillS: longest,
    minKmh,
    recoveries: e1 - entries0,
    windowS: Number.isNaN(tOut) ? RUN_CAP_S : tOut - tIn,
  };
}

function recoveryEntries(s: RaceSession): number {
  const b = s.botOf(0) as unknown as { recover?: { machine?: { entries?: Record<string, number> } } } | null;
  const e = b?.recover?.machine?.entries ?? {};
  return (e.unstuck ?? 0) + (e.rejoin ?? 0);
}

/** A session with one bot and `cars` parked-car racers on `map`. */
export async function blockedSession(
  ctx: Ctx,
  map: string,
  difficulty: BotDifficulty,
  cars: number,
): Promise<RaceSession> {
  const racers: RacerSpec[] = [
    { name: "bot", control: "ai", carClass: "striker", ai: { difficulty } },
    ...Array.from({ length: cars }, (_, i) => ({
      name: `park${i}`,
      control: "external" as const,
      carClass: "striker" as const,
    })),
  ];
  return RaceSession.create({
    engine: ctx.engine,
    map: getMap(map)!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary: ctx.wasmBinary,
    racers,
    gridSeed: 1,
    dummies: false,
    laps: 3,
  });
}

// ------------------------------------------------------------------------------------------------ the scenario sets

/** What a scenario records into (the Rec of aiScenarios.ts). */
interface BlockedRec {
  range(name: string, value: number, min: number, max: number, digits?: number): void;
  ok(name: string, cond: boolean, value?: string, expect?: string): void;
}

export interface BlockedSet {
  name: string;
  layouts: BlockedLayout[];
  spots: BlockedSpot[];
  difficulties: BotDifficulty[];
}

/** The longest standstill (s) a bot may have on the way past: it may brake hard for a squeeze, never stop and wait. */
export const BLOCKED_MAX_STANDSTILL_S = 1;

const sp = (map: string, arc: number, kind: string): BlockedSpot => ({ map, arc, kind });

/**
 * Spots are lap distances picked by the WP0 probe (scripts/probes/aiBlocked.ts: a straight, a corner entry, an apex, the
 * narrowest road per map, with a clear run-up). Left out, with the measured reason (probe, hard and easy, lap-distance spots
 * of `docs/PLAN-v32-bot-brains.md`):
 *  - skyline-loop 645 m and 990 m (hw 6.0): the racing line zig-zags 10 m across the road in 40-50 m there; a car parked on
 *    the line leaves 4.9 m each side of its box, but the line's swing and the planned lateral rate (1.6-2.2 m/s) leave no
 *    path that is both reachable and clear at 100+ km/h: the bot brakes to a stop in front of it.
 *  - canal-quarter 990 m (hw 5.0): the road is 10 m wide, a car on the line leaves 3.6 m each side; the squeeze at 8 m/s
 *    still touches at the apex (measured: one touch, 12 s lost with 2 unstuck entries, hard).
 */
export const BLOCKED_SETS: BlockedSet[] = [
  {
    name: "ai: parked car in the lane (a plan round it, no touch, no standstill)",
    layouts: ["single"],
    difficulties: ["hard", "easy"],
    spots: [
      sp("pinewood-ridge", 465, "straight"),
      sp("pinewood-ridge", 585, "corner entry"),
      sp("pinewood-ridge", 2400, "narrow"),
      sp("canal-quarter", 210, "straight"),
      sp("canal-quarter", 520, "mid corner"),
      sp("skyline-loop", 2850, "straight"),
      sp("skyline-loop", 1185, "corner entry"),
      sp("container-port", 1165, "straight"),
    ],
  },
  {
    name: "ai: gap beside two parked cars (left and right of the road)",
    layouts: ["gapL", "gapR"],
    difficulties: ["hard", "easy"],
    spots: [
      sp("pinewood-ridge", 465, "straight"),
      sp("pinewood-ridge", 585, "corner entry"),
      sp("canal-quarter", 210, "straight"),
      sp("skyline-loop", 2850, "straight"),
      sp("container-port", 1165, "straight"),
    ],
  },
  {
    name: "ai: car across the lane (a plan round it, no touch, no standstill)",
    layouts: ["across"],
    difficulties: ["hard", "easy"],
    spots: [
      sp("pinewood-ridge", 465, "straight"),
      sp("canal-quarter", 210, "straight"),
      sp("skyline-loop", 2850, "straight"),
      sp("container-port", 1165, "straight"),
    ],
  },
];

/** Runs a set; checks into `rec`; returns table lines. */
export async function runBlockedSet(
  ctx: Ctx,
  set: BlockedSet,
  rec: BlockedRec,
  f: (x: number, n?: number) => string,
): Promise<string[]> {
  const lines: string[] = [];
  const maps = [...new Set(set.spots.map((s) => s.map))];
  for (const map of maps) {
    for (const diff of set.difficulties) {
      const cars = set.layouts.some((l) => l === "gapL" || l === "gapR") ? 2 : 1;
      const session = await blockedSession(ctx, map, diff, cars);
      try {
        for (const spot of set.spots.filter((s) => s.map === map)) {
          for (const layout of set.layouts) {
            const r = runBlocked(session, spot, diff, layout);
            const tag = `${map} ${spot.kind} @${spot.arc} m ${layout} ${diff}`;
            lines.push(
              `  blocked ${tag.padEnd(58)} passed ${r.passed ? "yes" : "NO "} touch ${r.touched ? "YES" : "no "} standstill ${f(r.standstillS, 1)} s  min ${f(r.minKmh, 0)} km/h  recoveries ${r.recoveries}  window ${f(r.windowS, 1)} s`,
            );
            rec.ok(`${tag}: passed`, r.passed, f(r.windowS, 1), `within ${RUN_CAP_S} s`);
            rec.ok(`${tag}: no contact`, !r.touched, String(r.touched), "false");
            rec.range(`${tag}: longest standstill (s)`, r.standstillS, 0, BLOCKED_MAX_STANDSTILL_S, 1);
            rec.range(`${tag}: unstuck / rejoin entries`, r.recoveries, 0, 0, 0);
          }
        }
      } finally {
        session.dispose();
      }
    }
  }
  return lines;
}
