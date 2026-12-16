// Corridor: a lateral path through the free space ahead (v32 WP2). One forward dynamic-programming pass over stations
// every few metres and lateral cells across the usable width. The path is planned as an offset `u` from the wanted line
// (the racing line), not as an absolute lateral: the controller follows line + offset, and that is what a car can do
// (a line that swings 10 m across the road in 20 m, as in Skyline's zig-zag, is followed by the pursuit by itself; an
// absolute lateral plan across such a swing is not something the car can drive). Blocked cells = every obstruction's footprint grown by the
// car's half width plus a clearance. Cost = distance from the wanted line + lateral move + a hold on the previous plan
// (so the bot keeps the side it chose). The planned lateral rate is bounded by what the car can do at its speed (slope =
// rate / speed), so a late swerve is never offered: when the move does not fit at the current speed the plan assumes a
// lower speed, braked to at the first obstruction (the result's speed cap), down to a squeeze at a crawl; nothing fits =
// "shut" (the caller stops).
// Pure and DOM-free: no clock, no RNG, preallocated typed scratch, nothing allocated per solve.
import type { Obstructions } from "./Obstructions";

export const MAX_STATIONS = 48;
export const MAX_CELLS = 192;

export const VERDICT_CLEAR = 0;
export const VERDICT_SQUEEZE = 1;
export const VERDICT_SHUT = 2;

/** The numbers of a solve (TUNING.ai.corridor and the skill, resolved by the caller). */
export interface CorridorParams {
  cellM: number;
  /** Clearance (m, box to box) of a clear pass, and the least a squeeze takes. */
  clearM: number;
  minClearM: number;
  /** The clearance (m, box to box) the wanted line itself needs to pass an obstruction untouched by the planner. */
  lineClearM: number;
  /** Car centre distance from the road edge in a clear pass / in a squeeze. */
  edgeM: number;
  edgeSqueezeM: number;
  /** Planned lateral rate (m/s) and the steepest path (lateral m per m along). */
  rateMps: number;
  slopeMax: number;
  squeezeMs: number;
  minPlanMs: number;
  speedSteps: readonly number[];
  devW: number;
  moveW: number;
  hystW: number;
  /** Comfortable braking deceleration (m/s^2) the planned speed profile uses. */
  brake: number;
  /** The soft margin (m) beyond the clearance that is still paid for, how many seconds of travel before an obstruction it is paid for (the car lags its plan), and its weight. */
  softM: number;
  lagS: number;
  softW: number;
}

/** What the caller fills for a solve: the bot, and per station the road. Reused every decision. */
export class CorridorInput {
  /** Stations 0..n (0 = the bot's position now) and their spacing (m). */
  n = 0;
  ds = 4;
  /** The bot's lateral position now (road coordinates) and speed (m/s). */
  startLat = 0;
  v = 0;
  /** The bot's half width / half length (m). */
  halfW = 0.95;
  halfA = 2.2;
  /** Per station: the wanted lateral (the racing line), the road half width, the half width a parapet leaves (Infinity: none), the band a ramp leaves (-/+Infinity: none) and the previous plan (NaN: none). */
  readonly line = new Float64Array(MAX_STATIONS + 1);
  readonly hw = new Float64Array(MAX_STATIONS + 1);
  readonly wall = new Float64Array(MAX_STATIONS + 1);
  readonly bandLo = new Float64Array(MAX_STATIONS + 1);
  readonly bandHi = new Float64Array(MAX_STATIONS + 1);
  readonly prev = new Float64Array(MAX_STATIONS + 1);
  p: CorridorParams = {
    cellM: 0.25,
    clearM: 1,
    minClearM: 0.35,
    lineClearM: 0.6,
    edgeM: 1.2,
    edgeSqueezeM: 0.9,
    rateMps: 3,
    slopeMax: 0.2,
    squeezeMs: 8,
    minPlanMs: 5,
    speedSteps: [1, 0.65, 0.4],
    devW: 0.02,
    moveW: 0.6,
    hystW: 0.04,
    brake: 5,
    softM: 1.5,
    lagS: 0.7,
    softW: 0.5,
  };
}

