// One-shot and loop player for every procedural cue (browser only).
//
// API
//   const sfx = new SfxPlayer(audioSystem);
//   sfx.play("explosionBig", { position, gain: 1, pitch: 1, delay: 0 });   // fire and forget
//   const h = sfx.loop("tyreSqueal", { position?, gain? });                 // continuous sound, returns a LoopHandle
//   h.setGain(0.6, 0.05); h.setRate(1.1); h.setPosition(p); h.setFilter(900); h.stop(0.15);
//   await sfx.preload(["impactHeavy", ...], { sliceMs: 6 });                // render ahead of time without hitching
//   sfx.stats(); sfx.dispose();
//
// - Without `position` a cue plays flat (own car, UI); with it, through an equal-power PannerNode (inverse distance model
//   tuned per cue: `ref` .. `max` metres) and an air-absorption lowpass. One-shots beyond `max` are not started.
// - Buffers are rendered once per AudioContext (lazily, one variant at a time: the first play of a cue costs the
//   render, `preload` does it ahead) from the pure recipes in `recipes/`. Variants and small random pitch / gain
//   jitter keep repeats from sounding identical.
// - At most `MAX_VOICES` (32) sounds run at once; `voicePolicy.ts` picks who is replaced (priority, then quietness, then age),
//   enforces per-cue cooldowns and instance caps.
// - Loops start at gain `opts.gain ?? 1` (pass 0 to start silent) at a random offset in the buffer.
// - A suspended context (before the first user gesture) plays nothing; loops return an inert handle then.
import { SAMPLE_RATE, toAudioBuffer } from "../dsp";
import { listenerState } from "../Listener";
import type { Vec3Like } from "../Listener";
import type { AudioSystem } from "../AudioSystem";
import { yieldToMain } from "../../core/slicing";
import { CUES, renderCue, renderCueAsync } from "./cues";
import type { CueDef, SfxCueId } from "./cues";
import { chooseVoice, distanceCutoff, estimateLoudness } from "./voicePolicy";
import type { VoiceInfo } from "./voicePolicy";

export const MAX_VOICES = 32;

/** Debug counter (src/debug/perfCounters.ts): cues rendered synchronously on first play(), not preloaded. */
export const sfxStats = { renders: 0 };

export interface PlayOpts {
  position?: Vec3Like;
  gain?: number;
  pitch?: number;
  /** Seconds from now. */
  delay?: number;
  /** One-shots with a position: the distance lowpass in Hz, instead of the cue's own air absorption. */
  cutoff?: number;
}

export interface LoopHandle {
  /** Linear gain (before the cue's own gain); ramps over `rampS` (default 0.05 s). */
  setGain(g: number, rampS?: number): void;
  /** Playback rate (pitch). */
  setRate(r: number, rampS?: number): void;
  setPosition(p: Vec3Like): void;
  /** Extra lowpass cutoff in Hz (muffling, e.g. underwater); 20000 = open. */
  setFilter(hz: number): void;
  /** Fades out and releases the voice. Safe to call twice. */
  stop(fadeS?: number): void;
  readonly active: boolean;
}

interface Voice extends VoiceInfo {
  stop(fade: number): void;
}

const bufferCache = new WeakMap<BaseAudioContext, Map<string, AudioBuffer>>();
const cacheFor = (ctx: BaseAudioContext): Map<string, AudioBuffer> => {
  let m = bufferCache.get(ctx);
  if (!m) {
    m = new Map();
    bufferCache.set(ctx, m);
  }
  return m;
};

interface Chain {
  gain: GainNode;
  filter: BiquadFilterNode;
  panner: PannerNode | null;
  key: string;
}
/** Idle node chains kept per (bus, spatial) kind. */
const MAX_FREE_CHAINS = 12;

/** True when `a` is within 0.1% of `b` (relative): no new automation event needed. */
const same = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-3 * Math.max(Math.abs(a), Math.abs(b), 1e-3);

const INERT: LoopHandle = { setGain() {}, setRate() {}, setPosition() {}, setFilter() {}, stop() {}, active: false };

export class SfxPlayer {
  private voices: Voice[] = [];
  private readonly chains = new Map<string, Chain[]>();
  private chainCount = 0;
  private nextId = 1;
  private lastStart = new Map<string, number>();
  private disposed = false;

  constructor(
    private readonly system: AudioSystem,
    private readonly maxVoices = MAX_VOICES,
  ) {}

  private counted = 0;
  private syncCount(): void {
    this.system.counters.voices += this.voices.length - this.counted;
    this.counted = this.voices.length;
  }

  // ------------------------------------------------------------ buffers

