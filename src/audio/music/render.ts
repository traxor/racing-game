// Music renderer: Song -> stems, with Web Audio's OfflineAudioContext (native oscillators, biquads, waveshapers, a
// convolution reverb on a procedurally generated impulse response, delays, gain automation for the sidechain pump).
// Browser only at run time (the composer and the pure helpers here are Node-testable). Rendering is async and runs off
// the main thread; only the node graph construction happens on it, in short slices that yield between frames.
//
// Loops: a stem renders `loop + tail` seconds from events scheduled only inside the loop; the tail (reverb and release
// ringing past the end) is folded onto the head, so the last sample flows into the first with no crossfade and no click.
import { rng } from "../dsp";
import { loopSamples, sectionEnergy } from "./composer";
import { MUSIC_SAMPLE_RATE } from "./styles";
import {
  clapSample,
  cymbalSample,
  hatSample,
  kickSample,
  percSample,
  snareSample,
  tomSample,
  VARIANTS,
  velBin,
  VEL_BINS,
} from "./drumSamples";
import { midiToHz } from "./theory";
import type { Ev, MusicStyle, Song } from "./types";

export const LOOP_TAIL_SECONDS = 3.2;
export const ONE_SHOT_TAIL_SECONDS = 3.5;

export interface RenderOptions {
  sr?: number;
  signal?: AbortSignal;
  /** Yield to the main thread while building the graph (default true). */
  yieldToMain?: boolean;
}
export interface RenderedSong {
  id: string;
  sr: number;
  /** Frames per stem (a loop: exactly the bars at the tempo; a one-shot: length + tail). */
  length: number;
  loop: boolean;
  seconds: number;
  bpm: number;
  stemNames: string[];
  /** stems[stem][channel] */
  stems: Float32Array[][];
  renderMs: number;
  /** Per stem: ms spent building the node graph on the main thread, and ms in startRendering. */
  buildMs: number[];
  audioMs: number[];
}

// ------------------------------------------------------------------------------------------------ pure helpers

/** Procedural stereo reverb impulse response (exponential noise decay that darkens over time, a few early taps). */
export function makeImpulse(sr: number, seconds: number, damp: number, seed: number): Float32Array[] {
  const n = Math.max(2, Math.round(seconds * sr));
  const out: Float32Array[] = [];
  for (let ch = 0; ch < 2; ch++) {
    const r = rng(seed * 7 + ch * 131);
    const buf = new Float32Array(n);
    const pre = Math.round(0.011 * sr);
    let lp = 0;
    for (let i = pre; i < n; i++) {
      const t = (i - pre) / sr;
      const env = Math.exp((-6.9 * t) / seconds);
      const a = 1 - damp * 0.85 * Math.min(1, (t / seconds) * 1.6) - 0.12;
      lp += (r() * 2 - 1 - lp) * Math.max(0.04, a);
      buf[i] = lp * env;
    }
    for (const [dt, g] of [
      [0.019, 0.5],
      [0.031, 0.35],
      [0.047, 0.25],
    ] as const) {
      const k = Math.round((dt + ch * 0.004) * sr);
      if (k < n) buf[k]! += g * (ch ? -1 : 1);
    }
    out.push(buf);
  }
  return out;
}

/** tanh saturation curve normalised to unit gain at the rails. */
export function satCurve(k: number, size = 1024): Float32Array<ArrayBuffer> {
  const c = new Float32Array(size);
  const norm = Math.tanh(k);
  for (let i = 0; i < size; i++) c[i] = Math.tanh(k * ((i / (size - 1)) * 2 - 1)) / norm;
  return c;
}

const DUCK_RATE = 1000;
/** Sidechain gain curve (1 = open) sampled at 1 kHz: a quick dip at every kick and an exponential recovery. */
export function duckCurve(
  kicks: readonly number[],
  depth: number,
  release: number,
  seconds: number,
): Float32Array<ArrayBuffer> {
  const n = Math.ceil(seconds * DUCK_RATE) + 2;
  const c = new Float32Array(n).fill(1);
  const tc = release * 0.38;
  for (const tk of kicks) {
    const i0 = Math.max(0, Math.floor(tk * DUCK_RATE));
    const span = Math.ceil(release * 2.4 * DUCK_RATE);
    for (let k = 0; k < span; k++) {
      const i = i0 + k;
      if (i >= n) break;
      const tau = i / DUCK_RATE - tk;
      if (tau < 0) continue;
      const v = tau < 0.005 ? 1 - depth * (tau / 0.005) : 1 - depth * Math.exp(-(tau - 0.005) / tc);
      if (v < c[i]!) c[i] = v;
    }
  }
  return c;
}

