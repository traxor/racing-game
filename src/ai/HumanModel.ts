// Human model: sits between the controller's ideal command and the final InputState, and makes a bot drive like a
// person of its skill. Pure and DOM-free: its only randomness is the bot's own seeded RNG, no clock.
//   * neuromuscular lag (first order) and rate limits on steer and the pedals;
//   * Ornstein-Uhlenbeck noise on steer and throttle;
//   * per corner (one seeded plan each time the bot reaches it): a braking point shift (bias + jitter + a share of
//     reaction x speed), a line error at turn-in and, with the skill's mistake rate, one mistake: a late brake, a wide
//     exit or a mid-corner lift. Mistakes stay survivable (small, clamped to the road plus a little grass).
// The bot's own steering feedback is never delayed (that oscillates); reaction only moves the braking point.
import { TUNING } from "../config/tuning";
import { rampPlan, wpIndex } from "./Ramps";
import type { TrackLayout } from "../track/TrackLayout";
import type { InputState } from "../types";
import { newDriveMods } from "./Controller";
import type { ControlMemory, DriveMods } from "./Controller";
import { findCorners, racingLine } from "./RacingLine";
import type { Corner } from "./RacingLine";
import type { BotSkill } from "./types";

/** A fixed-length delay: `push(x)` stores x and returns the value pushed `length` calls ago (`fill` until then). */
export class DelayLine<T> {
  private readonly buf: T[];
  private head = 0;

  constructor(
    readonly length: number,
    private readonly fill: T,
  ) {
    this.buf = new Array<T>(Math.max(0, Math.round(length))).fill(fill);
  }

  push(x: T): T {
    const n = this.buf.length;
    if (n === 0) return x;
    const out = this.buf[this.head]!;
    this.buf[this.head] = x;
    this.head = (this.head + 1) % n;
    return out;
  }

  clear(): void {
    this.buf.fill(this.fill);
    this.head = 0;
  }
}

/** Delay-line length in ticks for a delay of `ms` at tick `dt` seconds. */
export const delayTicks = (ms: number, dt: number): number => Math.max(0, Math.round(ms / 1000 / dt));

