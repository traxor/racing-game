// Offline tuner for the bots' powerslides (plan v25 WP2b, scripts/tune-drift.mjs). Headless, deterministic, seeded.
//
// One work item = one (map, class, candidate zone). A lone AI bot (combat off) is teleported on its racing line
// `leadInM` before the corner at its profile speed, the clock runs from `windowInM` before the corner start to
// `windowOutM` after its end: the segment time is the objective, identical for the grip baseline and every candidate.
// A candidate is valid when the car stays inside the road (centre `edgeMarginM` from the edge, no wheel off the road
// beyond the baseline), loses no health, never exceeds the class's slip cap, never needs the recovery and is not wrecked;
// it is kept when it is valid on every robustness run (other bot seeds, start speed +- 3%, and the hard skill) and its
// worst gain over the grip baseline is at least `tune.minGainS`.
import "../babylonSideEffects";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HEADLESS_GRAPHICS } from "../app/GraphicsConfig";
import { TUNING } from "../config/tuning";
import { getMap } from "../maps";
import { RaceSession } from "../race/RaceSession";
import { mulberry32 } from "../core/rng";
import type { CarClassId } from "../vehicle/CarClass";
import { driftPlan } from "../ai/DriftPlan";
import type { DriftPlan, ZoneSet } from "../ai/DriftPlan";
import { racingLine } from "../ai/RacingLine";
import { DEFAULT_PARAMS, assistKey, decodeParams, encodeParams } from "../ai/driftParams";
import { botAssist } from "../ai/skill";
import type { DriftParams } from "../ai/driftParams";
import { speedProfile } from "../ai/SpeedProfile";
import type { BotDriver } from "../ai/BotDriver";
import type { BotDifficulty } from "../ai/types";

const DT = TUNING.sim.fixedDt;
const DEG = Math.PI / 180;

/** Extra off-road ticks a tuned lap may have over the grip lap. The sim's `ai: bots powerslide` check allows 3; the count flips by a few
 * ticks between platforms (macOS arm64 31, Linux x86_64 33 against 28 on one Hauler zone set), so the tuner keeps well under it. */
const OFF_TICKS_SLACK = 1;

/** A context (one NullEngine) for a worker process. */
export function tunerContext(wasmBinary: ArrayBuffer): TunerCtx {
  return { engine: new NullEngine(), wasmBinary };
}

export interface TunerCtx {
  engine: NullEngine;
  wasmBinary: ArrayBuffer;
}

/** The result of one segment run. */
export interface SegResult {
  /** Segment time (s) between the two lap distances; 1e3 when the car never got there. */
  t: number;
  valid: boolean;
  /** 0 when valid: a measure of how invalid (guides the search). */
  severity: number;
  note: string;
  slides: number;
  peakSlipDeg: number;
  /** Largest (|offset| - half width) over the window (m, negative = inside). */
  over: number;
  offTicks: number;
  hpLost: number;
  vIn: number;
  vOut: number;
}

interface Run {
  session: RaceSession;
  bot: BotDriver;
  plan: DriftPlan;
  cls: CarClassId;
  difficulty: BotDifficulty;
  line: ReturnType<typeof racingLine>;
  n: number;
  h: number;
  track: RaceSession["track"];
  /** The grip profile (no budget) of this bot, for the start speed. */
  prof: Float64Array;
  baseSeed: number;
}

async function openRun(ctx: TunerCtx, map: string, cls: CarClassId, difficulty: BotDifficulty): Promise<Run> {
  const session = await RaceSession.create({
    engine: ctx.engine,
    map: getMap(map)!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary: ctx.wasmBinary,
    racers: [{ name: `${cls}-${difficulty}`, control: "ai", carClass: cls, ai: { difficulty } }],
  });
  const track = session.track;
  const line = racingLine(track);
  const bot = session.botOf(0)!;
  // the bot's own car, exactly as a race builds it: RaceSession gives an expert AI racer the assisted spec (hard: the plain class)
  const spec = bot.spec;
  const prof = speedProfile(line, spec, bot.aLatBase, bot.skill.highSpeedFear);
  return {
    session,
    bot,
    plan: driftPlan(track),
    cls,
    difficulty,
    line,
    n: line.n,
    h: track.length / line.n,
    track,
    prof,
    baseSeed: TUNING.sim.rngSeed,
  };
}

/** Where the segment of zone `zi` lies, in waypoints. */
function segmentOf(r: Run, zi: number): { s0: number; w0: number; w1: number } {
  const T = TUNING.ai.drift.tune;
  const z = r.plan.zones[zi]!;
  const n = r.n;
  const m = (x: number): number => (((x % n) + n) % n);
  return {
    s0: m(z.start - Math.round(T.leadInM / r.h)),
    w0: m(z.start - Math.round(T.windowInM / r.h)),
    w1: m(z.end + Math.round(T.windowOutM / r.h)),
  };
}