/** Kick times (seconds) used for ducking, with the head's kicks repeated after the loop end so the folded tail ducks too. */
export function kickTimes(song: Song, totalSeconds: number): number[] {
  const beat = 60 / song.bpm;
  const base = song.events.filter((e) => e.inst === "kick").map((e) => e.t * beat);
  if (!song.loop) return base;
  const loopSec = song.seconds;
  const out = base.slice();
  for (const t of base) if (t + loopSec < totalSeconds) out.push(t + loopSec);
  return out;
}

// ------------------------------------------------------------------------------------------------ the rig

type Group = "bass" | "pad" | "arp" | "lead" | "power";
interface Bus {
  inp: GainNode;
  duck: GainNode;
}

class Rig {
  readonly master: GainNode;
  readonly drums: GainNode;
  readonly hatBus: GainNode;
  readonly cymBus: GainNode;
  readonly clapBus: GainNode;
  readonly kickIn: GainNode;
  readonly snareBus: GainNode;
  readonly tomBus: GainNode;
  readonly percBus: GainNode;
  readonly hatPan: [GainNode, GainNode];
  readonly percPan: [GainNode, GainNode];
  private readonly samples = new Map<string, AudioBuffer>();
  private hatCount = 0;
  readonly fx: GainNode;
  readonly reverbSend: GainNode;
  readonly delaySend: GainNode;
  readonly noise: AudioBuffer;
  readonly padFilter: BiquadFilterNode;
  readonly bus = {} as Record<Group, Bus>;
  readonly powerIn: WaveShaperNode;
  lfo: GainNode | null = null;
  bassLfo: GainNode | null = null;
  private readonly rand: () => number;