/** A standard normal sample from two uniforms (Box-Muller). */
export function gaussian(rng: () => number): number {
  const u = Math.max(rng(), 1e-12);
  const v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/** Ornstein-Uhlenbeck process with stationary standard deviation `sigma` and correlation time `tau` (exact discretisation). */
export class OuNoise {
  x = 0;
  constructor(
    public sigma: number,
    public tau: number,
  ) {}
  step(rng: () => number, dt: number): number {
    const a = Math.exp(-dt / this.tau);
    this.x = a * this.x + this.sigma * Math.sqrt(1 - a * a) * gaussian(rng);
    return this.x;
  }
}

/** Moves `current` toward `target` by at most `maxRate * dt`. */
export function rateLimit(current: number, target: number, maxRate: number, dt: number): number {
  const d = target - current;
  const m = maxRate * dt;
  return d > m ? current + m : d < -m ? current - m : target;
}

/** First-order lag step: the share of the gap to close in `dt` for time constant `tauS`. */
export const lagAlpha = (tauS: number, dt: number): number => (tauS <= 1e-6 ? 1 : 1 - Math.exp(-dt / tauS));

export type MistakeKind = "none" | "lateBrake" | "wideExit" | "lift";

/** What one corner will ask of this bot (rolled once, with a fixed number of draws so the stream stays in step). */
export interface CornerPlan {
  /** Braking point shift (m, + = later): bias + seeded jitter. */
  shiftM: number;
  /** Line offset error at turn-in (m, + = right). */
  entryOffsetM: number;
  mistake: MistakeKind;
  /** The mistake's size: extra late-brake metres, outward wide-exit metres or lift seconds. */
  size: number;
}

/** Rolls one corner's plan: always 6 draws. A pure function of the rng state and the skill. */
export function rollCorner(rng: () => number, skill: BotSkill, ice = false): CornerPlan {
  const H = TUNING.ai.human;
  const I = TUNING.ai.ice;
  const jScale = ice ? I.brakeJitterScale : 1;
  const mistakeRate = Math.min(1, skill.mistakeRate * (ice ? I.mistakeRateScale : 1));
  const jitter = (rng() * 2 - 1) * skill.brakeJitterM * jScale;
  const entry = (rng() * 2 - 1) * skill.lineErrorM;
  const roll = rng();
  const pick = rng();
  const size = rng();
  rng(); // spare draw: leaves room for one more per-corner decision without changing every later stream
  let mistake: MistakeKind = "none";
  let mag = 0;
  if (roll < mistakeRate) {
    if (pick < 1 / 3) {
      mistake = "lateBrake";
      mag = (H.lateBrakeM[0]! + size * (H.lateBrakeM[1]! - H.lateBrakeM[0]!)) * jScale;
    } else if (pick < 2 / 3) {
      mistake = "wideExit";
      mag = H.wideExitM[0]! + size * (H.wideExitM[1]! - H.wideExitM[0]!);
    } else {
      mistake = "lift";
      mag = H.liftS[0]! + size * (H.liftS[1]! - H.liftS[0]!);
    }
  }
  return { shiftM: skill.brakeBiasM + jitter, entryOffsetM: entry, mistake, size: mag };
}

const cornerCache = new WeakMap<TrackLayout, Corner[]>();
export function cornersOf(track: TrackLayout): Corner[] {
  let c = cornerCache.get(track);
  if (!c) {
    c = findCorners(track, TUNING.ai.human.cornerMinTurningDeg);
    cornerCache.set(track, c);
  }
  return c;
}

/** Per-waypoint limits on the line offset near parked dummy cars (the racing line's own caps), beside jump ramps and
 *  between bridge parapets, and a calm flag. */
interface DummyZones {
  lo: Float64Array;
  hi: Float64Array;
  calm: Uint8Array;
  /** |offset| limit between bridge parapets (Infinity elsewhere), applied with a look-ahead. */
  wall: Float64Array;
}
const zoneCache = new WeakMap<TrackLayout, DummyZones>();
function dummyZones(track: TrackLayout): DummyZones {
  let z = zoneCache.get(track);
  if (z) return z;
  const cfg = TUNING.ai.line;
  const n = track.waypoints.length;
  const h = track.length / n;
  const lo = new Float64Array(n).fill(-Infinity);
  const hi = new Float64Array(n).fill(Infinity);
  const calm = new Uint8Array(n);
  const reach = Math.ceil((cfg.dummyFlat + 2 * (track.halfWidth + 2)) / cfg.dummyOpen / h);
  const calmBefore = Math.ceil(TUNING.ai.human.dummyCalmM / h);
  for (const d of track.dummySpots) {
    const nr = track.nearest(d.position);
    const side = nr.lateral >= 0 ? 1 : -1;
    for (let m = -reach; m <= reach; m++) {
      const i = (((nr.index + m) % n) + n) % n;
      const open = cfg.dummyOpen * Math.max(0, Math.abs(m) * h - cfg.dummyFlat);
      if (side > 0) hi[i] = Math.min(hi[i]!, nr.lateral - cfg.dummyClearance + open);
      else lo[i] = Math.max(lo[i]!, nr.lateral + cfg.dummyClearance - open);
    }
    for (let m = -calmBefore; m <= Math.ceil(10 / h); m++) calm[(((nr.index + m) % n) + n) % n] = 1;
  }
  // jump ramps beside the line (ai/Ramps): the same kind of wall, and the same calm hands going past one
  const plan = rampPlan(track);
  for (let i = 0; i < n; i++) {
    lo[i] = Math.max(lo[i]!, plan.lo[i]!);
    hi[i] = Math.min(hi[i]!, plan.hi[i]!);
  }
  for (const r of plan.ramps) {
    if (r.side === 0) continue;
    for (let d = r.from - TUNING.ai.human.dummyCalmM; d <= r.to + 10; d += h) calm[wpIndex(track, d)] = 1;
  }
  // bridge parapets: a wall at the road edge, so the errors keep the line's own margin from it (an easy bot's turn-in
  // error on Skyline Loop's elevated spiral put the car 0.1 m from the inner parapet); from wallLeadM before the first
  const wall = new Float64Array(n).fill(Infinity);
  for (const b of track.bridges) {
    const len = (((b.to - b.from) % track.length) + track.length) % track.length;
    for (let d = -TUNING.ai.human.wallLeadM; d <= len; d += h) {
      const i = wpIndex(track, b.from + d);
      wall[i] = Math.max(0, track.halfWidthAt(i) - TUNING.ai.human.wallEdgeMargin);
    }
  }
  z = { lo, hi, calm, wall };
  zoneCache.set(track, z);
  return z;
}

const clamp = (x: number, lo: number, hi: number): number => (x < lo ? lo : x > hi ? hi : x);

/** Per-waypoint |offset| limit between bridge parapets (and `wallLeadM` before them), Infinity elsewhere. The traffic
 *  tactics keep the whole commanded offset inside it (an offset relative to a line that swings 10 m across the road,
 *  as in the Skyline Loop spiral entry, otherwise carries the car into the parapet). */
export function wallLimits(track: TrackLayout): Float64Array {
  return dummyZones(track).wall;
}

/** One bot's human model (per-bot memory). */
export class HumanModel {
  readonly mods: DriveMods = newDriveMods();
  /** Mistakes that began, by kind (for tests and tuning). */
  readonly mistakes = { lateBrake: 0, wideExit: 0, lift: 0 };
  /** Corners planned so far. */
  cornersPlanned = 0;

  private rng: () => number;
  private skill: BotSkill;
  private readonly out: InputState = {
    throttle: 0,
    brake: 0,
    steer: 0,
    drift: false,
    useItem: false,
    useSecondary: false,
    useFront: false,
    lookBack: false,
    reset: false,
  };
  private steerNoise: OuNoise;
  private throttleNoise: OuNoise;
  private steerLag = 0;
  private throttleLag = 0;
  private brakeLag = 0;
  private corner = -1; // index into the track's corner list of the corner being planned for; -1 = none
  private plan: CornerPlan | null = null;
  private liftLeft = 0;
  private liftDone = false;
  private offsetTarget = 0;
  private maxSteerRate = 0;
  private steerRL = 0; // rate limiter states (the pedals' output is gated to exclusive, dead-zoned values)
  private throttleRL = 0;
  private brakeRL = 0;
  private prevIdealSteer = 0;
  private calm = false; // near a parked dummy: steering noise is cut

  constructor(rng: () => number, skill: BotSkill) {
    this.rng = rng;
    this.skill = skill;
    this.steerNoise = new OuNoise(skill.steerNoise, skill.noiseTauS);
    this.throttleNoise = new OuNoise(skill.throttleNoise, 0.5);
    this.mods.fear = skill.highSpeedFear;
  }

  /** Back to the start state with a fresh rng and skill (session reset). */
  reset(rng: () => number, skill: BotSkill): void {
    this.rng = rng;
    this.skill = skill;
    this.forget();
    this.mistakes.lateBrake = this.mistakes.wideExit = this.mistakes.lift = 0;
    this.cornersPlanned = 0;
  }

  /** Drops the driving state (lags, noise, the corner plan, offsets) but keeps the rng, skill and counters (a respawn). */
  forget(): void {
    const skill = this.skill;
    this.steerNoise = new OuNoise(skill.steerNoise, skill.noiseTauS);
    this.throttleNoise = new OuNoise(skill.throttleNoise, 0.5);
    this.steerLag = 0;
    this.throttleLag = 0;
    this.brakeLag = 0;
    this.corner = -1;
    this.plan = null;
    this.liftLeft = 0;
    this.liftDone = false;
    this.offsetTarget = 0;
    this.maxSteerRate = 0;
    this.steerRL = this.throttleRL = this.brakeRL = this.prevIdealSteer = 0;
    Object.assign(this.mods, newDriveMods());
    this.mods.fear = skill.highSpeedFear;
    this.out.steer = this.out.throttle = this.out.brake = 0;
  }

  /**
   * The countdown: the bot waits with its foot flat (throttle 1, nothing else), and the pedal filters are saturated so the
   * first racing tick already outputs 1 (no lag, no rate limit to climb). Draws nothing from the rng. Returns scratch.
   */
  holdLaunch(): InputState {
    const out = this.out;
    this.throttleLag = this.throttleRL = 1;
    this.brakeLag = this.brakeRL = 0;
    this.steerLag = this.steerRL = this.prevIdealSteer = 0;
    this.liftLeft = 0;
    out.throttle = 1;
    out.brake = 0;
    out.steer = 0;
    out.drift = false;
    out.useItem = false;
    out.useSecondary = false;
    out.useFront = false;
    out.lookBack = false;
    out.reset = false;
    return out;
  }

  /** The plan of the corner the bot is on or approaching (null before the first). */
  get currentPlan(): Readonly<CornerPlan> | null {
    return this.plan;
  }

  /** Largest steer change per second seen on the output (a test reads it). */
  get measuredMaxSteerRate(): number {
    return this.maxSteerRate;
  }

  /**
   * Before the controller runs: updates `mods` (braking point shift, line offset) from the corner the car is on or
   * approaching. `mem.lineIndex` is last tick's, one waypoint stale at most.
   */
  pre(mem: ControlMemory, speed: number, track: TrackLayout, dt: number): DriveMods {
    const H = TUNING.ai.human;
    const line = racingLine(track);
    const n = line.n;
    const spacing = line.length / n;
    const idx = mem.lineIndex;
    const corners = cornersOf(track);
    const mods = this.mods;
    mods.onIce = line.hasIce && line.ice[idx] === 1;
    mods.onPuddle = line.hasPuddle && line.puddle[idx] === 1;

    // the corner ahead (or being driven): the smallest distance to its end
    let best = -1;
    let bestD = n + 1;
    for (let c = 0; c < corners.length; c++) {
      const d = (corners[c]!.end - idx + n) % n;
      if (d < bestD) {
        bestD = d;
        best = c;
      }
    }
    if (best !== this.corner) {
      this.corner = best;
      let iceCorner = false;
      if (best >= 0 && line.hasIce) {
        // the corner's braking zone, turn-in and exit: any ice waypoint from approachM before it to its end
        const cr = corners[best]!;
        const span = ((cr.end - cr.start + n) % n) + Math.round(H.approachM / spacing);
        for (let k = 0; k <= span && !iceCorner; k++) iceCorner = line.ice[(((cr.end - k) % n) + n) % n] === 1;
      }
      this.plan = best >= 0 ? rollCorner(this.rng, this.skill, iceCorner) : null;
      this.cornersPlanned++;
      this.liftLeft = 0;
      this.liftDone = false;
      if (this.plan && this.plan.mistake !== "none") this.mistakes[this.plan.mistake]++;
    }
    const cor = best >= 0 ? corners[best]! : null;
    const plan = this.plan;
    if (!cor || !plan) {
      mods.shiftActive = false;
      mods.shiftM = 0;
      mods.peakAhead = 0;
      this.offsetTarget = 0;
    } else {
      const len = (cor.end - cor.start + n) % n;
      const peakAt = (cor.peak - cor.start + n) % n;
      const toStart = (cor.start - idx + n) % n; // waypoints to the turn-in
      const fromStart = (idx - cor.start + n) % n;
      const toPeak = (cor.peak - idx + n) % n;
      const inCorner = fromStart <= len;
      const approachIdx = Math.round(H.approachM / spacing);
      const before = !inCorner && toStart <= approachIdx;
      mods.shiftActive = before;
      mods.peakAhead = inCorner ? 0 : toPeak;
      let shift = plan.shiftM + H.reactionShare * (this.skill.reactionMs / 1000) * speed;
      if (plan.mistake === "lateBrake") shift += plan.size;
      mods.shiftM = shift;

      // line offset target: the turn-in error from the approach to the apex, the wide-exit push from the apex on
      const pastPeak = inCorner && fromStart > peakAt;
      let target = 0;
      if (before || (inCorner && !pastPeak)) target = plan.entryOffsetM;
      else if (pastPeak && plan.mistake === "wideExit") target = -cor.side * plan.size; // outward: away from the inside
      // keep the car on the road (an error) or a little beyond it (a mistake)
      const hw = track.halfWidthAt(idx);
      const edge = plan.mistake === "wideExit" ? H.mistakeEdgeMargin : H.entryEdgeMargin;
      const lineOff = line.offset[idx]!;
      const zones = dummyZones(track);
      let lo = Math.max(-(hw - edge), zones.lo[idx]!) - lineOff;
      let hi = Math.min(hw - edge, zones.hi[idx]!) - lineOff;
      // a parapet: the tightest room over the next 2 x offsetBlendS of road (the offset follows its target with that lag,
      // and the line can swing to the wall within it)
      const ahead = Math.ceil((speed * 2 * H.offsetBlendS) / spacing);
      for (let k = 0; k <= ahead; k++) {
        const j = (idx + k) % n;
        const w = zones.wall[j]!;
        if (w === Infinity) continue;
        lo = Math.max(lo, -w - line.offset[j]!);
        hi = Math.min(hi, w - line.offset[j]!);
      }
      this.offsetTarget = clamp(target, Math.min(lo, 0), Math.max(hi, 0));

      // a lift mistake: the throttle is lifted just before the apex
      if (plan.mistake === "lift" && !this.liftDone && !pastPeak && toPeak * spacing <= H.liftBeforePeakM) {
        this.liftLeft = plan.size;
        this.liftDone = true;
      }
    }
    this.calm = dummyZones(track).calm[idx] === 1;
    mods.offsetM += (this.offsetTarget - mods.offsetM) * lagAlpha(H.offsetBlendS, dt);
    return mods;
  }

  /** After the controller: noise, lag and rate limits turn the ideal command into the final input. Returns scratch. */
  post(ideal: InputState, dt: number, launch = false): InputState {
    const sk = this.skill;
    const out = this.out;
    // steering: ideal (with a lead that anticipates the lag, as a person does) + noise, lagged, rate limited
    const noise = this.steerNoise.step(this.rng, dt) * (this.calm ? TUNING.ai.human.calmNoise : 1);
    const tauS = sk.steerLagMs / 1000;
    const lead = (TUNING.ai.human.lagLead * tauS * (ideal.steer - this.prevIdealSteer)) / dt;
    this.prevIdealSteer = ideal.steer;
    this.steerLag += (clamp(ideal.steer + lead + noise, -1, 1) - this.steerLag) * lagAlpha(tauS, dt);
    const steer = rateLimit(
      this.steerRL,
      this.steerLag,
      sk.steerRateLimit *
        (this.mods.onIce ? TUNING.ai.ice.steerRateScale : 1) *
        (this.mods.onPuddle ? TUNING.ai.rain.steerRateScale : 1),
      dt,
    );
    this.maxSteerRate = Math.max(this.maxSteerRate, Math.abs(steer - this.steerRL) / dt);
    this.steerRL = steer;
    out.steer = steer;

    // pedals: noise on the throttle, a lift mistake, lag and rate limits; the car treats both pedals down as "hold",
    // so the output is dead-zoned and exclusive (the brake wins)
    let thr = ideal.throttle;
    const brk = ideal.brake;
    const tn = this.throttleNoise.step(this.rng, dt);
    if (brk <= 0 && !launch) thr = clamp(thr + tn, 0, 1);
    if (this.liftLeft > 0) {
      this.liftLeft -= dt;
      if (!launch) thr = 0;
    }
    const pa = lagAlpha(sk.pedalLagMs / 1000, dt);
    this.throttleLag += (thr - this.throttleLag) * pa;
    this.brakeLag += (brk - this.brakeLag) * pa;
    this.throttleRL = rateLimit(this.throttleRL, this.throttleLag, sk.pedalRateLimit, dt);
    this.brakeRL = rateLimit(this.brakeRL, this.brakeLag, sk.pedalRateLimit, dt);
    const dead = TUNING.ai.human.pedalDeadZone;
    const b = this.brakeRL > dead ? this.brakeRL : 0;
    out.brake = b;
    out.throttle = b > 0 ? 0 : this.throttleRL > dead ? this.throttleRL : 0;
    out.drift = ideal.drift;
    out.useItem = ideal.useItem;
    out.reset = ideal.reset;
    return out;
  }
}