/**
 * One segment run of zone `zi` with `zones` (null = the grip baseline: the bot is enabled but has no zone), bot seed
 * `seed` (0 = the default) and the start speed scaled by `speedScale`. `ref` (the baseline's result) sets the limits the
 * candidate is compared with.
 */
function runSegment(r: Run, zi: number, zones: ZoneSet | null, seed: number, speedScale: number, ref: SegResult | null): SegResult {
  const { session, bot, line, n, track } = r;
  const T = TUNING.ai.drift.tune;
  const d = session.debug;
  const car = session.racers[0]!;
  const seg = segmentOf(r, zi);
  d.reset({ laps: 99 });
  bot.combatOff = true;
  bot.combat.forceRampTake = false;
  bot.driftOff = false;
  bot.setSeed(r.baseSeed + seed * 7919);
  bot.setDriftZones(zones ?? r.plan.makeZoneSet(r.plan.zones.map(() => null)));
  const v0 = Math.max(8, r.prof[seg.s0]! * speedScale);
  d.teleport(line.x[seg.s0]!, line.z[seg.s0]!, r.plan.heading[seg.s0]!, v0);
  const rel = (i: number): number => (((i - seg.s0) % n) + n) % n;
  const u0 = rel(seg.w0);
  const u1 = rel(seg.w1);
  const spec = car.spec;
  const hp0 = d.snapshot().player.health;
  const rec0 = bot.recover.machine.recoveryTicks;
  let idx = seg.s0;
  let uPrev = 0;
  let t0 = NaN;
  let t1 = NaN;
  let vIn = 0;
  let vOut = 0;
  let over = -99;
  let offTicks = 0;
  let minHp = hp0;
  let peak = 0;
  let slides = 0;
  let prevPh = 0;
  let wrecked = false;
  const maxTicks = Math.ceil(120 / DT);
  let tPrevAbs = 0;
  for (let k = 0; k < maxTicks; k++) {
    const sn = d.advance(DT);
    const px = sn.player.pos[0];
    const pz = sn.player.pos[2];
    // nearest waypoint ahead of the last index (the car only moves forward along the segment)
    let best = idx;
    let bd = Infinity;
    for (let j = -4; j <= 30; j++) {
      const q = (((idx + j) % n) + n) % n;
      const dd = (line.x[q]! - px) ** 2 + (line.z[q]! - pz) ** 2;
      if (dd < bd) {
        bd = dd;
        best = q;
      }
    }
    idx = best;
    const nx = (idx + 1) % n;
    const sx = line.x[nx]! - line.x[idx]!;
    const sz = line.z[nx]! - line.z[idx]!;
    const fr = Math.max(0, Math.min(1, ((px - line.x[idx]!) * sx + (pz - line.z[idx]!) * sz) / (sx * sx + sz * sz + 1e-9)));
    let u = rel(idx) + fr;
    if (u > n * 0.5) u -= n; // a step behind the start point
    const tAbs = sn.raceTime;
    if (Number.isNaN(t0) && u >= u0) {
      const a = u > uPrev ? (u0 - uPrev) / (u - uPrev) : 1;
      t0 = tPrevAbs + (tAbs - tPrevAbs) * Math.max(0, Math.min(1, a));
      vIn = sn.player.speedKmh;
    }
    if (!Number.isNaN(t0) && Number.isNaN(t1)) {
      // the window: validity measures
      const ph = car.driftPhase;
      if (ph !== 0) {
        peak = Math.max(peak, Math.abs(car.slipAngle) / DEG);
        if (prevPh === 0) slides++;
      }
      prevPh = ph;
      over = Math.max(over, Math.abs(sn.offCentre) - track.halfWidthAt(idx));
      if (sn.player.wheelsOffRoad > 0) offTicks++;
      minHp = Math.min(minHp, sn.player.health);
      wrecked ||= sn.player.wrecked;
    }
    if (u >= u1 && !Number.isNaN(t0)) {
      const a = u > uPrev ? (u1 - uPrev) / (u - uPrev) : 1;
      t1 = tPrevAbs + (tAbs - tPrevAbs) * Math.max(0, Math.min(1, a));
      vOut = sn.player.speedKmh;
      break;
    }
    // far off the road or wrecked before the window: stop
    if (sn.player.wrecked) {
      wrecked = true;
      break;
    }
    uPrev = u;
    tPrevAbs = tAbs;
    // a 60 s ceiling since the clock opened
    if (!Number.isNaN(t0) && tAbs - t0 > 90) break;
  }
  const done = !Number.isNaN(t1);
  const tSeg = done ? t1 - t0 : 1e3;
  const hpLost = hp0 - minHp;
  const rec = bot.recover.machine.recoveryTicks - rec0;
  const out: SegResult = {
    t: tSeg,
    valid: true,
    severity: 0,
    note: "",
    slides,
    peakSlipDeg: peak,
    over,
    offTicks,
    hpLost,
    vIn,
    vOut,
  };
  const why: string[] = [];
  let sev = 0;
  if (!done) {
    why.push("did not finish the segment");
    sev += 50;
  }
  if (wrecked) {
    why.push("wrecked");
    sev += 50;
  }
  if (hpLost > 0.01) {
    why.push(`hp -${hpLost.toFixed(0)}`);
    sev += 5 + hpLost / 5;
  }
  if (rec > 0) {
    why.push("recovery");
    sev += 5;
  }
  if (peak > spec.driftSlipCap + 3) {
    why.push(`slip ${peak.toFixed(0)}`);
    sev += 3 + (peak - spec.driftSlipCap) / 5;
  }
  const edgeLimit = ref ? Math.max(-T.edgeMarginM, ref.over + T.edgeSlackM) : 1e9;
  if (ref && over > edgeLimit) {
    why.push(`edge ${over.toFixed(1)} m`);
    sev += 2 + (over - edgeLimit) * 3;
  }
  if (ref && offTicks > ref.offTicks) {
    why.push(`wheel off road ${offTicks}t`);
    sev += 2 + (offTicks - ref.offTicks) / 20;
  }
  if (why.length) {
    out.valid = false;
    out.severity = sev;
    out.note = why.join(", ");
  }
  return out;
}