  constructor(
    readonly ctx: OfflineAudioContext,
    readonly song: Song,
    readonly style: MusicStyle,
    stem: number,
    readonly totalSeconds: number,
  ) {
    const sd = style.sound;
    const sr = ctx.sampleRate;
    const beat = 60 / song.bpm;
    this.rand = rng(style.seed + stem * 977);
    // noise
    const nl = sr * 2;
    this.noise = ctx.createBuffer(1, nl, sr);
    const nd = new Float32Array(nl);
    const nr = rng(4242 + stem);
    for (let i = 0; i < nl; i++) nd[i] = nr() * 2 - 1;
    this.noise.copyToChannel(nd, 0);

    // master: soft clip glue into the destination
    this.master = ctx.createGain();
    this.master.gain.value = sd.mix.master;
    const clip = ctx.createWaveShaper();
    clip.curve = satCurve(1.15);
    this.master.connect(clip).connect(ctx.destination);

    // reverb and ping-pong delay sends
    this.reverbSend = ctx.createGain();
    const rhp = ctx.createBiquadFilter();
    rhp.type = "highpass";
    rhp.frequency.value = 260;
    const rlp = ctx.createBiquadFilter();
    rlp.type = "lowpass";
    rlp.frequency.value = 7500;
    const conv = ctx.createConvolver();
    const ir = makeImpulse(sr, sd.reverbSeconds, sd.reverbDamp, style.seed);
    const irBuf = ctx.createBuffer(2, ir[0]!.length, sr);
    irBuf.copyToChannel(ir[0]! as Float32Array<ArrayBuffer>, 0);
    irBuf.copyToChannel(ir[1]! as Float32Array<ArrayBuffer>, 1);
    conv.buffer = irBuf;
    const rret = ctx.createGain();
    rret.gain.value = 0.9;
    this.reverbSend.connect(rhp).connect(rlp).connect(conv).connect(rret).connect(this.master);

    this.delaySend = ctx.createGain();
    const dl = ctx.createDelay(2);
    const dr = ctx.createDelay(2);
    dl.delayTime.value = beat * sd.leadDelayBeats;
    dr.delayTime.value = beat * sd.leadDelayBeats;
    const fbA = ctx.createGain();
    const fbB = ctx.createGain();
    fbA.gain.value = sd.leadDelayFeedback;
    fbB.gain.value = sd.leadDelayFeedback;
    const dlp = ctx.createBiquadFilter();
    dlp.type = "lowpass";
    dlp.frequency.value = 3800;
    const pl = ctx.createStereoPanner();
    pl.pan.value = -0.75;
    const pr = ctx.createStereoPanner();
    pr.pan.value = 0.75;
    this.delaySend.connect(dlp).connect(dl);
    dl.connect(pl).connect(this.master);
    dl.connect(fbA).connect(dr);
    dr.connect(pr).connect(this.master);
    dr.connect(fbB).connect(dl);

    // drums: buffer one-shots (drumSamples.ts) into per-kind buses
    this.drums = ctx.createGain();
    this.drums.connect(this.master);
    const bus = (level: number, rev: number, hpHz = 0): GainNode => {
      const g = ctx.createGain();
      g.gain.value = level;
      let tail: AudioNode = g;
      if (hpHz > 0) {
        const hp = ctx.createBiquadFilter();
        hp.type = "highpass";
        hp.frequency.value = hpHz;
        g.connect(hp);
        tail = hp;
      }
      tail.connect(this.drums);
      if (rev > 0) {
        const r = ctx.createGain();
        r.gain.value = rev;
        tail.connect(r).connect(this.reverbSend);
      }
      return g;
    };
    this.kickIn = bus(sd.mix.kick, 0);
    this.snareBus = bus(sd.mix.snare, 0.32);
    this.clapBus = bus(sd.mix.clap, 0.4);
    this.tomBus = bus(sd.mix.tom, 0.2);
    this.cymBus = bus(sd.mix.cym, 0.22, 3200);
    const panned = (g: GainNode): [GainNode, GainNode] => {
      const l = ctx.createStereoPanner();
      l.pan.value = -0.3;
      const r = ctx.createStereoPanner();
      r.pan.value = 0.3;
      const li = ctx.createGain();
      const ri = ctx.createGain();
      li.connect(l).connect(g);
      ri.connect(r).connect(g);
      return [li, ri];
    };
    this.hatBus = bus(sd.mix.hats, 0, sd.hatCut);
    this.hatPan = panned(this.hatBus);
    this.percBus = bus(sd.mix.perc, 0.1);
    this.percPan = panned(this.percBus);
    this.fx = ctx.createGain();
    this.fx.gain.value = sd.mix.fx;
    this.fx.connect(this.master);
    const fxRev = ctx.createGain();
    fxRev.gain.value = 0.45;
    this.fx.connect(fxRev).connect(this.reverbSend);

    // synth groups, each with its sidechain duck gain and sends
    const kicks = kickTimes(song, totalSeconds);
    const mk = (g: Group, depth: number, rev: number, del: number): GainNode => {
      const inp = ctx.createGain();
      const duck = ctx.createGain();
      inp.connect(duck);
      duck.gain.setValueCurveAtTime(duckCurve(kicks, depth, sd.duck.release, totalSeconds), 0, totalSeconds);
      duck.connect(this.master);
      if (rev > 0) {
        const s = ctx.createGain();
        s.gain.value = rev;
        duck.connect(s).connect(this.reverbSend);
      }
      if (del > 0) {
        const s = ctx.createGain();
        s.gain.value = del;
        duck.connect(s).connect(this.delaySend);
      }
      this.bus[g] = { inp, duck };
      return inp;
    };
    // bass: saturation, a sub-cleaning highpass
    const bassIn = mk("bass", sd.duck.bass, 0, 0);
    const bsat = ctx.createWaveShaper();
    bsat.curve = satCurve(sd.bassDrive);
    const bhp = ctx.createBiquadFilter();
    bhp.type = "highpass";
    bhp.frequency.value = 28;
    this.bus.bass.inp.gain.value = sd.mix.bass;
    bassIn.disconnect();
    this.bus.bass.inp.connect(bsat).connect(bhp).connect(this.bus.bass.duck);
    // pad: a lowpass that opens and closes with the section energy
    this.padFilter = ctx.createBiquadFilter();
    this.padFilter.type = "lowpass";
    this.padFilter.Q.value = 0.9;
    const padIn = mk("pad", sd.duck.pad, 0.3, 0);
    padIn.gain.value = sd.mix.pad;
    this.padFilter.connect(padIn);
    const steps = Math.ceil(song.beats * 4);
    const curve = new Float32Array(Math.max(2, steps));
    for (let i = 0; i < curve.length; i++) {
      const e = Math.min(1, Math.max(0, (sectionEnergy(song.sections, i / 4) - 0.3) / 0.8));
      curve[i] = sd.padClosed + (sd.padOpen - sd.padClosed) * Math.pow(e, 1.3);
    }
    this.padFilter.frequency.setValueCurveAtTime(curve, 0, song.seconds);
    const arpIn = mk("arp", sd.duck.arp, 0.18, 0.3);
    arpIn.gain.value = sd.mix.arp;
    const leadIn = mk("lead", sd.duck.lead, 0.28, 0.38);
    leadIn.gain.value = sd.mix.lead;
    // power chords: heavy saturation into a cabinet-ish EQ, widened with a short Haas delay
    const powIn = mk("power", sd.duck.power, 0.12, 0);
    powIn.disconnect();
    this.powerIn = ctx.createWaveShaper();
    this.powerIn.curve = satCurve(sd.powerDrive);
    this.powerIn.oversample = "2x";
    const phpf = ctx.createBiquadFilter();
    phpf.type = "highpass";
    phpf.frequency.value = 85;
    const pmid = ctx.createBiquadFilter();
    pmid.type = "peaking";
    pmid.frequency.value = 1100;
    pmid.gain.value = 3;
    const plp = ctx.createBiquadFilter();
    plp.type = "lowpass";
    plp.frequency.value = sd.powerCutoff;
    plp.Q.value = 0.8;
    this.bus.power.inp.gain.value = sd.mix.power;
    this.bus.power.inp.connect(this.powerIn);
    this.powerIn.connect(phpf).connect(pmid).connect(plp);
    const hl = ctx.createStereoPanner();
    hl.pan.value = -0.6;
    const hr = ctx.createStereoPanner();
    hr.pan.value = 0.6;
    const hd = ctx.createDelay(0.1);
    hd.delayTime.value = 0.017;
    plp.connect(hl).connect(this.bus.power.duck);
    plp.connect(hd).connect(hr).connect(this.bus.power.duck);

    if (song.events.some((e) => e.inst === "lead")) {
      const lfo = ctx.createOscillator();
      lfo.frequency.value = 5.3;
      this.lfo = ctx.createGain();
      this.lfo.gain.value = sd.leadVibrato;
      lfo.connect(this.lfo);
      lfo.start(0);
    }
    if (sd.bassWave === "reese") {
      const l = ctx.createOscillator();
      l.frequency.value = song.bpm / 60 / 4;
      this.bassLfo = ctx.createGain();
      this.bassLfo.gain.value = sd.bassCutoff * 0.45;
      l.connect(this.bassLfo);
      l.start(0);
    }
  }

