// Browser music player: renders a track's stems on demand (OfflineAudioContext, async, abortable), caches them, and
// plays them as sample-synchronous loops with an intensity-driven mix (base always, drive from ~0.3, peak from ~0.7),
// beat-quantised entries and a limiter on the music bus. Everything is generated in code; there are no sample files.
//
//   const music = new MusicPlayer(ctx, audioSystem.musicBus);
//   await music.prepare("menu"); music.play("menu", { fadeIn: 1.5 });
//   await music.prepare(trackIdForMap(mapId)); music.play(id, { fadeIn: 1 }); music.setIntensity(0.5);
//   music.finalLap(); music.stop(2); await music.playSting("results");
import { toAudioBuffer } from "../dsp";
import { composeCue, composeSong, composeSting } from "./composer";
import { FINAL_LAP_FLOOR, nextBeat, stemTargets } from "./intensity";
import { renderSong } from "./render";
import { ALL_TRACKS, MUSIC_SAMPLE_RATE, RACE_TRACKS, STING_STYLE, STYLES } from "./styles";
import type { TrackId } from "./styles";

export type MusicCueId = TrackId | "results";

interface Prepared {
  id: MusicCueId;
  stems: AudioBuffer[];
  /** Final-lap cue (race tracks only). */
  cue: AudioBuffer | null;
  bpm: number;
  loop: boolean;
  bytes: number;
  renderMs: number;
}

interface Session {
  id: TrackId;
  sources: AudioBufferSourceNode[];
  stemGains: GainNode[];
  gain: GainNode;
  start: number;
  beat: number;
  intensity: number;
  finalLap: boolean;
}

export interface PlayOptions {
  fadeIn?: number;
  intensity?: number;
}

const bytesOf = (b: AudioBuffer): number => b.length * b.numberOfChannels * 4;
const abortError = (): Error => new DOMException("Aborted", "AbortError");

export class MusicPlayer {
  private readonly out: GainNode;
  private readonly limiter: DynamicsCompressorNode;
  private readonly cache = new Map<MusicCueId, Prepared>();
  private readonly inflight = new Map<
    MusicCueId,
    { promise: Promise<Prepared>; ctrl: AbortController; waiters: number }
  >();
  private session: Session | null = null;
  private sting: { src: AudioBufferSourceNode; gain: GainNode } | null = null;
  private disposed = false;
  /** Timing of the last renders (ms), for the lab page and the loading profile. */
  readonly renderTimes: Partial<Record<MusicCueId, number>> = {};

  constructor(
    private readonly ctx: AudioContext,
    destination: AudioNode,
  ) {
    this.out = ctx.createGain();
    this.limiter = ctx.createDynamicsCompressor();
    this.limiter.threshold.value = -5;
    this.limiter.knee.value = 6;
    this.limiter.ratio.value = 10;
    this.limiter.attack.value = 0.003;
    this.limiter.release.value = 0.2;
    this.out.connect(this.limiter).connect(destination);
  }

  /** True when `id` is rendered and cached. */
  isReady(id: MusicCueId): boolean {
    return this.cache.has(id);
  }

  /** Bytes of rendered audio held in the cache (stems and cues). */
  cachedBytes(): number {
    let n = 0;
    for (const p of this.cache.values()) n += p.bytes;
    return n;
  }

  /**
   * Renders and caches a track (the menu theme, a race track, or "results"). Safe to call repeatedly; concurrent calls
   * share one render. Only one race track stays cached: preparing another evicts the previous one unless it is playing.
   */
  async prepare(id: MusicCueId, signal?: AbortSignal): Promise<void> {
    if (this.disposed) return;
    if (signal?.aborted) throw abortError();
    if (this.cache.has(id)) return;
    let entry = this.inflight.get(id);
    if (!entry) {
      const ctrl = new AbortController();
      const promise = this.render(id, ctrl.signal);
      entry = { promise, ctrl, waiters: 0 };
      this.inflight.set(id, entry);
      const e = entry;
      promise.then(
        () => this.inflight.delete(id),
        () => {
          if (this.inflight.get(id) === e) this.inflight.delete(id);
        },
      );
    }
    const e = entry;
    e.waiters++;
    let onAbort: (() => void) | undefined;
    const aborted = new Promise<never>((_, rej) => {
      onAbort = () => {
        e.waiters--;
        if (e.waiters <= 0) e.ctrl.abort();
        rej(abortError());
      };
      signal?.addEventListener("abort", onAbort, { once: true });
    });
    try {
      const p = await (signal ? Promise.race([e.promise, aborted]) : e.promise);
      if (this.disposed) return;
      this.store(p);
    } finally {
      if (onAbort) signal?.removeEventListener("abort", onAbort);
    }
  }

