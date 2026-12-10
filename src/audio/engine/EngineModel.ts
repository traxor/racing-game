// Real-time procedural engine synthesizer. Pure, stateful and DOM-free: it runs in an AudioWorklet in the browser and in
// Node (probes, unit checks). Imports only ../dsp and its own folder.
//
// Source-filter model, so the exhaust resonances stay where they are while the firing rate follows the RPM (a pitched
// sample loop would slide them, the "chipmunk" artefact):
//   crank phase -> each cylinder fires at its angle (per-firing amplitude, timing jitter, misfires)
//   -> combustion pulse (shaped impulse + noise burst) into the bank's exhaust pipe (a waveguide: delay loop with a
//   damping lowpass and an open-end reflection) -> muffler body (fixed peaks + lowpass) -> two banks panned
//   -> slow AGC (so the voicing never changes the loudness), then a level from RPM and load
//   + intake roar (noise through a bandpass that opens with RPM, modulated at the firing rate), valvetrain ticks, gear
//   whine, turbo spool / whistle / blow-off, and one-shots (shift clunk, afterfire pops, starter).
import { Biquad, DelayLine, TAU, clamp, dbToGain, lerp, softClip } from "../dsp";
import type { EngineProfile } from "./profiles";

export interface EngineParams {
  rpm: number;
  /** Engine load 0..1 (torque demand): combustion strength and brightness. */
  load: number;
  /** Throttle pedal 0..1: intake roar, turbo, overrun detection. */
  throttle: number;
  /** Ignition cut (an upshift): no combustion while true. */
  ignitionCut: boolean;
  /** On the rev limiter: chopped ignition. */
  limiter: boolean;
  /** Engine part damage 0..1: misfires and a rattle. */
  damage: number;
  /** False: engine off (wrecked); false -> true plays the starter. */
  running: boolean;
  /** Doppler: scales every frequency (pulse rate, pipe and body resonances, whistle). */
  timeScale: number;
}

export type EngineEvent = "clunk" | "blowoff" | "pop" | "crackle" | "starter";

const C_SOUND = 343;
const BLOCK = 32;
/** Area of one combustion impulse (the lowpass pair turns it into a pulse of about unit height). */
const PULSE_AREA = 8;
/** Share of the combustion pulse that survives an upshift ignition cut (a real fast shift keeps a residual sound). */
const SHIFT_CUT_RESIDUAL = 0.28;
/** Exhaust level at redline on full load, as a gain on the AGC-normalised (unit RMS) exhaust signal. */
const EXH_MAX = 0.3;
const MASTER = 1;

/** One exhaust bank: combustion pulse shaping, noise burst, pipe, muffler body. */
class Bank {
  readonly lp1: Biquad;
  readonly lp2: Biquad;
  readonly body: Biquad[] = [];
  readonly bodyLp: Biquad;
  private readonly delay: DelayLine;
  private readonly g: number;
  private readonly kDamp: number;
  private dampState = 0;
  private lpState = 0;
  d = 100;
  dStep = 0;
  dTarget = 100;
  pend = 0;
  nenv = 0;
  kn = 0.5;
  private readonly nDecay: number;

  constructor(
    prof: EngineProfile,
    private readonly sr: number,
    len: number,
  ) {
    this.lp1 = new Biquad("lowpass", 800, 0.65, 0, sr);
    this.lp2 = new Biquad("lowpass", 1100, 0.6, 0, sr);
    for (const p of prof.body.peaks) this.body.push(new Biquad("peak", p.f, p.q, p.db, sr));
    this.bodyLp = new Biquad("lowpass", prof.body.lowpass, prof.body.lowpassQ, 0, sr);
    this.delay = new DelayLine(Math.ceil(((2 * 3.2) / C_SOUND) * sr * 1.8) + 8);
    this.g = prof.pipeReflect;
    this.kDamp = 1 - Math.exp((-TAU * prof.pipeDamp) / sr);
    this.nDecay = Math.exp(-1 / (0.0022 * sr));
    this.d = this.dTarget = ((2 * len) / C_SOUND) * sr;
  }