  rnd(): number {
    return this.rand();
  }

  /** A looping noise source of its own (voices stay alive for the whole render: far fewer graph nodes than per-hit sources). */
  noiseVoice(): AudioBufferSourceNode {
    const s = this.ctx.createBufferSource();
    s.buffer = this.noise;
    s.loop = true;
    s.start(0, this.rnd() * 2);
    return s;
  }

  osc(type: OscillatorType, detune = 0): OscillatorNode {
    const o = this.ctx.createOscillator();
    o.type = type;
    if (detune) o.detune.value = detune;
    o.start(0);
    return o;
  }

  gain(v = 0): GainNode {
    const g = this.ctx.createGain();
    g.gain.value = v;
    return g;
  }

  // ---------------------------------------------------------------- persistent voices
  // Each voice is a small fixed graph kept alive for the whole render and retriggered with parameter automation
  // (Chromium's offline renderer cost grows with the number of live nodes; this keeps it flat).

  private voices = new Map<string, (t: number, h: Hit) => void>();

  hit(key: string, t: number, h: Hit): void {
    let v = this.voices.get(key);
    if (!v) {
      v = this.makeVoice(key);
      this.voices.set(key, v);
    }
    v(t, h);
  }

  private makeVoice(key: string): (t: number, h: Hit) => void {
    const sd = this.style.sound;
    const ctx = this.ctx;
    const name = key.replace(/\d+$/, "");
    switch (name) {
      case "bass": {
        const g = this.gain();
        const sub = this.osc("sine");
        const sg = this.gain(0.85);
        sub.connect(sg).connect(g);
        const lp = ctx.createBiquadFilter();
        lp.type = "lowpass";
        lp.Q.value = 3.5;
        const oscs: OscillatorNode[] = [sub];
        if (sd.bassWave === "reese") {
          for (const dc of [-11, 11]) {
            const o = this.osc("sawtooth", dc);
            o.connect(lp);
            oscs.push(o);
          }
          this.bassLfo?.connect(lp.frequency);
        } else {
          const w = this.osc(sd.bassWave === "square" ? "square" : "sawtooth");
          const w2 = this.osc("sawtooth", 6);
          w.connect(lp);
          w2.connect(this.gain(0.5)).connect(lp);
          oscs.push(w, w2);
        }
        const wg = this.gain(0.55);
        lp.connect(wg).connect(g);
        g.connect(this.bus.bass.inp);
        return (t, h) => {
          const f = midiToHz(h.ev.p);
          for (const o of oscs) o.frequency.setValueAtTime(f, t);
          const cut = sd.bassCutoff * Math.pow(f / 55, 0.35);
          lp.frequency.setValueAtTime(cut * 3.4, t);
          lp.frequency.exponentialRampToValueAtTime(cut, t + 0.16);
          envGesture(g.gain, t, h.v, h.hold, 0.06, 0.004, h.until);
        };
      }
      case "pad": {
        const n = 4;
        const g = this.gain();
        const oscs: OscillatorNode[] = [];
        for (let i = 0; i < n; i++) {
          const x = (i / (n - 1)) * 2 - 1;
          const o = this.osc("sawtooth", x * sd.padDetune);
          const p = ctx.createStereoPanner();
          p.pan.value = x * 0.75;
          o.connect(p).connect(g);
          oscs.push(o);
        }
        g.connect(this.padFilter);
        return (t, h) => {
          const f = midiToHz(h.ev.p);
          for (const o of oscs) o.frequency.setValueAtTime(f, t);
          const long = h.hold > 1.2;
          envGesture(g.gain, t, (h.v * 0.9) / Math.sqrt(n), h.hold, long ? 0.5 : 0.12, long ? 0.04 : 0.006, h.until);
        };
      }
      case "arp": {
        const type = sd.arpWave === "square" ? "square" : "sawtooth";
        const mix = this.gain(1);
        const o1 = this.osc(type, -7);
        const o2 = this.osc(type, 7);
        o1.connect(mix);
        o2.connect(mix);
        const lp = ctx.createBiquadFilter();
        lp.type = "lowpass";
        lp.Q.value = 3;
        const g = this.gain();
        const p = ctx.createStereoPanner();
        mix.connect(lp).connect(g).connect(p).connect(this.bus.arp.inp);
        return (t, h) => {
          const f = midiToHz(h.ev.p);
          o1.frequency.setValueAtTime(f, t);
          o2.frequency.setValueAtTime(f, t);
          const cut = sd.arpCutoff * (0.55 + 0.7 * h.energy);
          lp.frequency.setValueAtTime(cut * 2.2, t);
          lp.frequency.exponentialRampToValueAtTime(cut * 0.45, t + sd.arpDecay * 1.5);
          p.pan.setValueAtTime(Math.round(h.ev.t * 4) % 2 ? 0.28 : -0.28, t);
          envGesture(g.gain, t, h.v * 0.7, 0.01, sd.arpDecay + h.hold * 0.3, 0.002, h.until);
        };
      }
      case "lead": {
        const lp = ctx.createBiquadFilter();
        lp.type = "lowpass";
        lp.Q.value = 1.6;
        const g = this.gain();
        const oscs: OscillatorNode[] = [];
        const type = sd.leadWave === "square" ? "square" : "sawtooth";
        [-sd.leadDetune, 0, sd.leadDetune].forEach((dc, i) => {
          const o = this.osc(i === 1 ? "sawtooth" : type, dc);
          this.lfo?.connect(o.detune);
          o.connect(this.gain(i === 1 ? 0.6 : 0.5)).connect(lp);
          oscs.push(o);
        });
        const so = this.osc("sine");
        so.connect(this.gain(0.25)).connect(lp);
        lp.connect(g).connect(this.bus.lead.inp);
        return (t, h) => {
          const f = midiToHz(h.ev.p);
          for (const o of oscs) {
            if (h.ev.glideFrom) {
              o.frequency.setValueAtTime(midiToHz(h.ev.glideFrom), t);
              o.frequency.exponentialRampToValueAtTime(f, t + 0.07);
            } else o.frequency.setValueAtTime(f, t);
          }
          so.frequency.setValueAtTime(f / 2, t);
          const cut = sd.leadCutoff * (0.7 + 0.45 * h.energy);
          lp.frequency.setValueAtTime(cut * 1.8, t);
          lp.frequency.exponentialRampToValueAtTime(cut, t + 0.3);
          envGesture(g.gain, t, h.v * 0.8, h.hold, 0.18, 0.012, h.until);
        };
      }
      case "power": {
        const g = this.gain();
        const oscs = [this.osc("sawtooth", -10), this.osc("sawtooth", 10), this.osc("square")];
        oscs[0]!.connect(g);
        oscs[1]!.connect(g);
        oscs[2]!.connect(this.gain(0.4)).connect(g);
        g.connect(this.bus.power.inp);
        return (t, h) => {
          const f = midiToHz(h.ev.p);
          for (const o of oscs) o.frequency.setValueAtTime(f, t);
          const tail = h.hold < 1 ? 0.28 : 0.75;
          const peak = h.v * 0.5;
          const tEnd = Math.max(t + 0.03, Math.min(t + h.hold, h.until - 0.004));
          g.gain.setValueAtTime(0, t);
          g.gain.linearRampToValueAtTime(peak, t + 0.004);
          g.gain.exponentialRampToValueAtTime(Math.max(0.001, peak * tail), Math.max(t + 0.02, tEnd - 0.01));
          g.gain.linearRampToValueAtTime(0, tEnd + 0.04);
        };
      }
    }
    return () => undefined;
  }