  private buffer(id: SfxCueId, variant: number): AudioBuffer {
    const ctx = this.system.context;
    const cache = cacheFor(ctx);
    const key = `${id}#${variant}`;
    let b = cache.get(key);
    if (!b) {
      sfxStats.renders++;
      b = toAudioBuffer(ctx, renderCue(id, variant), SAMPLE_RATE);
      cache.set(key, b);
      this.system.counters.buffers = cache.size;
    }
    return b;
  }

  /**
   * Renders (and caches) all variants of the given cues (all non-heavy cues without the argument), `sliceMs` of CPU at a
   * time, yielding to the browser between slices. Resolves with the number of buffers rendered and the CPU ms they took
   * (cached ones cost nothing). `onProgress` gets 0..1 after every buffer.
   */
  async preload(
    ids?: readonly SfxCueId[],
    opts: {
      sliceMs?: number;
      includeHeavy?: boolean;
      onProgress?: (fraction: number) => void;
      /** Checked before every buffer: true ends the preload early (the menu's idle render pauses when a load starts). */
      shouldStop?: () => boolean;
      /** Pause between slices in ms instead of a bare yield (idle rendering leaves the frames room). */
      gapMs?: number;
    } = {},
  ): Promise<{ rendered: number; ms: number }> {
    const ctx = this.system.context;
    const cache = cacheFor(ctx);
    const sliceMs = opts.sliceMs ?? 6;
    const list = (ids ?? (Object.keys(CUES) as SfxCueId[])).filter((id) => opts.includeHeavy || ids || !CUES[id].heavy);
    let total = 0;
    for (const id of list) total += CUES[id].variants;
    let done = 0;
    let rendered = 0;
    let ms = 0;
    let t0 = performance.now();
    const yieldFn = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
    for (const id of list) {
      for (let v = 0; v < CUES[id].variants; v++) {
        done++;
        const key = `${id}#${v}`;
        if (cache.has(key) || this.disposed) continue;
        if (opts.shouldStop?.()) return { rendered, ms };
        if (performance.now() - t0 > sliceMs) {
          if (opts.gapMs) await new Promise<void>((r) => setTimeout(r, opts.gapMs));
          else await yieldToMain();
          t0 = performance.now();
          if (cache.has(key) || this.disposed || opts.shouldStop?.()) {
            if (cache.has(key)) continue; // another preload rendered it meanwhile
            return { rendered, ms };
          }
        }
        const r0 = performance.now();
        const chans = CUES[id].heavy ? await renderCueAsync(id, v, yieldFn) : renderCue(id, v);
        cache.set(key, toAudioBuffer(ctx, chans, SAMPLE_RATE));
        ms += performance.now() - r0;
        rendered++;
        this.system.counters.buffers = cache.size;
        opts.onProgress?.(done / total);
      }
    }
    opts.onProgress?.(1);
    return { rendered, ms };
  }

  // ------------------------------------------------------------ voices

  private distanceTo(p: Vec3Like): number {
    const l = listenerState(this.system.context).position;
    return Math.hypot(p.x - l.x, p.y - l.y, p.z - l.z);
  }

  private info(
    id: SfxCueId,
    def: CueDef,
    gain: number,
    startedAt: number,
    endsAt: number,
    dist: number,
  ): Omit<Voice, "stop"> {
    return {
      id: this.nextId++,
      cue: id,
      priority: def.priority,
      startedAt,
      endsAt,
      loudness: estimateLoudness(gain * def.gain, dist, def.ref),
    };
  }

  /** Applies the policy. Returns false when the request is dropped; steals (stops) the chosen victim. */
  private admit(id: SfxCueId, def: CueDef, loudness: number, now: number): boolean {
    this.compact(now);
    this.syncCount();
    const d = chooseVoice(
      this.voices,
      { cue: id, priority: def.priority, loudness, maxInstances: def.maxInstances, cooldown: def.cooldown },
      now,
      this.lastStart.get(id) ?? -1e9,
      this.maxVoices,
    );
    if (d.action === "drop") {
      this.system.counters.dropped++;
      return false;
    }
    if (d.steal !== null) {
      const v = this.voices.find((x) => x.id === d.steal);
      if (v) {
        v.stop(0.02);
        this.removeVoice(v);
        this.system.counters.stolen++;
      }
    }
    this.lastStart.set(id, now);
    return true;
  }

  /** Drops finished voices in place (no new array per play). */
  private compact(now: number): void {
    const vs = this.voices;
    let n = 0;
    for (let i = 0; i < vs.length; i++) {
      const v = vs[i]!;
      if (v.endsAt > now) vs[n++] = v;
    }
    vs.length = n;
  }

  private removeVoice(v: Voice): void {
    const i = this.voices.indexOf(v);
    if (i >= 0) this.voices.splice(i, 1);
  }