// ---- parameter space

interface Dim {
  key: keyof DriftParams;
  values: readonly number[];
}

const DIMS: readonly Dim[] = [
  { key: "gain", values: [1, 1.05, 1.1, 1.15, 1.2, 1.25, 1.3, 1.35, 1.4, 1.5, 1.6, 1.7, 1.8, 2, 2.2, 2.5, 3] },
  { key: "leadM", values: [0, 3, 6, 10, 15, 20, 25, 30] },
  { key: "leadS", values: [0, 0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.4] },
  { key: "flick", values: [0, 1, 2] },
  { key: "flickS", values: [0.05, 0.1, 0.15, 0.2, 0.3] },
  { key: "steer", values: [0.5, 0.6, 0.7, 0.8, 0.9, 1] },
  { key: "steerLate", values: [0.3, 0.5, 0.7, 0.85, 1] },
  { key: "lateDeg", values: [0, 30, 45, 60, 90] },
  { key: "throttle", values: [-1, 0.3, 0.5, 0.7, 1] },
  { key: "releaseK", values: [1, 1.2, 1.4, 1.6, 1.8, 2, 2.2, 2.5, 3] },
  { key: "releaseBiasDeg", values: [-20, -15, -10, -5, 0, 5, 10, 15, 20] },
  { key: "exitSteer", values: [0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.85, 1] },
  { key: "reenterDeg", values: [40, 50, 60, 70, 90, 120, 999] },
];

function nearestIndex(values: readonly number[], x: number): number {
  let b = 0;
  for (let i = 1; i < values.length; i++) if (Math.abs(values[i]! - x) < Math.abs(values[b]! - x)) b = i;
  return b;
}

const key = (p: DriftParams): string => encodeParams(p).join(",");

export interface ZoneOutcome {
  map: string;
  cls: string;
  /** The zone's corner start waypoint, turning (deg), the line's tightest radius and the grip corner speed. */
  start: number;
  turnDeg: number;
  radiusM: number;
  vGripKmh: number;
  /** "kept" / "no zone use": see `why`. */
  kept: boolean;
  why: string;
  expert: { params: number[]; gainS: number; slideS: number; vIn: number; vOut: number } | null;
  hard: { params: number[]; gainS: number } | null;
  evals: number;
  seconds: number;
  /** `expertAssistKey()` when it was tuned. */
  assist?: string;
}

export interface TuneOptions {
  /** Random samples before the descent. */
  random: number;
  rounds: number;
  verbose?: boolean;
  log?: (s: string) => void;
}