  private sample(key: string, make: () => Float32Array): AudioBuffer {
    let b = this.samples.get(key);
    if (!b) {
      const d = make();
      b = this.ctx.createBuffer(1, d.length, this.ctx.sampleRate);
      b.copyToChannel(d as Float32Array<ArrayBuffer>, 0);
      this.samples.set(key, b);
    }
    return b;
  }

  /** One drum hit: a buffer source (no per-hit gain node) on the kind's bus. */
  drum(inst: Ev["inst"], t: number, v: number, p: number, step: number): void {
    const sd = this.style.sound;
    const sr = this.ctx.sampleRate;
    const bin = velBin(v);
    const vel = VEL_BINS[bin]!;
    const variant = this.hatCount++ % VARIANTS;
    let buf: AudioBuffer;
    let dest: AudioNode;
    switch (inst) {
      case "kick":
        buf = this.sample(`k${bin}`, () => kickSample(sr, sd, vel));
        dest = this.kickIn;
        break;
      case "snare":
        buf = this.sample(`s${bin}${variant}`, () => snareSample(sr, sd, vel, variant));
        dest = this.snareBus;
        break;
      case "clap":
        buf = this.sample(`c${bin}${variant}`, () => clapSample(sr, vel, variant));
        dest = this.clapBus;
        break;
      case "hatC":
      case "hatO": {
        const open = inst === "hatO";
        buf = this.sample(`h${open ? 1 : 0}${bin}${variant}`, () => hatSample(sr, open, vel, variant));
        dest = this.hatPan[step % 2]!;
        break;
      }
      case "ride":
      case "crash":
        buf = this.sample(`${inst}${bin}`, () => cymbalSample(sr, inst === "crash", vel));
        dest = this.cymBus;
        break;
      case "tom":
        buf = this.sample(`t${p}${bin}`, () => tomSample(sr, p, vel));
        dest = this.tomBus;
        break;
      default:
        buf = this.sample(`p${bin}${variant}`, () => percSample(sr, vel, variant));
        dest = this.percPan[step % 2]!;
        break;
    }
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.connect(dest);
    src.start(t);
  }