export class CorridorResult {
  verdict = VERDICT_CLEAR;
  /** The planned lateral per station 0..n (valid unless shut) and the same as an offset from the line. */
  readonly lat = new Float64Array(MAX_STATIONS + 1);
  readonly u = new Float64Array(MAX_STATIONS + 1);
  n = 0;
  ds = 4;
  /** The speed (m/s) to be at when reaching the first obstruction (Infinity: no limit) and the gap (m, bumper to bumper) to it. */
  capV = Infinity;
  capGap = 0;
  /** Shut: the nearest obstruction (index in the Obstructions) and its gap (m). */
  blocker = -1;
  blockGap = Infinity;
  /** The smallest clearance (m, box to box) of the plan to any obstruction (Infinity: none). */
  minClear = Infinity;
  /** The wanted line itself clears every obstruction with the full clearance at every station (nothing needs planning). */
  lineFree = false;
}

export class Corridor {
  private readonly cost = new Float64Array((MAX_STATIONS + 1) * MAX_CELLS);
  private readonly from = new Int16Array((MAX_STATIONS + 1) * MAX_CELLS);
  private readonly mask = new Uint8Array((MAX_STATIONS + 1) * MAX_CELLS);
  private readonly soft = new Float64Array((MAX_STATIONS + 1) * MAX_CELLS);
  private readonly shift = new Int16Array(MAX_STATIONS + 1);
  private readonly roadLo = new Int16Array(MAX_STATIONS + 1);
  private readonly roadHi = new Int16Array(MAX_STATIONS + 1);
  private cMin = 0;
  private C = 0;
  private cell = 0.25;

  /** Plans a path. `out` is filled in full. */
  solve(inp: CorridorInput, obs: Obstructions, out: CorridorResult): void {
    const p = inp.p;
    const n = Math.min(inp.n, MAX_STATIONS);
    const ds = inp.ds;
    out.n = n;
    out.ds = ds;
    out.capV = Infinity;
    out.capGap = 0;
    out.blocker = -1;
    out.blockGap = Infinity;
    out.minClear = Infinity;
    out.lineFree = false;
    // the grid window (offsets from the line): every cell any pass may use
    const u0 = inp.startLat - inp.line[0]!;
    let lo = Math.min(u0, 0);
    let hi = Math.max(u0, 0);
    for (let k = 0; k <= n; k++) {
      const w = Math.min(inp.wall[k]!, inp.hw[k]! - Math.min(p.edgeM, p.edgeSqueezeM));
      if (w > 0) {
        lo = Math.min(lo, -w - inp.line[k]!);
        hi = Math.max(hi, w - inp.line[k]!);
      }
    }
    this.cell = Math.max(p.cellM, (hi - lo) / (MAX_CELLS - 3));
    this.cMin = Math.floor(lo / this.cell) - 1;
    const cMax = Math.ceil(hi / this.cell) + 1;
    this.C = cMax - this.cMin + 1;
    const nearest = obs.nearest(inp.halfA);
    const gap1 = nearest >= 0 ? obs.gap(nearest, inp.halfA) : Infinity;
    const v = Math.max(inp.v, p.minPlanMs);
    for (let pass = 0; pass < 2; pass++) {
      const squeeze = pass === 1;
      this.buildMask(inp, obs, squeeze ? p.minClearM : p.clearM, squeeze ? p.edgeSqueezeM : p.edgeM, n);
      if (!squeeze) out.lineFree = this.lineClears(inp, obs, n);
      const vTop = squeeze ? Math.min(v, p.squeezeMs) : v;
      let lastVc = Infinity;
      for (let i = 0; i <= p.speedSteps.length; i++) {
        // the speeds tried: the top speed times each step, then the slowest plan
        const vc = i < p.speedSteps.length ? Math.max(vTop * p.speedSteps[i]!, p.minPlanMs) : p.minPlanMs;
        if (vc >= lastVc - 1e-6) continue;
        lastVc = vc;
        // braking as late as possible first (the lateral rate is then the least at the early stations), then braking from now
        // (the whole approach is slower, so the move may be made at a steeper slope, and a plan that needs it is then possible)
        const early = Math.min(gap1, Math.max((v * v - vc * vc) / (2 * p.brake), 0));
        for (let e = 0; e < 2; e++) {
          const g = e === 0 ? gap1 : early;
          if (e === 1 && g >= gap1 - 1) break;
          if (!this.dp(inp, vc, v, g, n, ds)) continue;
          this.extract(inp, obs, out, n);
          out.verdict = squeeze ? VERDICT_SQUEEZE : VERDICT_CLEAR;
          if (vc < inp.v - 0.5) {
            out.capV = vc;
            out.capGap = g;
          }
          return;
        }
      }
    }
    out.verdict = VERDICT_SHUT;
    out.blocker = nearest;
    out.blockGap = gap1;
    out.capV = 0;
    out.capGap = gap1;
    for (let k = 0; k <= n; k++) {
      out.lat[k] = inp.line[k]!;
      out.u[k] = 0;
    }
  }