/** Tunes one zone of one map for one class. */
export async function tuneZone(
  ctx: TunerCtx,
  map: string,
  cls: CarClassId,
  zoneStart: number,
  opts: TuneOptions,
): Promise<ZoneOutcome> {
  const t00 = Date.now();
  const T = TUNING.ai.drift.tune;
  const exp = await openRun(ctx, map, cls, "expert");
  const hard = await openRun(ctx, map, cls, "hard");
  try {
    const zi = exp.plan.zones.findIndex((z) => z.start === zoneStart);
    if (zi < 0) throw new Error(`${map}: no candidate zone starts at waypoint ${zoneStart}`);
    const z = exp.plan.zones[zi]!;
    const outcome: ZoneOutcome = {
      map,
      cls,
      start: z.start,
      turnDeg: Math.round((z.turning * 180) / Math.PI),
      radiusM: Math.round(z.radius),
      vGripKmh: Math.round(z.vGripKmh),
      kept: false,
      why: "",
      expert: null,
      hard: null,
      evals: 0,
      seconds: 0,
      assist: expertAssistKey(),
    };
    const zonesWith = (r: Run, p: DriftParams): ZoneSet => {
      const arr = r.plan.zones.map((_, i) => (i === zi ? p : null));
      return r.plan.makeZoneSet(arr);
    };
    // baselines (per run kind, cached)
    const baseCache = new Map<string, SegResult>();
    const baseline = (r: Run, seed: number, sc: number): SegResult => {
      const k = `${r.difficulty}|${seed}|${sc}`;
      let b = baseCache.get(k);
      if (!b) {
        b = runSegment(r, zi, null, seed, sc, null);
        baseCache.set(k, b);
      }
      return b;
    };
    const base0 = baseline(exp, 0, 1);
    if (base0.t >= 1e3) {
      outcome.why = "the grip baseline does not finish the segment";
      outcome.seconds = (Date.now() - t00) / 1000;
      return outcome;
    }
    // the search objective: 0.6 x the worst + 0.4 x the mean of four runs (other seeds, start speeds +- 3%)
    const searchRuns: readonly [number, number][] = [
      [0, 1],
      [1, 1 + T.speedScale],
      [2, 1 - T.speedScale],
      [3, 1],
    ];
    const cache = new Map<string, number>();
    const notes = new Map<string, string>(); // why each invalid candidate was invalid (the failure message names the least invalid one's)
    let evals = 0;
    const cost = (p: DriftParams): number => {
      const k = key(p);
      const c = cache.get(k);
      if (c !== undefined) return c;
      evals++;
      let worst = -Infinity;
      let sum = 0;
      for (const [seed, sc] of searchRuns) {
        const b = baseline(exp, seed, sc);
        const rr = runSegment(exp, zi, zonesWith(exp, p), seed, sc, b);
        if (!rr.valid) {
          worst = 1000 + rr.severity;
          notes.set(k, rr.note);
          sum = worst * searchRuns.length;
          break;
        }
        const v = rr.slides === 0 ? Math.max(0.1, rr.t - b.t + 0.1) : rr.t - b.t; // never pressing is no answer: a slide that pays little ranks above it
        sum += v;
        if (v > worst) worst = v;
      }
      const score = worst >= 1000 ? worst : 0.6 * worst + 0.4 * (sum / searchRuns.length);
      cache.set(k, score);
      return score;
    };
    const rng = mulberry32(0x51d3 + zoneStart * 31 + cls.length * 7 + map.length);
    const pick = (dim: Dim): number => dim.values[Math.floor(rng() * dim.values.length)]!;
    const randomParams = (): DriftParams => {
      const p = { ...DEFAULT_PARAMS };
      for (const dim of DIMS) p[dim.key] = pick(dim);
      if (p.flick === 0) p.flickS = 0;
      if (p.lateDeg === 0) p.steerLate = p.steer;
      return p;
    };
    const normalise = (p: DriftParams): DriftParams => {
      const q = { ...p };
      if (q.flick === 0) q.flickS = 0;
      else if (q.flickS === 0) q.flickS = 0.1;
      if (q.lateDeg === 0) q.steerLate = q.steer;
      return q;
    };
    // starting points: the first law at a few gains, then random ones
    const starts: DriftParams[] = [];
    for (const g of [1, 1.15, 1.3]) starts.push(normalise({ ...DEFAULT_PARAMS, gain: g }));
    for (let i = 0; i < opts.random; i++) starts.push(normalise(randomParams()));
    const scored: { p: DriftParams; c: number }[] = starts.map((p) => ({ p, c: cost(p) }));
    scored.sort((a, b) => a.c - b.c);
    // a corner where nothing valid beats the grip line by a margin after the random phase is dropped early
    if (scored[0]!.c > 0.15 && scored[0]!.c < 1000) {
      // valid but slower than grip by > 0.15 s everywhere: not worth a descent
    }
    const descend = (p0: DriftParams): { p: DriftParams; c: number } => {
      let cur = p0;
      let cc = cost(cur);
      for (let round = 0; round < opts.rounds; round++) {
        let improved = false;
        for (const dim of DIMS) {
          const i0 = nearestIndex(dim.values, cur[dim.key]);
          for (const di of [-2, -1, 1, 2]) {
            const i1 = i0 + di;
            if (i1 < 0 || i1 >= dim.values.length) continue;
            const cand = normalise({ ...cur, [dim.key]: dim.values[i1]! });
            if (key(cand) === key(cur)) continue;
            const c = cost(cand);
            if (c < cc - 0.004) {
              cur = cand;
              cc = c;
              improved = true;
            }
          }
        }
        if (!improved) break;
      }
      return { p: cur, c: cc };
    };
    const finals: { p: DriftParams; c: number }[] = [];
    const seen = new Set<string>();
    for (const s of scored.slice(0, 3)) {
      const r = descend(s.p); // an invalid start is descended too: the severity leads it toward the road
      if (!seen.has(key(r.p))) {
        seen.add(key(r.p));
        finals.push(r);
      }
    }
    finals.sort((a, b) => a.c - b.c);
    opts.log?.(
      `  ${map} ${cls} z${zoneStart} (${outcome.turnDeg} deg, ${outcome.vGripKmh} km/h): base ${base0.t.toFixed(2)} s, best search ${finals[0] ? finals[0].c.toFixed(3) : "none valid"} (${evals} evals)`,
    );
    outcome.evals = evals;
    if (finals.length === 0 || finals[0]!.c >= 1000) {
      outcome.why = `no valid parameter set in ${evals} tries (least invalid: ${finals[0] ? finals[0].c.toFixed(2) : "-"}${finals[0] ? `: ${notes.get(key(finals[0].p)) ?? ""}` : ""})`;
      outcome.seconds = (Date.now() - t00) / 1000;
      return outcome;
    }
    if (finals[0]!.c > -0.02) {
      outcome.why = `no gain over the grip line (best valid search cost ${finals[0]!.c.toFixed(3)} s)`;
      outcome.seconds = (Date.now() - t00) / 1000;
      return outcome;
    }
    // ---- robustness: other seeds, start speeds +- 3%, on the expert bot; then the hard bot
    const robustRuns: readonly [number, number][] = [
      ...searchRuns,
      [4, 1],
      [5, 1],
      [6, 1],
      [4, 1 - T.speedScale],
      [4, 1 + T.speedScale],
    ];
    const robust = (r: Run, p: DriftParams): { ok: boolean; gain: number; why: string; slideS: number; vIn: number; vOut: number } => {
      let worst = Infinity;
      let sumGain = 0;
      let sumSlide = 0;
      let vIn = 0;
      let vOut = 0;
      for (const [seed, sc] of robustRuns) {
        const b = baseline(r, seed, sc);
        const rr = runSegment(r, zi, zonesWith(r, p), seed, sc, b);
        if (!rr.valid) return { ok: false, gain: -1, why: `seed ${seed} x${sc.toFixed(2)}: ${rr.note}`, slideS: 0, vIn: 0, vOut: 0 };
        if (rr.slides === 0) return { ok: false, gain: -1, why: `seed ${seed} x${sc.toFixed(2)}: no slide`, slideS: 0, vIn: 0, vOut: 0 };
        worst = Math.min(worst, b.t - rr.t);
        sumGain += b.t - rr.t;
        if (opts.verbose) opts.log?.(`    robust ${r.difficulty} seed ${seed} x${sc.toFixed(2)}: base ${b.t.toFixed(3)} run ${rr.t.toFixed(3)} (${(b.t - rr.t).toFixed(3)}) slides ${rr.slides} peak ${rr.peakSlipDeg.toFixed(0)} over ${rr.over.toFixed(2)} vOut ${rr.vOut.toFixed(0)}/${b.vOut.toFixed(0)}`);
        sumSlide += rr.t;
        vIn = rr.vIn;
        vOut = rr.vOut;
      }
      const mean = sumGain / robustRuns.length;
      const ok = worst >= T.minWorstS && mean >= T.minGainS;
      return { ok, gain: worst, why: ok ? "" : `worst-run gain ${worst.toFixed(3)} s, mean ${mean.toFixed(3)} s`, slideS: sumSlide / robustRuns.length, vIn, vOut };
    };
    // try the search's finalists, then hardened variants (a lower gain, a softer steer) of the best
    const candidates: DriftParams[] = finals.map((f) => f.p);
    const variants = (p: DriftParams): DriftParams[] => {
      const out: DriftParams[] = [];
      const gi = nearestIndex(DIMS[0]!.values, p.gain);
      for (const dg of [-1, -2, -3]) {
        const g = DIMS[0]!.values[gi + dg];
        if (g !== undefined) out.push(normalise({ ...p, gain: g }));
      }
      const si = nearestIndex(DIMS[5]!.values, p.steer);
      const st = DIMS[5]!.values[si - 1];
      if (st !== undefined) out.push(normalise({ ...p, steer: st, steerLate: Math.min(p.steerLate, st) }));
      return out;
    };
    for (const f of finals.slice(0, 2)) candidates.push(...variants(f.p));
    let chosen: DriftParams | null = null;
    let chosenRes: ReturnType<typeof robust> | null = null;
    let lastWhy = "";
    const tried = new Set<string>();
    for (const p of candidates) {
      if (tried.has(key(p))) continue;
      tried.add(key(p));
      const res = robust(exp, p);
      if (res.ok) {
        // the first robust candidate wins (the search's best first, its hardened variants only on failure)
        chosen = p;
        chosenRes = res;
        break;
      }
      lastWhy = res.why;
    }
    if (!chosen || !chosenRes) {
      outcome.why = `not robust: ${lastWhy}`;
      outcome.seconds = (Date.now() - t00) / 1000;
      return outcome;
    }
    outcome.kept = true;
    outcome.why = "kept";
    outcome.expert = { params: encodeParams(chosen), gainS: chosenRes.gain, slideS: chosenRes.slideS, vIn: chosenRes.vIn, vOut: chosenRes.vOut };
    // the hard bot: the expert's set, then milder ones (a lower gain), the first that is robust and pays
    const hv: DriftParams[] = [chosen];
    const gi = nearestIndex(DIMS[0]!.values, chosen.gain);
    for (const dg of [-1, -2, -3, -4, -5, -6]) {
      const g = DIMS[0]!.values[gi + dg];
      if (g !== undefined && g >= 1) hv.push(normalise({ ...chosen, gain: g }));
    }
    let bestHard: { p: DriftParams; gain: number } | null = null;
    for (const p of hv) {
      const res = robust(hard, p);
      if (res.ok && (!bestHard || res.gain > bestHard.gain)) bestHard = { p, gain: res.gain };
      if (res.ok) break;
    }
    if (bestHard) outcome.hard = { params: encodeParams(bestHard.p), gainS: bestHard.gain };
    outcome.seconds = (Date.now() - t00) / 1000;
    return outcome;
  } finally {
    exp.session.dispose();
    hard.session.dispose();
  }
}