  // ---------------------------------------------------------------- one-shot effects (few per stem: own nodes)

  oneShot(inst: "riser" | "impact" | "down", t: number, d: number, v: number): void {
    const ctx = this.ctx;
    if (inst === "riser") {
      const nz = this.ctx.createBufferSource();
      nz.buffer = this.noise;
      nz.loop = true;
      nz.start(t, this.rnd());
      nz.stop(t + d + 0.1);
      const bp = ctx.createBiquadFilter();
      bp.type = "bandpass";
      bp.Q.value = 2.5;
      bp.frequency.setValueAtTime(350, t);
      bp.frequency.exponentialRampToValueAtTime(9500, t + d);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.01, t);
      g.gain.exponentialRampToValueAtTime(Math.max(0.02, v), t + d * 0.97);
      g.gain.linearRampToValueAtTime(0, t + d + 0.03);
      nz.connect(bp).connect(g).connect(this.fx);
      const o = ctx.createOscillator();
      o.type = "sawtooth";
      o.frequency.setValueAtTime(160, t);
      o.frequency.exponentialRampToValueAtTime(2200, t + d);
      const lp = ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.setValueAtTime(500, t);
      lp.frequency.exponentialRampToValueAtTime(5000, t + d);
      const og = ctx.createGain();
      og.gain.setValueAtTime(0.0001, t);
      og.gain.exponentialRampToValueAtTime(v * 0.16, t + d * 0.97);
      og.gain.linearRampToValueAtTime(0, t + d + 0.03);
      o.connect(lp).connect(og).connect(this.fx);
      o.start(t);
      o.stop(t + d + 0.1);
    } else if (inst === "impact") {
      const o = ctx.createOscillator();
      o.frequency.setValueAtTime(78, t);
      o.frequency.exponentialRampToValueAtTime(29, t + 0.7);
      const g = ctx.createGain();
      envGesture(g.gain, t, v * 0.9, 0.05, 2.2, 0.002, Infinity);
      o.connect(g).connect(this.fx);
      o.start(t);
      o.stop(t + 3);
      const nz = ctx.createBufferSource();
      nz.buffer = this.noise;
      nz.start(t, this.rnd());
      nz.stop(t + 1.8);
      const lp = ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.setValueAtTime(7000, t);
      lp.frequency.exponentialRampToValueAtTime(260, t + 1.1);
      const ng = ctx.createGain();
      envGesture(ng.gain, t, v * 0.7, 0.02, 1.2, 0.002, Infinity);
      nz.connect(lp).connect(ng).connect(this.fx);
    } else {
      const nz = ctx.createBufferSource();
      nz.buffer = this.noise;
      nz.loop = true;
      nz.start(t, this.rnd());
      nz.stop(t + d + 0.1);
      const bp = ctx.createBiquadFilter();
      bp.type = "bandpass";
      bp.Q.value = 2;
      bp.frequency.setValueAtTime(8000, t);
      bp.frequency.exponentialRampToValueAtTime(260, t + d);
      const g = ctx.createGain();
      g.gain.setValueAtTime(v * 0.8, t);
      g.gain.linearRampToValueAtTime(0, t + d);
      nz.connect(bp).connect(g).connect(this.fx);
    }
  }
}

