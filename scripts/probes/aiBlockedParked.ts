// Cases `parked`, `parked2`, `parkedAcross`: a lone bot with a flying start meets stationary cars parked on its racing line.
import type { BotDifficulty } from "../../src/ai/types";
import type { RaceSession } from "../../src/race/RaceSession";
import { DT, ai, arcOf, botCounters, f, lineOffsetFn, makeSession, overlap, pickSpots, placeRacer, posOf, r1, r2, wrapHalf, type Ctx, type Spot4 } from "./aiBlockedLib";

export const PARKED_MAPS = ["pinewood-ridge", "sunset-canyon", "canal-quarter", "skyline-loop", "container-port", "iron-gorge"];
const RUN_CAP_S = 90;
const WIN_FROM = -150;
const WIN_TO = 100;
const CAR_W = 1.9;

export type ParkMode = "none" | "single" | "double-gapL" | "double-gapR" | "double-gapMid" | "across";

export interface ParkedResult {
  map: string;
  difficulty: string;
  mode: ParkMode;
  spotKind: string;
  spotArc: number;
  kappa: number;
  halfWidth: number;
  lineOffset: number;
  parkedLateral: number[]; // lateral of each parked car centre
  parkedMinLineGapM: number; // min over parked cars of |lateral - line offset| (0 = exactly on the line)
  parkedSpeedKmh: number; // max speed of the parked cars during the run (must be ~0)
  touched: boolean;
  healthLost: number;
  minCentreDistM: number;
  minSpeedKmh: number; // bot, rel -80 .. +20 m
  controlMinSpeedKmh?: number;
  windowS: number; // time from rel -150 to rel +100 (cap: RUN_CAP_S when not reached)
  reached: boolean;
  standstillS: number; // total time < 3 km/h in the window
  longestStandstillS: number;
  recoveryEntries: Record<string, number>;
  unstuck: number;
  resets: number;
}

export async function parkedRun(ctx: Ctx, s: RaceSession, spot: Spot4, mapId: string, difficulty: string, mode: ParkMode, runUp: number, lineOff: (a: number) => number): Promise<ParkedResult> {
  const track = s.track;
  const L = track.length;
  const d = s.debug;
  d.reset({ laps: 3 });
  for (let i = 0; i < s.racers.length; i++) {
    const b = s.botOf(i) as unknown as { combatOff?: boolean } | null;
    if (b) b.combatOff = true;
  }
  const hw = spot.halfWidth;
  const line = lineOff(spot.arc);
  let lats: number[] = [];
  let yaw = 0;
  if (mode === "single") lats = [line];
  else if (mode === "across") {
    lats = [line];
    yaw = Math.PI / 2;
  } else if (mode === "double-gapR") {
    const c = hw - (CAR_W + 2.5) - CAR_W - 0.1;
    lats = [c - CAR_W / 2 - 0.1, c + CAR_W / 2 + 0.1].map((x) => x);
    lats = [c - CAR_W / 2 - 0.05, c + CAR_W / 2 + 0.05];
  } else if (mode === "double-gapMid") {
    // the gap (car width + 2.5 m) sits on the racing line, a car each side of it
    const off = (CAR_W + 2.5) / 2 + CAR_W / 2;
    lats = [line - off, line + off];
  } else if (mode === "double-gapL") {
    const c = -hw + (CAR_W + 2.5) + CAR_W + 0.1;
    lats = [c - CAR_W / 2 - 0.05, c + CAR_W / 2 + 0.05];
  }
  // park the cars (or, for the control, half a lap away from the bot's window)
  const far = spot.arc + L / 2;
  for (let k = 1; k < s.racers.length; k++) {
    d.setRacerInput(k, null); // neutral input: an external car stays where it is put (brake 1 would reverse it)
    if (mode === "none" || k > lats.length) placeRacer(s, k, far + k * 20, 0, 0, 0);
    else placeRacer(s, k, spot.arc, lats[k - 1]!, 0, yaw);
  }
  const startArc = spot.arc + WIN_FROM - (runUp - 150 > 0 ? runUp - 150 : 0);
  placeRacer(s, 0, startArc, lineOff(startArc), 25, 0);
  let sn = d.snapshot();
  const t0 = sn.tick;
  const c0 = botCounters(s, 0);
  const hp0 = sn.racers[0]!.health;
  let tIn = NaN;
  let tOut = NaN;
  let minSpeed = Infinity;
  let standT = 0;
  let longest = 0;
  let curStand = 0;
  let touched = false;
  let minDist = Infinity;
  let parkedMax = 0;
  const maxTicks = Math.round(RUN_CAP_S / DT);
  for (let k = 0; k < maxTicks; k++) {
    sn = d.advance(DT);
    const t = (sn.tick - t0) * DT;
    const b = sn.racers[0]!;
    const rel = wrapHalf(arcOf(track, posOf(b)).arc - spot.arc, L);
    if (Number.isNaN(tIn) && rel >= WIN_FROM) tIn = t;
    const inWin = !Number.isNaN(tIn) && Number.isNaN(tOut);
    if (inWin) {
      if (b.speedKmh < 3) {
        standT += DT;
        curStand += DT;
        longest = Math.max(longest, curStand);
      } else curStand = 0;
    }
    if (rel >= -80 && rel <= 20) minSpeed = Math.min(minSpeed, b.speedKmh);
    for (let j = 1; j < sn.racers.length; j++) {
      if (mode === "none") break;
      if (j > lats.length) break;
      const o = sn.racers[j]!;
      parkedMax = Math.max(parkedMax, o.speedKmh);
      const dist = Math.hypot(o.pos[0] - b.pos[0], o.pos[2] - b.pos[2]);
      minDist = Math.min(minDist, dist);
      if (overlap(s, 0, j, sn)) touched = true;
    }
    if (inWin && rel >= WIN_TO) {
      tOut = t;
      break;
    }
  }
  const c1 = botCounters(s, 0);
  const entries: Record<string, number> = {};
  for (const key of Object.keys(c1.recoveryEntries)) {
    const dlt = c1.recoveryEntries[key]! - (c0.recoveryEntries[key] ?? 0);
    if (dlt > 0 && key !== "racing") entries[key] = dlt;
  }
  const healthLost = hp0 - sn.racers[0]!.health;
  const reached = !Number.isNaN(tOut);
  const res: ParkedResult = {
    map: mapId,
    difficulty,
    mode,
    spotKind: spot.kind,
    spotArc: spot.arc,
    kappa: Math.round(spot.kappa * 1e4) / 1e4,
    halfWidth: spot.halfWidth,
    lineOffset: r2(line),
    parkedLateral: lats.map(r2),
    parkedMinLineGapM: lats.length ? r2(Math.min(...lats.map((l) => Math.abs(l - line)))) : NaN,
    parkedSpeedKmh: r1(parkedMax),
    touched: touched || healthLost > 0.5 || parkedMax > 3,
    healthLost: r1(healthLost),
    minCentreDistM: r1(minDist),
    minSpeedKmh: r1(minSpeed),
    windowS: r2(reached ? tOut - tIn : RUN_CAP_S),
    reached,
    standstillS: r1(standT),
    longestStandstillS: r1(longest),
    recoveryEntries: entries,
    unstuck: c1.unstuck - c0.unstuck,
    resets: c1.resets - c0.resets,
  };
  return res;
}