/** Candidate zones of a map: (start waypoint, turning, grip speed) for the work list. */
/** The assist the expert tier is tuned with (saved in every outcome: a changed assist makes a saved outcome stale). */
export function expertAssistKey(): string {
  return assistKey(botAssist("expert"));
}

export async function listZones(ctx: TunerCtx, map: string): Promise<{ start: number; turnDeg: number; vGripKmh: number }[]> {
  const session = await RaceSession.create({
    engine: ctx.engine,
    map: getMap(map)!,
    graphics: HEADLESS_GRAPHICS,
    headless: true,
    wasmBinary: ctx.wasmBinary,
    racers: [{ name: "b", control: "ai", carClass: "striker", ai: { difficulty: "expert" } }],
  });
  try {
    return driftPlan(session.track).zones.map((z) => ({
      start: z.start,
      turnDeg: Math.round((z.turning * 180) / Math.PI),
      vGripKmh: Math.round(z.vGripKmh),
    }));
  } finally {
    session.dispose();
  }
}

/** One segment run for a look (scripts/probes/tuneOne.ts): `params` null = the grip baseline. */
export async function probeSegment(
  ctx: TunerCtx,
  map: string,
  cls: CarClassId,
  difficulty: BotDifficulty,
  zoneStart: number,
  params: DriftParams | null,
  seed: number,
  speedScale: number,
): Promise<{ base: SegResult; run: SegResult | null }> {
  const r = await openRun(ctx, map, cls, difficulty);
  try {
    const zi = r.plan.zones.findIndex((z) => z.start === zoneStart);
    const base = runSegment(r, zi, null, seed, speedScale, null);
    const run = params ? runSegment(r, zi, r.plan.makeZoneSet(r.plan.zones.map((_, i) => (i === zi ? params : null))), seed, speedScale, base) : null;
    return { base, run };
  } finally {
    r.session.dispose();
  }
}