  private store(p: Prepared): void {
    if (this.cache.has(p.id)) return;
    if ((RACE_TRACKS as string[]).includes(p.id)) {
      for (const other of [...this.cache.keys()]) {
        if ((RACE_TRACKS as string[]).includes(other) && other !== this.session?.id) this.cache.delete(other);
      }
    }
    this.cache.set(p.id, p);
    this.renderTimes[p.id] = p.renderMs;
  }

  private async render(id: MusicCueId, signal: AbortSignal): Promise<Prepared> {
    const sr = MUSIC_SAMPLE_RATE;
    const style = id === "results" ? STING_STYLE : STYLES[id];
    const song = id === "results" ? composeSting(style) : composeSong(style);
    const r = await renderSong(song, style, { sr, signal });
    const stems: AudioBuffer[] = [];
    for (const ch of r.stems) {
      stems.push(toAudioBuffer(this.ctx, ch, sr));
      await new Promise<void>((res) => setTimeout(res, 0));
    }
    let cue: AudioBuffer | null = null;
    let renderMs = r.renderMs;
    if (style.kind === "race") {
      const cs = composeCue(style);
      const cr = await renderSong(cs, style, { sr, signal });
      cue = toAudioBuffer(this.ctx, cr.stems[0]!, sr);
      renderMs += cr.renderMs;
    }
    const bytes = stems.reduce((a, b) => a + bytesOf(b), 0) + (cue ? bytesOf(cue) : 0);
    return { id, stems, cue, bpm: song.bpm, loop: song.loop, bytes, renderMs };
  }