  step(noise: number): number {
    let x = this.pend;
    this.pend = 0;
    x = this.lp2.process(this.lp1.process(x));
    this.nlpUpdate(noise);
    x += this.lpState;
    // pipe: delay loop, damped, open-end reflection
    this.d += this.dStep;
    const y = this.delay.read(this.d);
    this.dampState += (y - this.dampState) * this.kDamp;
    const v = x + this.g * this.dampState;
    this.delay.write(v);
    let o = v;
    for (let i = 0; i < this.body.length; i++) o = this.body[i]!.process(o);
    return this.bodyLp.process(o);
  }

  private nlpUpdate(noise: number): void {
    this.lpState += (noise * this.nenv - this.lpState) * this.kn;
    this.nenv *= this.nDecay;
    if (this.nenv < 1e-9) this.nenv = 0;
  }

  /** Control rate: where the pipe delay is heading (it glides to it over the block). */
  setDelay(len: number, ts: number): void {
    this.dTarget = ((2 * len) / C_SOUND) * (this.sr / Math.max(0.5, ts));
    this.dStep = (this.dTarget - this.d) / BLOCK;
  }
}

export class EngineModel {
  private readonly p: EngineProfile;
  private readonly nBanks: number;
  private readonly banks: Bank[] = [];
  private readonly cylGain: Float32Array;
  private readonly angles: Float64Array;
  private readonly slotBank: Uint8Array;
  private ns: number;

  // targets
  private tRpm: number;
  private tLoad = 0.3;
  private tThr = 0;
  private tTs = 1;
  private damage = 0;
  private running = true;
  private cutReq = false;
  private limiterReq = false;
  // smoothed
  private rpmS: number;
  private loadS = 0.3;
  private thrS = 0;
  private tsS = 1;
  private cutS = 0;
  private runG = 1;
  private readonly kRpm: number;
  private readonly kLoad: number;
  private readonly kThr: number;
  private readonly kTs: number;
  private readonly kCutUp: number;
  private readonly kCutDown: number;
  private readonly kRun: number;
  private readonly kA: number;
  // crank
  private phase = 0;
  private baseCycle = 0;
  private idx = 0;
  private nextFire: number;
  private wob = 0;
  private readonly wobA: number;
  private readonly wobNorm: number;
  // level control
  private ms = 0.01;
  private gainS = 1;
  private gainT = 1;
  private readonly kG: number;
  private agcTau = 0.15;
  private warm = 0.5;
  private aExhT = 0.1;
  private aExhS = 0.1;
  private aIntT = 0;
  private aIntS = 0;
  private tickAmp = 0;
  private whineAmp = 0;
  private blk = 0;
  private lastTs = -1;
  private fadeIn = 0;
  private readonly kFade: number;
  // intake
  private readonly bpL: Biquad;
  private readonly bpR: Biquad;
  private readonly dcL: Biquad;
  private readonly dcR: Biquad;
  // mech
  private readonly tickBp: Biquad;
  private tickAcc = 0;
  private tickEnv = 0;
  private whinePh = 0;
  private rattleBp: Biquad;
  private rattlePh = 0;
  // turbo
  private spool = 0;
  private thrPeak = 0;
  private blowCool = 0;
  private whistlePh = 0;
  private readonly whooshBp: Biquad;
  private readonly blowBp: Biquad;
  private blowT = -1;
  private blowAmp = 0;
  // events
  private clT = -1;
  private clAmp = 0;
  private clPh = 0;
  private readonly clBp: Biquad;
  private popT = -1;
  private popAmp = 0;
  private popPh = 0;
  private crackleT = 0;
  private crackleAmp = 0;
  private liftT = 0;
  private limPh = 0;
  private prevLimCut = false;
  private prevCutReq = false;
  private startT = -1;
  private starterPh = 0;
  private cutNow = false;
  /** Full stop of combustion (stalled / not running / limiter chop); an upshift cut alone keeps `SHIFT_CUT_RESIDUAL`. */
  private hardCut = false;