/** One scheduled hit of a voice: `until` is the next hit of the same voice (the tail is choked to it). */
interface Hit {
  ev: Ev;
  hold: number;
  until: number;
  energy: number;
  v: number;
}

/** Gain gesture on a persistent voice: fast attack, hold, exponential release, cut short before the voice's next hit. */
function envGesture(
  p: AudioParam,
  t: number,
  peak: number,
  hold: number,
  rel: number,
  attack: number,
  until: number,
): void {
  const tEnd = Math.max(t + attack + 0.001, Math.min(t + hold, until - 0.004));
  const tc = Math.max(0.0008, Math.min(rel / 4, (until - tEnd) / 6));
  p.setValueAtTime(0, t);
  p.linearRampToValueAtTime(peak, t + attack);
  p.setValueAtTime(peak, tEnd);
  p.setTargetAtTime(0, tEnd, tc);
}

// ------------------------------------------------------------------------------------------------ rendering

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

const POLY: Record<string, { slots: number; release: number }> = {
  pad: { slots: 5, release: 0.5 },
  power: { slots: 4, release: 0.1 },
};

async function renderStem(
  song: Song,
  style: MusicStyle,
  stem: number,
  opts: RenderOptions,
  prof: { build: number[]; audio: number[] },
): Promise<Float32Array[]> {
  const tStart = performance.now();
  const sr = opts.sr ?? MUSIC_SAMPLE_RATE;
  const beat = 60 / song.bpm;
  const loopLen = loopSamples(song, sr);
  const tailLen = Math.round((song.loop ? LOOP_TAIL_SECONDS : ONE_SHOT_TAIL_SECONDS) * sr);
  const total = loopLen + tailLen;
  const totalSeconds = total / sr;
  const ctx = new OfflineAudioContext(2, total, sr);
  // stagger the stems: each rig constructor is ~40 ms of main-thread work (convolver setup), keep them in separate frames
  if (opts.yieldToMain !== false) await new Promise<void>((r) => setTimeout(r, 24 * stem));
  const rig = new Rig(ctx, song, style, stem, totalSeconds);
  if (opts.yieldToMain !== false) await new Promise<void>((r) => setTimeout(r, 12));
  // group the stem's events into voices (polyphonic instruments get slots), each hit knowing its voice's next hit
  const lists = new Map<string, Hit[]>();
  const busy = new Map<string, number[]>();
  const doYield = opts.yieldToMain !== false;
  let sliceStart = performance.now();
  const slice = async (): Promise<void> => {
    if (doYield && performance.now() - sliceStart > 6) {
      await tick();
      if (opts.signal?.aborted) throw new DOMException("Aborted", "AbortError");
      sliceStart = performance.now();
    }
  };
  if (doYield) await tick();
  for (const e of song.events) {
    if (e.stem !== stem) continue;
    await slice();
    const t = e.t * beat;
    const hold = Math.max(0.03, e.d * beat);
    if (e.inst === "riser" || e.inst === "impact" || e.inst === "down") {
      rig.oneShot(e.inst, t, hold, e.v);
      continue;
    }
    if (
      e.inst === "kick" ||
      e.inst === "snare" ||
      e.inst === "clap" ||
      e.inst === "hatC" ||
      e.inst === "hatO" ||
      e.inst === "ride" ||
      e.inst === "crash" ||
      e.inst === "tom" ||
      e.inst === "perc"
    ) {
      rig.drum(e.inst, t, e.v, e.p, Math.round(e.t * 4));
      continue;
    }
    let key: string = e.inst;
    const poly = POLY[e.inst];
    if (poly) {
      let b = busy.get(e.inst);
      if (!b) busy.set(e.inst, (b = new Array<number>(poly.slots).fill(-1)));
      let slot = b.findIndex((until) => until <= t + 1e-6);
      if (slot < 0) slot = b.indexOf(Math.min(...b));
      b[slot] = t + hold + poly.release;
      key = e.inst + slot;
    }
    let l = lists.get(key);
    if (!l) lists.set(key, (l = []));
    l.push({ ev: e, hold, until: Infinity, energy: Math.min(1.2, sectionEnergy(song.sections, e.t)), v: e.v });
  }
  for (const [key, list] of lists) {
    for (let i = 0; i < list.length; i++) {
      const h = list[i]!;
      if (i + 1 < list.length) h.until = list[i + 1]!.ev.t * beat;
      rig.hit(key, h.ev.t * beat, h);
    }
    await slice();
  }
  if (opts.signal?.aborted) throw new DOMException("Aborted", "AbortError");
  const tBuilt = performance.now();
  if (opts.yieldToMain !== false) await tick();
  const buf = await ctx.startRendering();
  prof.build.push(tBuilt - tStart);
  prof.audio.push(performance.now() - tBuilt);
  const out: Float32Array[] = [];
  for (let ch = 0; ch < 2; ch++) {
    const src = buf.getChannelData(ch);
    if (song.loop) {
      const a = src.slice(0, loopLen);
      for (let i = 0; i < tailLen && i < loopLen; i++) a[i]! += src[loopLen + i]!;
      out.push(a);
    } else out.push(src.slice(0));
  }
  return out;
}

/** Renders every stem of a song (in parallel on the audio threads). Loop songs return exactly `loopSamples` frames. */
export async function renderSong(song: Song, style: MusicStyle, opts: RenderOptions = {}): Promise<RenderedSong> {
  const sr = opts.sr ?? MUSIC_SAMPLE_RATE;
  const t0 = performance.now();
  const prof = { build: [] as number[], audio: [] as number[] };
  const stems = await Promise.all(song.stems.map((_, i) => renderStem(song, style, i, opts, prof)));
  return {
    id: song.id,
    sr,
    length: stems[0]![0]!.length,
    loop: song.loop,
    seconds: song.seconds,
    bpm: song.bpm,
    stemNames: song.stems,
    stems,
    renderMs: performance.now() - t0,
    buildMs: prof.build,
    audioMs: prof.audio,
  };
}