  /** Starts a prepared track's stems together (one start time) and fades them in. Returns false when not prepared. */
  play(id: TrackId, opts: PlayOptions = {}): boolean {
    const p = this.cache.get(id);
    if (!p || this.disposed) return false;
    this.stopSession(0.6);
    this.stopSting(0.2);
    const ctx = this.ctx;
    const when = ctx.currentTime + 0.06;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, when);
    gain.gain.linearRampToValueAtTime(1, when + Math.max(0.05, opts.fadeIn ?? 1));
    gain.connect(this.out);
    const intensity = opts.intensity ?? 0;
    const targets = stemTargets(intensity, false);
    const sources: AudioBufferSourceNode[] = [];
    const stemGains: GainNode[] = [];
    p.stems.forEach((buf, i) => {
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      const g = ctx.createGain();
      g.gain.value = p.stems.length === 1 ? 1 : (targets[i] ?? 0);
      src.connect(g).connect(gain);
      src.start(when);
      sources.push(src);
      stemGains.push(g);
    });
    this.session = { id, sources, stemGains, gain, start: when, beat: 60 / p.bpm, intensity, finalLap: false };
    return true;
  }

  /** 0..1: base always, drive fades in from ~0.3, peak from ~0.7 (ramps of 1.2 s up / 2 s down, on the next beat). */
  setIntensity(x: number): void {
    const s = this.session;
    if (!s) return;
    s.intensity = Math.min(1, Math.max(0, x));
    this.applyMix(s);
  }

  private applyMix(s: Session): void {
    if (s.stemGains.length < 2) return;
    const targets = stemTargets(s.intensity, s.finalLap);
    const now = this.ctx.currentTime;
    let when = nextBeat(now + 0.02, s.start, s.beat);
    if (when - now > 0.6) when = now;
    s.stemGains.forEach((g, i) => {
      const target = targets[i] ?? 0;
      const cur = g.gain.value;
      if (Math.abs(cur - target) < 1e-3) return;
      g.gain.cancelScheduledValues(now);
      g.gain.setValueAtTime(cur, now);
      g.gain.setValueAtTime(cur, when);
      g.gain.linearRampToValueAtTime(target, when + (target > cur ? 1.2 : 2));
    });
  }

  /** The final-lap transition: a riser into a power-chord hit on the next bar line, and the drive stem stays on. */
  finalLap(): void {
    const s = this.session;
    if (!s) return;
    const p = this.cache.get(s.id);
    s.finalLap = true;
    if (s.intensity < FINAL_LAP_FLOOR) s.intensity = FINAL_LAP_FLOOR;
    this.applyMix(s);
    if (!p?.cue) return;
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = p.cue;
    const g = ctx.createGain();
    g.gain.value = 0.9;
    src.connect(g).connect(this.out);
    // the cue's hit lands on a beat: start it so that its riser (one bar) ends on a bar line of the loop
    const bar = s.beat * 4;
    const hit = nextBeat(ctx.currentTime + bar, s.start, bar);
    src.start(Math.max(ctx.currentTime, hit - bar));
    src.onended = () => {
      src.disconnect();
      g.disconnect();
    };
  }

  /** Takes the running track back off the final-lap mix (a race restarted in place), at `intensity`. */
  resetFinalLap(intensity: number): void {
    const s = this.session;
    if (!s?.finalLap) return;
    s.finalLap = false;
    this.setIntensity(intensity); // finalLap() may have raised it to the floor
  }

  /** Fades the current track out and stops it. */
  stop(fadeOut = 1): void {
    this.stopSession(fadeOut);
    this.stopSting(fadeOut);
  }

  private stopSession(fadeOut: number): void {
    const s = this.session;
    if (!s) return;
    this.session = null;
    const now = this.ctx.currentTime;
    const f = Math.max(0.02, fadeOut);
    s.gain.gain.cancelScheduledValues(now);
    s.gain.gain.setValueAtTime(s.gain.gain.value, now);
    s.gain.gain.linearRampToValueAtTime(0, now + f);
    for (const src of s.sources) src.stop(now + f + 0.05);
    s.sources[0]!.onended = () => {
      s.gain.disconnect();
      for (const g of s.stemGains) g.disconnect();
    };
  }

  private stopSting(fadeOut: number): void {
    const st = this.sting;
    if (!st) return;
    this.sting = null;
    const now = this.ctx.currentTime;
    st.gain.gain.cancelScheduledValues(now);
    st.gain.gain.setValueAtTime(st.gain.gain.value, now);
    st.gain.gain.linearRampToValueAtTime(0, now + Math.max(0.02, fadeOut));
    st.src.stop(now + fadeOut + 0.05);
  }

  /** Plays the results sting once (the race music fades out first). Renders it first when needed. */
  async playSting(name: "results"): Promise<void> {
    await this.prepare(name);
    const p = this.cache.get(name);
    if (!p || this.disposed) return;
    this.stopSession(0.35);
    this.stopSting(0.1);
    const src = this.ctx.createBufferSource();
    src.buffer = p.stems[0]!;
    const g = this.ctx.createGain();
    g.gain.value = 1;
    src.connect(g).connect(this.out);
    src.start(this.ctx.currentTime + 0.3);
    const st = { src, gain: g };
    this.sting = st;
    src.onended = () => {
      src.disconnect();
      g.disconnect();
      if (this.sting === st) this.sting = null;
    };
  }

  /** Track currently playing, if any. */
  get playing(): TrackId | null {
    return this.session?.id ?? null;
  }

  dispose(): void {
    if (this.disposed) return;
    this.stopSession(0.05);
    this.stopSting(0.05);
    for (const e of this.inflight.values()) e.ctrl.abort();
    this.inflight.clear();
    this.cache.clear();
    this.disposed = true;
    try {
      this.out.disconnect();
      this.limiter.disconnect();
    } catch {
      /* already disconnected */
    }
  }
}

export { ALL_TRACKS };