// ---- phase 2: the whole lap. The zones were tuned one at a time; on a lap they follow each other (a zig-zag of four
// corners: the exit of one slide is the entry of the next), so the set is pruned and re-fitted on full laps.

export interface LapStats {
  /** Mean of laps 2 and 3 (s), +Infinity when a run was invalid. */
  lap: number;
  valid: boolean;
  note: string;
  hpLost: number;
  offTicks: number;
  recoveries: number;
  peakSlipDeg: number;
  wrecked: boolean;
  slides: number;
  /** Waypoint of the first health loss, wreck or recovery (-1 none). */
  incident: number;
}

function lapRun(r: Run, zones: ZoneSet | null, seed: number, nLaps = 3, combat = false): LapStats {
  const { session, bot } = r;
  const d = session.debug;
  const car = session.racers[0]!;
  d.reset({ laps: nLaps });
  bot.combatOff = !combat;
  bot.combat.forceRampTake = false;
  bot.driftOff = false;
  bot.setSeed(r.baseSeed + seed * 7919);
  bot.setDriftZones(zones ?? r.plan.makeZoneSet(r.plan.zones.map(() => null)));
  let s = d.snapshot();
  const hp0 = s.player.health;
  let minHp = hp0;
  const laps: number[] = [];
  let lastLap = 0;
  let lapStart = 0;
  let off = 0;
  let peak = 0;
  let slides = 0;
  let prevPh = 0;
  let wrecked = false;
  let incident = -1;
  const rec0 = bot.recover.machine.recoveryTicks;
  while (s.phase !== "finished" && s.raceTime < 1200) {
    s = d.advance(DT);
    if (s.player.wheelsOffRoad > 0) off++;
    minHp = Math.min(minHp, s.player.health);
    wrecked ||= s.player.wrecked;
    if (incident < 0 && (s.player.health < hp0 - 0.01 || s.player.wrecked || bot.recover.machine.recoveryTicks > rec0))
      incident = Math.floor(s.progress * r.n) % r.n;
    const ph = car.driftPhase;
    if (ph !== 0) {
      peak = Math.max(peak, Math.abs(car.slipAngle) / DEG);
      if (prevPh === 0) slides++;
    }
    prevPh = ph;
    if (s.lap !== lastLap) {
      laps.push(s.raceTime - lapStart);
      lapStart = s.raceTime;
      lastLap = s.lap;
    }
  }
  const ok = laps.length >= nLaps;
  return {
    lap: ok ? (laps[1]! + laps[2]!) / 2 : Infinity,
    valid: ok,
    note: ok ? "" : "did not finish",
    hpLost: hp0 - minHp,
    offTicks: off,
    recoveries: bot.recover.machine.recoveryTicks - rec0,
    peakSlipDeg: peak,
    wrecked,
    slides,
    incident,
  };
}