  /** The wanted line passes every obstruction with `lineClearM` between the boxes and stays on the road: nothing to plan. */
  private lineClears(inp: CorridorInput, obs: Obstructions, n: number): boolean {
    for (let k = 1; k <= n; k++) {
      const w = Math.min(inp.wall[k]!, inp.hw[k]! - inp.p.edgeM);
      const ln = inp.line[k]!;
      if (Math.abs(ln) > w + 1e-9 || ln < inp.bandLo[k]! || ln > inp.bandHi[k]!) return false;
      const sk = k * inp.ds;
      for (let o = 0; o < obs.count; o++) {
        if (Math.abs(sk - obs.s[o]!) >= obs.extA[o]! + inp.halfA) continue;
        if (Math.abs(ln - obs.d[o]!) < obs.extL[o]! + inp.halfW + inp.p.lineClearM) return false;
      }
    }
    return true;
  }

  /** Marks the cells (offsets from the line) a car centre cannot take at each station: outside the road / parapets / ramp band, or too near an obstruction. */
  private buildMask(inp: CorridorInput, obs: Obstructions, clear: number, edge: number, n: number): void {
    const C = this.C;
    const cell = this.cell;
    const cMin = this.cMin;
    this.mask.fill(0, 0, (n + 1) * C);
    this.soft.fill(0, 0, (n + 1) * C);
    const lead = Math.max(8, inp.p.lagS * inp.v);
    for (let k = 1; k <= n; k++) {
      const base = k * C;
      const sk = k * inp.ds;
      const ln = inp.line[k]!;
      const w = Math.min(inp.wall[k]!, inp.hw[k]! - edge);
      const bl = inp.bandLo[k]!;
      const bh = inp.bandHi[k]!;
      let rl = C;
      let rh = -1;
      for (let c = 0; c < C; c++) {
        const lat = (cMin + c) * cell + ln;
        if (lat > w + 1e-9 || lat < -w - 1e-9 || lat < bl - 1e-9 || lat > bh + 1e-9) this.mask[base + c] = 1;
        else {
          if (c < rl) rl = c;
          rh = c;
        }
      }
      // the cells the road allows at this station: a line that swings across the road carries the car with it (the offset
      // is pushed back inside by the bounds, as in the controller), so a move to the nearest allowed cell is free
      this.roadLo[k] = rl;
      this.roadHi[k] = rh;
      for (let o = 0; o < obs.count; o++) {
        const reach = obs.extA[o]! + inp.halfA;
        const dsO = sk - obs.s[o]!;
        const dU = obs.d[o]! - ln; // the obstruction's centre as an offset from the line at this station
        if (dsO > -reach - lead && dsO < reach) {
          // the soft zone: before the obstruction (a car lags its plan) and beside it, a little more room than the clearance is wanted
          const ws = obs.extL[o]! + inp.halfW + clear + inp.p.softM;
          const q0 = Math.max(0, Math.floor((dU - ws) / cell) - cMin);
          const q1 = Math.min(C - 1, Math.ceil((dU + ws) / cell) - cMin);
          for (let c = q0; c <= q1; c++) {
            const pen = ws - Math.abs((cMin + c) * cell - dU);
            if (pen > 0) this.soft[base + c] = this.soft[base + c]! + pen;
          }
        }
        if (Math.abs(dsO) >= reach) continue;
        const wo = obs.extL[o]! + inp.halfW + clear;
        const c0 = Math.max(0, Math.floor((dU - wo) / cell) - cMin);
        const c1 = Math.min(C - 1, Math.ceil((dU + wo) / cell) - cMin);
        for (let c = c0; c <= c1; c++) {
          if (Math.abs((cMin + c) * cell - dU) < wo - 1e-9) this.mask[base + c] = 1;
        }
      }
    }
  }