export interface ParkedSummary extends ParkedResult {
  controlWindowS: number;
  timeLostS: number; // windowS - controlWindowS (censored at the cap when not reached)
}

/** One map, one difficulty: every spot with the control and the given modes. */
export async function parkedMap(ctx: Ctx, mapId: string, difficulty: BotDifficulty, modes: ParkMode[], log: (l: string) => void, onlySpot = -1): Promise<{ spots: unknown; results: ParkedSummary[] }> {
  const nCars = modes.some((m) => m.startsWith("double")) ? 2 : 1;
  const racers = [ai("bot", difficulty), ...Array.from({ length: nCars }, (_, i) => ({ name: `park${i}`, control: "external" as const, carClass: "striker" as const }))];
  const s = await makeSession(ctx, mapId, { racers });
  const lineOff = await lineOffsetFn(s.track);
  const set = await pickSpots(s, mapId);
  const results: ParkedSummary[] = [];
  for (const [si, spot] of set.spots.entries()) {
    if (onlySpot >= 0 && si !== onlySpot) continue;
    const ctl = await parkedRun(ctx, s, spot, mapId, difficulty, "none", set.runUp, lineOff);
    for (const mode of modes) {
      const r = await parkedRun(ctx, s, spot, mapId, difficulty, mode, set.runUp, lineOff);
      const sum: ParkedSummary = { ...r, controlMinSpeedKmh: ctl.minSpeedKmh, controlWindowS: ctl.windowS, timeLostS: r2(r.windowS - ctl.windowS) };
      results.push(sum);
      log(parkedLine(sum));
    }
  }
  s.dispose();
  return { spots: set, results };
}

export function parkedLine(r: ParkedSummary): string {
  const ent = Object.entries(r.recoveryEntries).map(([k, v]) => `${k}x${v}`).join(",") || "-";
  return `${r.map.padEnd(15)} ${r.difficulty.padEnd(4)} ${r.mode.padEnd(13)} ${r.spotKind.padEnd(11)} @${String(r.spotArc).padStart(4)}m hw${f(r.halfWidth, 1)} lineGap ${f(r.parkedMinLineGapM, 1)}m  touch ${r.touched ? "YES" : "no "} hp-${f(r.healthLost, 0).padStart(2)} minV ${f(r.minSpeedKmh, 0).padStart(3)}/${f(r.controlMinSpeedKmh ?? NaN, 0)} lost ${f(r.timeLostS).padStart(5)}s${r.reached ? "" : " (NOT PASSED)"} still ${f(r.standstillS)}s/${f(r.longestStandstillS)}s rec ${ent} resets ${r.resets}`;
}