  /**
   * The node chain for one voice: source -> gain -> lowpass -> [panner] -> bus. The gain / lowpass / panner part is kept
   * in a free list per (bus, spatial) and reused (sources are one-use, so each voice gets a fresh BufferSource).
   */
  private build(def: CueDef, buffer: AudioBuffer, position: Vec3Like | undefined, loop: boolean) {
    const ctx = this.system.context;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = loop;
    const withPanner = !!position && def.spatial;
    const key = withPanner ? `${def.bus}|p` : `${def.bus}|f`;
    let free = this.chains.get(key);
    if (!free) this.chains.set(key, (free = []));
    let chain = free.pop();
    if (!chain) {
      const gain = ctx.createGain();
      const filter = ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.Q.value = 0.5;
      gain.connect(filter);
      let tail: AudioNode = filter;
      let panner: PannerNode | null = null;
      if (withPanner) {
        panner = ctx.createPanner();
        panner.panningModel = "equalpower";
        panner.distanceModel = "inverse";
        panner.rolloffFactor = 1;
        filter.connect(panner);
        tail = panner;
      }
      tail.connect(this.system.bus(def.bus));
      chain = { gain, filter, panner, key };
      this.chainCount++;
    }
    const { gain, filter, panner } = chain;
    filter.frequency.value = 20000;
    if (panner) {
      panner.refDistance = def.ref;
      panner.maxDistance = def.max;
      this.setPannerPosition(panner, position!);
    }
    src.connect(gain);
    const c = chain;
    const dispose = (): void => {
      try {
        src.disconnect();
      } catch {
        /* already disconnected */
      }
      // back to the free list, silent and with no automation left
      gain.gain.cancelScheduledValues(0);
      gain.gain.value = 0;
      filter.frequency.cancelScheduledValues(0);
      const list = this.chains.get(c.key)!;
      if (this.disposed || list.length >= MAX_FREE_CHAINS) {
        gain.disconnect();
        filter.disconnect();
        panner?.disconnect();
        this.chainCount--;
      } else list.push(c);
    };
    return { src, gain, filter, panner, dispose };
  }

  private setPannerPosition(p: PannerNode, v: Vec3Like): void {
    if (p.positionX !== undefined) {
      p.positionX.value = v.x;
      p.positionY.value = v.y;
      p.positionZ.value = v.z;
    } else {
      (p as unknown as { setPosition(x: number, y: number, z: number): void }).setPosition(v.x, v.y, v.z);
    }
  }

  // ------------------------------------------------------------ one-shots

  play(id: SfxCueId, opts: PlayOpts = {}): void {
    if (this.disposed || !this.system.running) return;
    const def = CUES[id];
    if (def.loop) {
      console.warn(`[sfx] ${id} is a loop cue: use loop()`);
      return;
    }
    const ctx = this.system.context;
    const spatial = !!opts.position && def.spatial;
    const dist = spatial ? this.distanceTo(opts.position!) : 0;
    if (spatial && dist > def.max) return;
    const rnd = Math.random;
    const gain = (opts.gain ?? 1) * (1 + (rnd() * 2 - 1) * def.gainJitter);
    const now = ctx.currentTime;
    const delay = Math.max(0, opts.delay ?? 0);
    const start = now + delay;
    const variant = Math.floor(rnd() * def.variants);
    const buffer = this.buffer(id, variant);
    const rate = (opts.pitch ?? 1) * (1 + (rnd() * 2 - 1) * def.pitchJitter);
    const dur = buffer.duration / Math.max(0.1, rate);
    const loud = estimateLoudness(gain * def.gain, dist, def.ref);
    if (!this.admit(id, def, loud, start)) return;
    const nodes = this.build(def, buffer, opts.position, false);
    nodes.gain.gain.value = gain * def.gain;
    if (spatial) nodes.filter.frequency.value = opts.cutoff ?? distanceCutoff(dist, def.air);
    nodes.src.playbackRate.value = rate;
    const base = this.info(id, def, gain, start, start + dur + 0.05, dist);
    const voice: Voice = {
      ...base,
      stop: (fade) => {
        const t = ctx.currentTime;
        nodes.gain.gain.cancelScheduledValues(t);
        nodes.gain.gain.setValueAtTime(nodes.gain.gain.value, t);
        nodes.gain.gain.linearRampToValueAtTime(0, t + fade);
        try {
          nodes.src.stop(t + fade + 0.01);
        } catch {
          /* not started yet */
        }
      },
    };
    this.voices.push(voice);
    this.syncCount();
    nodes.src.onended = () => {
      nodes.dispose();
      this.removeVoice(voice);
      this.syncCount();
    };
    nodes.src.start(start);
  }