export interface LapOutcome {
  map: string;
  cls: string;
  tier: "expert" | "hard";
  /** Mean lap with drifting off, with every tuned zone, and after the pruning (s). */
  offLap: number;
  allLap: number;
  finalLap: number;
  /** Zone start -> final parameters (the zones that stayed). */
  params: Record<number, number[]>;
  removed: number[];
  note: string;
  seconds: number;
  /** `expertAssistKey()` when it was tuned. */
  assist?: string;
}

/** Prunes and re-fits one tier's zone set of one (map, class) on full laps (3 seeds). */
export async function refineLaps(
  ctx: TunerCtx,
  map: string,
  cls: CarClassId,
  tier: "expert" | "hard",
  start: Record<number, number[]>,
  opts: { seeds?: number; validateSeeds?: number; log?: (s: string) => void } = {},
): Promise<LapOutcome> {
  const t00 = Date.now();
  const r = await openRun(ctx, map, cls, tier);
  const seeds = Array.from({ length: opts.seeds ?? 3 }, (_, i) => i);
  const spec = r.bot.spec;
  try {
    const out: LapOutcome = { map, cls, tier, offLap: 0, allLap: 0, finalLap: 0, params: {}, removed: [], note: "", seconds: 0, assist: expertAssistKey() };
    const offRuns = seeds.map((sd) => lapRun(r, null, sd));
    out.offLap = offRuns.reduce((a, x) => a + x.lap, 0) / seeds.length;
    const setOf = (active: Record<number, DriftParams>): ZoneSet =>
      r.plan.makeZoneSet(r.plan.zones.map((z) => active[z.start] ?? null));
    const evalSet = (active: Record<number, DriftParams>): number => {
      if (Object.keys(active).length === 0) return out.offLap;
      const zs = setOf(active);
      let sum = 0;
      for (let i = 0; i < seeds.length; i++) {
        const x = lapRun(r, zs, seeds[i]!);
        const o = offRuns[i]!;
        if (!x.valid || x.hpLost > 0.01 || x.wrecked || x.recoveries > o.recoveries || x.offTicks > o.offTicks + OFF_TICKS_SLACK || x.peakSlipDeg > spec.driftSlipCap + 3) return Infinity;
        sum += x.lap;
      }
      return sum / seeds.length;
    };
    let active: Record<number, DriftParams> = {};
    for (const [k, v] of Object.entries(start)) active[Number(k)] = decodeParams(v);
    let cur = evalSet(active);
    out.allLap = cur;
    opts.log?.(`  ${map} ${cls} ${tier}: off ${out.offLap.toFixed(2)} all ${cur.toFixed(2)} (${Object.keys(active).length} zones)`);
    // 1. drop zones while the lap gets faster without them (or is invalid with them)
    for (;;) {
      let bestStart = -1;
      let bestLap = cur - 0.03;
      for (const k of Object.keys(active).map(Number)) {
        const rest = { ...active };
        delete rest[k];
        const l = evalSet(rest);
        if (l < bestLap) {
          bestLap = l;
          bestStart = k;
        }
      }
      if (bestStart < 0) break;
      delete active[bestStart];
      out.removed.push(bestStart);
      cur = bestLap;
    }
    // 1b. no set was valid (several zones are invalid together, so no single removal repaired it): build one up from the
    // zones that pay on their own, in lap order
    if (!Number.isFinite(cur)) {
      const all = active;
      active = {};
      cur = out.offLap;
      out.removed = [];
      for (const k of Object.keys(all).map(Number)) {
        const trial = { ...active, [k]: all[k]! };
        const l = evalSet(trial);
        if (l < cur - 0.03) {
          active = trial;
          cur = l;
        } else out.removed.push(k);
      }
    }
    // 1c. many more bot seeds, validity only: a slide that crashes one lap in twenty passed the three seeds above. The
    // zone the crash happened in is dropped and the check starts again.
    // plus the conditions of the sim's "ai: clean laps" check: seeds 0-2, combat off (the lap scenario's own run)
    const extra: [number, boolean][] = [
      [0, false],
      [1, false],
      [2, false],
      ...[0, 1, 2, ...Array.from({ length: opts.validateSeeds ?? 6 }, (_, i) => 10 + i)].map((sd): [number, boolean] => [sd, sd % 2 === 0]),
    ];
    for (let pass = 0; pass < 8 && Object.keys(active).length > 0; pass++) {
      const zs = setOf(active);
      let bad = -2;
      for (const [sd, combat] of extra) {
        const x = lapRun(r, zs, sd, 6, combat); // half of them with combat on (item detours, fire, dodge)
        // six laps: a standing lap and five flying ones
        if (!x.valid || x.hpLost > 0.01 || x.wrecked || x.recoveries > offRuns[0]!.recoveries || x.peakSlipDeg > spec.driftSlipCap + 3) {
          // the zone whose window holds the incident, else the one that ended last before it
          let zi = x.incident >= 0 ? r.plan.at[x.incident]! : -1;
          if (zi < 0 && x.incident >= 0) {
            let bestD = 1e9;
            for (let q = 0; q < r.plan.zones.length; q++) {
              const dd = (((x.incident - r.plan.zones[q]!.end) % r.n) + r.n) % r.n;
              if (dd < bestD && active[r.plan.zones[q]!.start]) {
                bestD = dd;
                zi = q;
              }
            }
          }
          bad = zi >= 0 && active[r.plan.zones[zi]!.start] ? r.plan.zones[zi]!.start : -1;
          opts.log?.(`  ${map} ${cls} ${tier}: seed ${sd} incident at waypoint ${x.incident} (hp -${x.hpLost.toFixed(0)}, slip ${x.peakSlipDeg.toFixed(0)}) -> zone ${bad}`);
          break;
        }
      }
      if (bad === -2) break;
      if (bad < 0) {
        // not traced to a zone: drop the zone with the smallest margin of the set (the last one)
        const ks = Object.keys(active).map(Number);
        bad = ks[ks.length - 1]!;
      }
      delete active[bad];
      out.removed.push(bad);
      cur = evalSet(active);
    }
    // 2. re-fit the gains on the lap (a neighbour's exit changes the entry speed that pays)
    const gains = DIMS[0]!.values;
    for (let round = 0; round < 2; round++) {
      let improved = false;
      for (const k of Object.keys(active).map(Number)) {
        const gi = nearestIndex(gains, active[k]!.gain);
        for (const dg of [-2, -1, 1, 2]) {
          const g = gains[gi + dg];
          if (g === undefined) continue;
          const trial = { ...active, [k]: { ...active[k]!, gain: g } };
          const l = evalSet(trial);
          if (l < cur - 0.03) {
            active = trial;
            cur = l;
            improved = true;
          }
        }
      }
      if (!improved) break;
    }
    out.finalLap = cur;
    for (const [k, v] of Object.entries(active)) out.params[Number(k)] = encodeParams(v);
    out.note = Number.isFinite(cur) ? "" : "no valid set";
    out.seconds = (Date.now() - t00) / 1000;
    opts.log?.(
      `  ${map} ${cls} ${tier}: final ${cur.toFixed(2)} s (${(((cur / out.offLap) - 1) * 100).toFixed(2)}% vs off), ${Object.keys(active).length} zones, removed ${out.removed.join(",") || "-"}`,
    );
    return out;
  } finally {
    r.session.dispose();
  }
}