  /** One forward pass at the planned speed profile (braking to `vc` by the first obstruction); true when a path reaches the last station. */
  private dp(inp: CorridorInput, vc: number, v: number, gap1: number, n: number, ds: number): boolean {
    const p = inp.p;
    const C = this.C;
    const cell = this.cell;
    const cMin = this.cMin;
    const INF = 1e30;
    // the move each station can make: slope = rate / planned speed there
    for (let k = 1; k <= n; k++) {
      const sk = k * ds;
      const vp = Math.min(v, Math.sqrt(vc * vc + 2 * p.brake * Math.max(gap1 - sk, 0)));
      const slope = Math.min(p.slopeMax, p.rateMps / Math.max(vp, p.minPlanMs));
      this.shift[k] = Math.max(1, Math.floor((slope * ds) / cell + 1e-9)); // rounded down: a plan never asks for more than the rate
    }
    this.cost.fill(INF, 0, (n + 1) * C);
    const u0 = inp.startLat - inp.line[0]!;
    const cs = Math.min(C - 1, Math.max(0, Math.round(u0 / cell) - cMin));
    this.cost[cs] = 0;
    for (let k = 1; k <= n; k++) {
      const base = k * C;
      const pb = (k - 1) * C;
      const m = this.shift[k]!;
      const lineK = inp.line[k]!;
      const prevK = inp.prev[k]! - lineK; // the previous plan as an offset from the line here
      const hasPrev = prevK === prevK;
      for (let c = 0; c < C; c++) {
        if (this.mask[base + c] === 1) continue;
        let best = INF;
        let bi = 0;
        const rl = this.roadLo[k]!;
        const rh = this.roadHi[k]!;
        // a previous cell outside this station's road is pushed in to its edge for free; the rest may move m cells
        const c0 = c - m < 0 ? 0 : c - m;
        const c1 = c + m > C - 1 ? C - 1 : c + m;
        let pLo = c0;
        let pHi = c1;
        if (c - m <= rl) pLo = 0;
        if (c + m >= rh) pHi = C - 1;
        for (let pc = pLo; pc <= pHi; pc++) {
          const pv = this.cost[pb + pc]!;
          if (pv >= INF) continue;
          const pcc = pc < rl ? rl : pc > rh ? rh : pc;
          if (pcc < c - m || pcc > c + m) continue;
          const val = pv + p.moveW * Math.abs(pcc - c) * cell;
          if (val < best - 1e-9) {
            best = val;
            bi = pc - c;
          }
        }
        if (best >= INF) continue;
        const dev = (cMin + c) * cell;
        const sf = this.soft[base + c]!;
        let add = ds * (p.devW * dev * dev + p.softW * sf * sf);
        if (hasPrev) add += ds * p.hystW * Math.abs(dev - prevK);
        this.cost[base + c] = best + add;
        this.from[base + c] = bi;
      }
    }
    // the cheapest end (a tie goes to the cell nearest the bot's own lateral: no side is favoured by the grid)
    const lastBase = n * C;
    let bestC = -1;
    let bestV = INF;
    for (let c = 0; c < C; c++) {
      const cv = this.cost[lastBase + c]!;
      if (cv >= INF) continue;
      const tv = cv + 1e-6 * Math.abs((cMin + c) * cell - u0);
      if (tv < bestV - 1e-12) {
        bestV = tv;
        bestC = c;
      }
    }
    if (bestC < 0) return false;
    this.endCell = bestC;
    return true;
  }
  private endCell = 0;

  /** Backtracks the last successful pass into `out.lat` and measures its clearance. */
  private extract(inp: CorridorInput, obs: Obstructions, out: CorridorResult, n: number): void {
    const C = this.C;
    let c = this.endCell;
    for (let k = n; k >= 1; k--) {
      out.u[k] = (this.cMin + c) * this.cell;
      out.lat[k] = out.u[k]! + inp.line[k]!;
      c += this.from[k * C + c]!;
    }
    out.u[0] = inp.startLat - inp.line[0]!;
    out.lat[0] = inp.startLat;
    let minClear = Infinity;
    for (let k = 1; k <= n; k++) {
      const sk = k * inp.ds;
      for (let o = 0; o < obs.count; o++) {
        if (Math.abs(sk - obs.s[o]!) >= obs.extA[o]! + inp.halfA) continue;
        const cl = Math.abs(out.lat[k]! - obs.d[o]!) - (obs.extL[o]! + inp.halfW);
        if (cl < minClear) minClear = cl;
      }
    }
    out.minClear = minClear;
  }
}

/** The planned offset from the line at distance `s` (m) ahead, interpolated between stations (the last station's value beyond the end). */
export function offsetAt(res: CorridorResult, s: number): number {
  const q = s / res.ds;
  if (q <= 0) return res.u[0]!;
  if (q >= res.n) return res.u[res.n]!;
  const k = Math.floor(q);
  const f = q - k;
  return res.u[k]! * (1 - f) + res.u[k + 1]! * f;
}