  constructor(
    profile: EngineProfile,
    readonly sampleRate: number,
    seed = 1,
  ) {
    const sr = sampleRate;
    this.p = profile;
    this.nBanks = profile.fire.some((s) => s.bank === 1) ? 2 : 1;
    for (let b = 0; b < this.nBanks; b++) this.banks.push(new Bank(profile, sr, profile.pipeLen[b]!));
    this.ns = Math.imul((seed | 0) ^ 0x9e3779b9, 2654435761) | 0 || 1;
    for (let i = 0; i < 8; i++) this.rnd();
    const n = profile.fire.length;
    this.cylGain = new Float32Array(n);
    this.angles = new Float64Array(n);
    this.slotBank = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      this.cylGain[i] = 1 + profile.pulse.cylSpread * this.gauss();
      this.angles[i] = profile.fire[i]!.angle;
      this.slotBank[i] = profile.fire[i]!.bank;
    }
    this.tRpm = this.rpmS = profile.idleRpm;
    this.nextFire = this.angles[0]!;
    const k = (tau: number): number => 1 - Math.exp(-1 / (tau * sr));
    this.kRpm = k(0.02);
    this.kLoad = k(0.04);
    this.kThr = k(0.03);
    this.kTs = k(0.03);
    this.kCutUp = k(0.004);
    this.kCutDown = k(0.012);
    this.kRun = k(0.1);
    this.kA = k(0.012);
    this.kG = k(0.006);
    this.kFade = k(0.015);
    const aw = Math.exp((-TAU * 3.5) / sr);
    this.wobA = aw;
    this.wobNorm = 1 / Math.sqrt((1 - aw) / (1 + aw) / 3);
    this.bpL = new Biquad("bandpass", 800, 1, 0, sr);
    this.bpR = new Biquad("bandpass", 800, 1, 0, sr);
    this.dcL = new Biquad("highpass", 25, 0.707, 0, sr);
    this.dcR = new Biquad("highpass", 25, 0.707, 0, sr);
    this.tickBp = new Biquad("bandpass", 3300, 2.5, 0, sr);
    this.rattleBp = new Biquad("bandpass", 1500, 1.2, 0, sr);
    this.whooshBp = new Biquad("bandpass", 2800, 1.1, 0, sr);
    this.blowBp = new Biquad("bandpass", 4000, 0.9, 0, sr);
    this.clBp = new Biquad("bandpass", 650, 1, 0, sr);
    this.control();
    this.blk = BLOCK;
  }

  setParams(q: Partial<EngineParams>): void {
    if (q.rpm !== undefined) this.tRpm = clamp(q.rpm, 0, 20000);
    if (q.load !== undefined) this.tLoad = clamp(q.load, 0, 1);
    if (q.throttle !== undefined) this.tThr = clamp(q.throttle, 0, 1);
    if (q.timeScale !== undefined) this.tTs = clamp(q.timeScale, 0.5, 2);
    if (q.damage !== undefined) this.damage = clamp(q.damage, 0, 1);
    if (q.ignitionCut !== undefined) this.cutReq = q.ignitionCut;
    if (q.limiter !== undefined) this.limiterReq = q.limiter;
    if (q.running !== undefined) {
      if (q.running && !this.running) this.trigger("starter");
      this.running = q.running;
    }
  }

  trigger(kind: EngineEvent, intensity = 1): void {
    const a = clamp(intensity, 0, 1.5);
    switch (kind) {
      case "clunk":
        this.clT = 0;
        this.clAmp = a;
        this.clPh = 0;
        break;
      case "blowoff":
        if (this.p.turbo) {
          this.blowT = 0;
          this.blowAmp = a;
          this.spool *= 0.45;
        }
        break;
      case "pop":
        this.pop(a);
        break;
      case "crackle":
        this.crackleT = 0.28 + 0.2 * a;
        this.crackleAmp = a;
        break;
      case "starter":
        this.startT = 0;
        break;
    }
  }

  /** Mono render (the two banks mixed). */
  render(out: Float32Array, offset: number, n: number): void {
    this.run(n, out, null, offset);
  }

  /** Stereo render: bank A leans left, bank B right by `profile.bankSpread` (one-bank engines: centred). */
  renderStereo(l: Float32Array, r: Float32Array, offset: number, n: number): void {
    this.run(n, l, r, offset);
  }

  /** Current spool state 0..1 (turbo classes), for debug. */
  get spoolLevel(): number {
    return this.spool;
  }

  private rnd(): number {
    let x = this.ns;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.ns = x;
    return (x >>> 0) / 2147483648 - 1;
  }

  private rnd01(): number {
    return (this.rnd() + 1) * 0.5;
  }

  private gauss(): number {
    return this.rnd() + this.rnd() + this.rnd();
  }

  private pop(a: number): void {
    const b = this.nBanks === 2 && this.rnd() > 0 ? 1 : 0;
    const bank = this.banks[b]!;
    bank.pend += PULSE_AREA * 5 * a;
    bank.nenv += 2.2 * a;
    this.popT = 0;
    this.popAmp = a;
  }

  private fire(i: number): void {
    const startU = this.startT >= 0 && this.startT < 0.7 ? clamp((this.startT - 0.3) / 0.4, 0, 1) : 1;
    if (this.hardCut) return;
    const d = this.damage;
    const mis = d > 0 ? Math.pow(d, 1.3) * 0.5 : 0;
    const startMis = startU < 1 ? 0.55 * (1 - startU) : 0;
    if ((mis > 0 || startMis > 0) && this.rnd01() < mis + startMis) {
      const bank = this.banks[this.slotBank[i]! < this.nBanks ? this.slotBank[i]! : 0]!;
      bank.pend += PULSE_AREA * 0.1; // unburnt charge: a faint thump
      return;
    }
    const v = 1 + this.p.pulse.spread * (1 + 3 * d) * this.gauss();
    // a fast automatic shift cuts the torque, not the sound: weak combustion keeps the exhaust ringing (about -10 dB)
    const amp = this.cylGain[i]! * v * (this.cutReq ? SHIFT_CUT_RESIDUAL : 1);
    const bank = this.banks[this.slotBank[i]! < this.nBanks ? this.slotBank[i]! : 0]!;
    bank.pend += PULSE_AREA * amp;
    bank.nenv +=
      this.p.pulse.noise *
      (0.3 + 0.7 * this.loadS) *
      (0.6 + 0.4 * Math.abs(v)) *
      0.75 *
      (this.cutReq ? SHIFT_CUT_RESIDUAL : 1);
  }

  /** Control-rate update (every BLOCK samples): filter coefficients, levels, turbo, afterfire timing. */
  private control(): void {
    const p = this.p;
    const sr = this.sampleRate;
    const dtB = BLOCK / sr;
    const ts = this.tsS;
    const rn = clamp((this.rpmS - p.idleRpm) / (p.redlineRpm - p.idleRpm), 0, 1.15);
    const ff = (this.rpmS / 120) * p.cylinders * ts;
    this.agcTau = clamp(7 / Math.max(10, ff), 0.07, 0.4);

    const loadK = 0.5 + 0.5 * this.loadS;
    const fc = lerp(p.pulse.lowHz, p.pulse.highHz, Math.pow(rn, 0.8)) * loadK * ts;
    const knc = 1 - Math.exp((-TAU * lerp(2200, 5500, rn) * ts) / sr);
    for (const b of this.banks) {
      b.lp1.set(fc, 0.65);
      b.lp2.set(fc * 1.35, 0.6);
      b.kn = knc;
    }
    if (Math.abs(ts - this.lastTs) > 0.002) {
      this.lastTs = ts;
      for (const b of this.banks) {
        for (let i = 0; i < b.body.length; i++)
          b.body[i]!.set(p.body.peaks[i]!.f * ts, p.body.peaks[i]!.q, p.body.peaks[i]!.db);
        b.bodyLp.set(p.body.lowpass * ts, p.body.lowpassQ);
      }
    }
    for (let i = 0; i < this.banks.length; i++) this.banks[i]!.setDelay(p.pipeLen[i]!, ts);

    // levels
    const aRpm = dbToGain(p.idleDb * (1 - Math.pow(Math.min(rn, 1), 0.85)));
    const aLoad = lerp(0.42, 1, Math.pow(this.loadS, 0.75));
    this.aExhT = EXH_MAX * aRpm * aLoad;
    const thrE = 0.1 + 0.9 * Math.pow(this.thrS, 1.2);
    const rn2 = Math.pow(Math.min(rn, 1.1), 1.6);
    this.aIntT = p.intake.gain * thrE * (0.12 + 0.88 * rn2) * (0.55 + 0.45 * aRpm);
    this.tickAmp = p.mech.tick * (0.15 + 0.85 * Math.pow(Math.min(rn, 1), 1.2));
    this.whineAmp = p.mech.whine * (0.1 + 0.9 * Math.min(rn, 1)) * (0.6 + 0.4 * this.loadS);
    const fi = lerp(p.intake.lowHz, p.intake.highHz, Math.min(rn, 1)) * ts * (0.8 + 0.4 * this.thrS);
    this.bpL.set(fi, p.intake.q);
    this.bpR.set(fi * 1.04, p.intake.q);

    // turbo
    const tb = p.turbo;
    if (tb) {
      const spoolT = this.loadS * Math.sqrt(this.thrS) * clamp((rn - 0.12) / 0.5, 0, 1);
      const tau = spoolT > this.spool ? tb.spoolUp : tb.spoolDown;
      this.spool += (spoolT - this.spool) * (1 - Math.exp(-dtB / tau));
      this.thrPeak = Math.max(this.tThr, this.thrPeak * Math.exp(-dtB / 0.6));
      this.blowCool -= dtB;
      if (this.tThr < 0.15 && this.thrPeak > 0.6 && this.spool > 0.4 && this.blowCool <= 0 && this.running) {
        this.trigger("blowoff", this.spool);
        this.thrPeak = 0;
        this.blowCool = 0.6;
      }
      this.whooshBp.set(lerp(2200, 3800, this.spool) * ts, 1.1);
    } else this.spool = 0;
    if (this.blowT >= 0) this.blowBp.set(lerp(5200, 1900, clamp(this.blowT / 0.3, 0, 1)) * ts, 0.9);

    // afterfire on overrun
    const overrun = this.tThr < 0.08 && this.loadS < 0.25 && this.rpmS > 3000 && this.running && !this.cutNow;
    if (overrun) {
      this.liftT += dtB;
      if (this.liftT > 0.06) {
        const rate =
          p.crackle * 11 * clamp((this.rpmS - 3000) / 3500, 0, 1) * (0.12 + 0.88 * Math.exp(-this.liftT / 1.7));
        if (this.rnd01() < rate * dtB) this.pop((0.4 + 0.6 * this.rnd01()) * (0.5 + 0.5 * p.crackle));
      }
    } else this.liftT = 0;
    if (this.crackleT > 0) {
      this.crackleT -= dtB;
      if (this.rnd01() < 26 * dtB) this.pop(this.crackleAmp * (0.3 + 0.7 * this.rnd01()) * (0.5 + 0.5 * p.crackle));
    }

    // limiter chop
    if (this.limiterReq && this.running) {
      this.limPh += dtB * 15;
      if (this.limPh >= 1) this.limPh -= 1;
    } else this.limPh = 0.99;
    const limCut = this.limiterReq && this.running && this.limPh < 0.45;
    if (limCut && !this.prevLimCut && this.rnd01() < p.limiterSpit) this.pop(0.35 + 0.3 * this.rnd01());
    this.prevLimCut = limCut;
    if (this.prevCutReq && !this.cutReq && this.rnd01() < p.crackle * 0.55) this.pop(0.45);
    this.prevCutReq = this.cutReq;
    this.hardCut = !this.running || limCut;
    this.cutNow = this.hardCut || this.cutReq;

    if (this.blowT >= 0) this.blowT += dtB;
    if (this.blowT > 0.6) this.blowT = -1;
    if (this.startT >= 0) {
      this.startT += dtB;
      if (this.startT > 0.8) this.startT = -1;
    }
    this.warm = Math.max(0, this.warm - dtB);
    // AGC gain for the next block (held during a cut and in the first moments of a start)
    this.gainT = 1 / (Math.sqrt(this.ms) + 0.003);
  }

  private run(n: number, L: Float32Array, R: Float32Array | null, off: number): void {
    const p = this.p;
    const sr = this.sampleRate;
    const dt = 1 / sr;
    const banks = this.banks;
    const b0 = banks[0]!;
    const b1 = banks[1] ?? null;
    const spread = this.nBanks === 2 ? p.bankSpread : 0;
    const wCross = 1 - spread;
    const nCyl = p.cylinders;
    const nSlots = this.angles.length;
    const tb = p.turbo;
    const wobGain = p.idleWobble;
    for (let i = 0; i < n; i++) {
      if (--this.blk <= 0) {
        this.control();
        this.blk = BLOCK;
      }
      this.rpmS += (this.tRpm - this.rpmS) * this.kRpm;
      this.loadS += (this.tLoad - this.loadS) * this.kLoad;
      this.thrS += (this.tThr - this.thrS) * this.kThr;
      this.tsS += (this.tTs - this.tsS) * this.kTs;
      this.cutS += ((this.cutNow ? 1 : 0) - this.cutS) * (this.cutNow ? this.kCutUp : this.kCutDown);
      this.runG += ((this.running ? 1 : 0) - this.runG) * this.kRun;
      this.aExhS += (this.aExhT - this.aExhS) * this.kA;
      this.aIntS += (this.aIntT - this.aIntS) * this.kA;
      this.gainS += (this.gainT - this.gainS) * this.kG;
      this.fadeIn += (1 - this.fadeIn) * this.kFade;

      // crank
      const rn = clamp((this.rpmS - p.idleRpm) / (p.redlineRpm - p.idleRpm), 0, 1);
      this.wob = this.wobA * this.wob + (1 - this.wobA) * this.rnd();
      let rpmEff = this.rpmS * (1 + (wobGain * (1 - rn) * (1 - rn) + 0.0018) * this.wob * this.wobNorm * 0.5);
      if (this.startT >= 0 && this.startT < 0.7) {
        const u = clamp((this.startT - 0.3) / 0.4, 0, 1);
        rpmEff = lerp(190, rpmEff, u * u * (3 - 2 * u));
      }
      this.phase += (rpmEff / 120) * this.tsS * dt;
      while (this.phase >= this.nextFire) {
        this.fire(this.idx);
        this.idx++;
        if (this.idx >= nSlots) {
          this.idx = 0;
          this.baseCycle++;
        }
        this.nextFire = this.baseCycle + this.angles[this.idx]! + p.pulse.jitter * this.rnd();
      }

      // exhaust
      const nz = this.rnd();
      const a = b0.step(nz);
      const b = b1 ? b1.step(this.rnd()) : 0;
      let mL: number;
      let mR: number;
      if (b1) {
        mL = a + wCross * b;
        mR = wCross * a + b;
      } else mL = mR = a;
      // AGC level estimate (clamped input so a pop does not duck the engine; frozen in a cut)
      if (!this.cutNow) {
        const m = Math.abs(mL + mR) * 0.5;
        const lim = 3 * Math.sqrt(this.ms) + 0.02;
        const x = m > lim ? lim : m;
        const tau = this.warm > 0 ? this.agcTau * 0.2 : this.agcTau;
        this.ms += (x * x - this.ms) * (1 - Math.exp(-dt / tau));
      }
      const ex = this.aExhS * this.gainS;
      let oL = mL * ex;
      let oR = mR * ex;

      // intake roar, modulated at the firing rate
      const fph = this.phase * nCyl;
      const am = 1 - p.intake.am * 0.5 * (1 - Math.cos(TAU * fph));
      const aI = this.aIntS * am * (1 - 0.6 * this.cutS);
      oL += this.bpL.process(this.rnd()) * aI;
      oR += this.bpR.process(this.rnd()) * aI;

      // mechanical: valve ticks, gear whine, damage rattle
      let mono = 0;
      this.tickAcc += (rpmEff / 60) * nCyl * this.tsS * dt;
      if (this.tickAcc >= 1) {
        this.tickAcc -= 1;
        this.tickEnv = this.tickAmp * (0.5 + this.rnd01());
      }
      const mechK = 1 - 0.5 * this.cutS; // gear whine and valve noise fall with the torque
      mono += this.tickBp.process(this.tickEnv) * 3 * mechK;
      this.tickEnv = 0;
      this.whinePh += TAU * (rpmEff / 60) * p.mech.whineRatio * this.tsS * dt;
      if (this.whinePh > TAU) this.whinePh -= TAU;
      mono += (Math.sin(this.whinePh) * this.whineAmp + Math.sin(this.whinePh * 2) * this.whineAmp * 0.3) * mechK;
      if (this.damage > 0.05 && this.running) {
        this.rattlePh += dt * (9 + 5 * this.rnd01());
        const gate = Math.max(0, Math.sin(TAU * this.rattlePh * 1.3)) * (0.5 + 0.5 * this.rnd01());
        mono += this.rattleBp.process(this.rnd()) * this.damage * 0.055 * gate * (0.3 + 0.7 * (1 - this.cutS));
      }

      // turbo
      if (tb) {
        if (this.spool > 0.02) {
          this.whistlePh += TAU * lerp(tb.whistleLowHz, tb.whistleHighHz, this.spool) * this.tsS * dt;
          if (this.whistlePh > TAU) this.whistlePh -= TAU;
          const g = tb.whistleGain * Math.pow(this.spool, 1.6) * (1 - 0.85 * this.cutS);
          mono += Math.sin(this.whistlePh) * g + Math.sin(this.whistlePh * 1.5) * g * 0.18;
          mono += this.whooshBp.process(this.rnd()) * g * 2.2;
        }
        if (this.blowT >= 0) {
          const t = this.blowT;
          const env = Math.exp(-t / 0.085) * Math.min(1, t / 0.004);
          const flutter = 1 - 0.35 * (t < 0.22 ? 0.5 - 0.5 * Math.cos(TAU * 26 * t) : 0);
          mono += this.blowBp.process(this.rnd()) * env * flutter * this.blowAmp * tb.blow * 0.55;
          this.blowT += dt;
        }
      }

      // one-shots
      if (this.clT >= 0) {
        const t = this.clT;
        this.clPh += TAU * p.clunk.pitch * (1 + 0.7 * Math.exp(-t / 0.03)) * dt;
        let c = Math.sin(this.clPh) * Math.exp(-t / 0.05) * 0.5;
        c += this.clBp.process(this.rnd()) * Math.exp(-t / 0.007) * 1.4;
        c +=
          (Math.sin(TAU * 1180 * t) * 0.22 * Math.exp(-t / 0.03) +
            Math.sin(TAU * 1930 * t) * 0.14 * Math.exp(-t / 0.02)) *
          Math.min(1, t / 0.0008);
        mono += c * this.clAmp * p.clunk.gain * 0.5;
        this.clT += dt;
        if (this.clT > 0.3) this.clT = -1;
      }
      if (this.popT >= 0) {
        const t = this.popT;
        this.popPh += TAU * 105 * (1 + 0.5 * Math.exp(-t / 0.02)) * dt;
        mono += Math.sin(this.popPh) * Math.exp(-t / 0.03) * 0.2 * this.popAmp;
        this.popT += dt;
        if (this.popT > 0.2) this.popT = -1;
      }
      if (this.startT >= 0 && this.startT < 0.6) {
        const t = this.startT;
        this.starterPh += TAU * (75 + 110 * t) * dt;
        const s = Math.sin(this.starterPh);
        mono +=
          (s + 0.4 * Math.sin(this.starterPh * 7.3) * (0.6 + 0.4 * s)) * 0.035 * Math.min(1, t / 0.05) * (1 - t / 0.6);
      }

      const g = this.runG * this.fadeIn * MASTER;
      oL = softClip(this.dcL.process((oL + mono) * g)) * 0.92;
      if (R) {
        oR = softClip(this.dcR.process((oR + mono) * g)) * 0.92;
        L[off + i] = oL;
        R[off + i] = oR;
      } else {
        // keep the right filter state moving so mono and stereo renders stay consistent
        oR = softClip(this.dcR.process((oR + mono) * g)) * 0.92;
        L[off + i] = (oL + oR) * 0.5;
      }
    }
  }
}