  // ------------------------------------------------------------ loops

  loop(id: SfxCueId, opts: Omit<PlayOpts, "delay" | "pitch" | "cutoff"> & { rate?: number } = {}): LoopHandle {
    if (this.disposed || !this.system.running) return INERT;
    const def = CUES[id];
    const ctx = this.system.context;
    const spatial = !!opts.position && def.spatial;
    const dist = spatial ? this.distanceTo(opts.position!) : 0;
    const g0 = opts.gain ?? 1;
    const now = ctx.currentTime;
    const loud = estimateLoudness(g0 * def.gain, dist, def.ref);
    if (!this.admit(id, def, loud, now)) return INERT;
    const buffer = this.buffer(id, Math.floor(Math.random() * def.variants));
    const nodes = this.build(def, buffer, opts.position, true);
    nodes.gain.gain.value = 0;
    nodes.gain.gain.setTargetAtTime(g0 * def.gain, now, 0.02);
    if (spatial) nodes.filter.frequency.value = distanceCutoff(dist, def.air);
    nodes.src.playbackRate.value = opts.rate ?? 1;
    let active = true;
    let gainNow = g0;
    let muffle = 20000;
    let posNow: Vec3Like | undefined = opts.position;
    let gainSent = g0 * def.gain;
    let rateSent = opts.rate ?? 1;
    let cutSent = spatial ? distanceCutoff(dist, def.air) : 20000;
    const voice: Voice = {
      ...this.info(id, def, g0, now, Infinity, dist),
      stop: (fade) => release(fade),
    };
    const release = (fade: number): void => {
      if (!active) return;
      active = false;
      const t = ctx.currentTime;
      nodes.gain.gain.cancelScheduledValues(t);
      nodes.gain.gain.setTargetAtTime(0, t, Math.max(0.005, fade / 4));
      try {
        nodes.src.stop(t + fade + 0.05);
      } catch {
        /* already stopped */
      }
      this.removeVoice(voice);
      this.syncCount();
    };
    nodes.src.onended = () => nodes.dispose();
    this.voices.push(voice);
    this.syncCount();
    nodes.src.start(0, Math.random() * buffer.duration);
    const refresh = (): void => {
      const d = posNow && spatial ? this.distanceTo(posNow) : 0;
      voice.loudness = estimateLoudness(gainNow * def.gain, d, def.ref);
      const cut = spatial ? Math.min(muffle, distanceCutoff(d, def.air)) : muffle;
      if (same(cut, cutSent)) return;
      cutSent = cut;
      nodes.filter.frequency.setTargetAtTime(cut, ctx.currentTime, 0.05);
    };
    return {
      get active() {
        return active;
      },
      setGain: (g, rampS = 0.05) => {
        if (!active) return;
        gainNow = g;
        const target = g * def.gain;
        if (!same(target, gainSent)) {
          gainSent = target;
          nodes.gain.gain.setTargetAtTime(target, ctx.currentTime, Math.max(0.003, rampS / 3));
        }
        voice.loudness = estimateLoudness(g * def.gain, posNow && spatial ? this.distanceTo(posNow) : 0, def.ref);
      },
      setRate: (r, rampS = 0.05) => {
        if (!active) return;
        const target = Math.max(0.05, r);
        if (same(target, rateSent)) return;
        rateSent = target;
        nodes.src.playbackRate.setTargetAtTime(target, ctx.currentTime, Math.max(0.003, rampS / 3));
      },
      setPosition: (p) => {
        if (!active || !nodes.panner) return;
        posNow = p;
        this.setPannerPosition(nodes.panner, p);
        refresh();
      },
      setFilter: (hz) => {
        if (!active) return;
        muffle = hz;
        refresh();
      },
      stop: (fadeS = 0.1) => release(fadeS),
    };
  }

  // ------------------------------------------------------------ misc

  stats(): { voices: number; buffers: number } {
    const now = this.system.running ? this.system.context.currentTime : 0;
    let live = 0;
    for (const v of this.voices) if (v.endsAt > now) live++;
    return { voices: live, buffers: this.system.counters.buffers };
  }

  /** Stops every voice (the race ends) but keeps the player usable. */
  stopAll(fadeS = 0.05): void {
    for (const v of [...this.voices]) v.stop(fadeS); // a loop's stop takes itself out of the list
    this.voices = [];
    this.syncCount();
  }

  dispose(): void {
    this.stopAll(0.02);
    this.disposed = true;
    for (const list of this.chains.values()) {
      for (const c of list) {
        c.gain.disconnect();
        c.filter.disconnect();
        c.panner?.disconnect();
      }
      list.length = 0;
    }
  }
}
