// The game's audio core (browser only; never import this from sim / server code).
//
// One lazily created AudioContext and the bus graph:
//
//   music sources -> [music duck] -> [music level] ------------------------------+
//   engine / sfx / ambience buses -> [effects pause duck] -> [lowpass] -> [effects level] -> [master] -> limiter -> out
//   ui bus -> [ui level = effects level] -----------------------------------------+
//
// API summary
//   const audio = new AudioSystem();            // or new AudioSystem({ context, destination }) to wrap an existing context (audio lab)
//   audio.installUnlock(window);                 // resume on the first pointerdown / keydown / touch / gamepad press
//   audio.setVolumes({ master, music, effects }); // 0..1 each (perceptual: gain = v^2), ramped; partial updates allowed
//   audio.bus("music" | "engine" | "sfx" | "ambience" | "ui")  // AudioNode to connect sources to
//   audio.setPaused(true)                        // effects + ambience -12 dB and a lowpass sweep to 800 Hz; music -6 dB
//   audio.duckMusic(-9, 1.2)                     // dip the music by 9 dB, then recover over 1.2 s (countdown, explosions)
//   audio.setTunnelMix({ wet, ambience, music })  // tunnel: reverb send level (engine + sfx buses feed a tube impulse response),
//                                                //   ambience bus and music level factors (1 = untouched); ramped, convolver built lazily
//   audio.suspendWhenHidden()                    // suspend the context while the tab is hidden; returns a disposer
//   audio.context / audio.running / audio.stats() / audio.dispose()
import type { Vec3Like } from "./Listener";
import { tunnelImpulse } from "./tunnelIr";

/** The generated music is mastered hot (about -13 LUFS): sit it under the game's effects at the same slider value. */
const MUSIC_TRIM = 0.5; // -6 dB

export type BusName = "music" | "engine" | "sfx" | "ambience" | "ui";
export interface Volumes {
  master: number;
  music: number;
  effects: number;
}
export interface AudioStats {
  state: AudioContextState | "none";
  /** Voices currently playing in SfxPlayer(s). */
  voices: number;
  /** Cue buffers cached for this context. */
  buffers: number;
  /** Voices stolen / dropped by the policy since creation. */
  stolen: number;
  dropped: number;
  volumes: Volumes;
  paused: boolean;
}

const RAMP = 0.04;
const PAUSE_FADE = 0.18;
export const PAUSE_EFFECTS_DB = -12;
export const PAUSE_MUSIC_DB = -6;
export const PAUSE_LOWPASS_HZ = 800;

export const dbToLin = (db: number): number => Math.pow(10, db / 20);

/** 0.1 s of 8 kHz mono silence as a WAV data URI (the iOS media-session primer below). */
function silentWavUri(): string {
  const n = 800;
  const buf = new Uint8Array(44 + n);
  const v = new DataView(buf.buffer);
  const str = (o: number, t: string): void => {
    for (let i = 0; i < t.length; i++) buf[o + i] = t.charCodeAt(i);
  };
  str(0, "RIFF");
  v.setUint32(4, 36 + n, true);
  str(8, "WAVEfmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, 8000, true);
  v.setUint32(28, 8000, true);
  v.setUint16(32, 1, true);
  v.setUint16(34, 8, true); // 8-bit: 128 = silence
  str(36, "data");
  v.setUint32(40, n, true);
  buf.fill(128, 44);
  let bin = "";
  for (const b of buf) bin += String.fromCharCode(b);
  return `data:audio/wav;base64,${btoa(bin)}`;
}

let sessionPrimed = false;
let primer: HTMLAudioElement | null = null;

/**
 * iOS routes Web Audio through the "ambient" audio session, which the ring / silent switch mutes: on a phone in silent
 * mode the game is silent. Safari 16.4+ has `navigator.audioSession`; "playback" ignores the switch, like a video. Older
 * iOS: playing an HTML media element inside the gesture moves the page to the playback category (a looping silent clip).
 * Called from every unlock gesture until it has worked once.
 */
function playbackSession(): void {
  if (sessionPrimed || typeof navigator === "undefined" || typeof document === "undefined") return;
  const session = (navigator as unknown as { audioSession?: { type: string } }).audioSession;
  if (session) {
    try {
      session.type = "playback";
      sessionPrimed = true;
      return;
    } catch {
      // fall through to the media primer
    }
  }
  if (!/iPad|iPhone|iPod|Macintosh/.test(navigator.userAgent) || navigator.maxTouchPoints === 0) {
    sessionPrimed = true; // only iOS needs the primer
    return;
  }
  try {
    primer ??= Object.assign(document.createElement("audio"), { src: silentWavUri(), loop: true });
    primer.setAttribute("playsinline", "");
    primer.setAttribute("x-webkit-airplay", "deny");
    void primer
      .play()
      .then(() => {
        sessionPrimed = true;
      })
      .catch(() => undefined);
  } catch {
    // no media element support: nothing more to try
  }
}
/** Slider value (0..1) to gain: a square law, which feels linear in loudness. */
export const volumeToGain = (v: number): number => {
  const c = Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0));
  return c * c;
};

export class AudioSystem {
  private ctx: AudioContext | null = null;
  private nodes: {
    master: GainNode;
    limiter: DynamicsCompressorNode;
    musicDuck: GainNode;
    musicTunnel: GainNode;
    musicLevel: GainNode;
    effectsPause: GainNode;
    effectsLp: BiquadFilterNode;
    effectsLevel: GainNode;
    uiLevel: GainNode;
    engine: GainNode;
    sfx: GainNode;
    ambience: GainNode;
    ui: GainNode;
    reverbSend: GainNode;
    reverbWet: GainNode;
  } | null = null;
  /** The tunnel convolver (built the first time the wet level rises) and the last mix applied. */
  private convolver: ConvolverNode | null = null;
  private convolverOn = false;
  private convolverTimer: ReturnType<typeof setTimeout> | null = null;
  private tunnelMix = { wet: 0, ambience: 1, music: 1 };
  private volumes: Volumes = { master: 1, music: 0.7, effects: 1 };
  private paused = false;
  private duckTimer: ReturnType<typeof setTimeout> | null = null;
  private unlocked = false;
  private disposers: (() => void)[] = [];
  /** Counters the players keep up to date (read by `stats()`). */
  readonly counters = { voices: 0, buffers: 0, stolen: 0, dropped: 0 };

  constructor(private readonly opts: { context?: AudioContext; destination?: AudioNode } = {}) {
    if (opts.context) this.unlocked = true;
  }

  /** The AudioContext (created on first access; it starts "suspended" until `unlock()`). */
  get context(): AudioContext {
    return this.ensure().ctx;
  }

  /** True when the context exists and is running (sounds can play). */
  get running(): boolean {
    return this.ctx?.state === "running";
  }

  /** The pause menu is up (also online, where the race goes on behind it). */
  get isPaused(): boolean {
    return this.paused;
  }

  private ensure(): { ctx: AudioContext; n: NonNullable<AudioSystem["nodes"]> } {
    if (this.ctx && this.nodes) return { ctx: this.ctx, n: this.nodes };
    const Ctor =
      window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    // 48 kHz so the pre-rendered buffers (dsp.ts SAMPLE_RATE) need no resampling
    const ctx = this.opts.context ?? new Ctor({ latencyHint: "interactive", sampleRate: 48000 });
    const g = (): GainNode => ctx.createGain();
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -6;
    limiter.knee.value = 6;
    limiter.ratio.value = 12;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.2;
    const master = g();
    const musicDuck = g();
    const musicTunnel = g();
    const musicLevel = g();
    const effectsPause = g();
    const effectsLp = ctx.createBiquadFilter();
    effectsLp.type = "lowpass";
    effectsLp.frequency.value = 22000;
    effectsLp.Q.value = 0.5;
    const effectsLevel = g();
    const uiLevel = g();
    const engine = g();
    const sfx = g();
    const ambience = g();
    const ui = g();
    const reverbSend = g();
    const reverbWet = g();
    reverbWet.gain.value = 0;
    musicDuck.connect(musicTunnel).connect(musicLevel).connect(master);
    engine.connect(effectsPause);
    sfx.connect(effectsPause);
    // tunnel reverb: the engine and sfx buses also feed the send; the convolver between send and wet is connected on demand
    engine.connect(reverbSend);
    sfx.connect(reverbSend);
    reverbWet.connect(effectsPause);
    ambience.connect(effectsPause);
    effectsPause.connect(effectsLp).connect(effectsLevel).connect(master);
    ui.connect(uiLevel).connect(master);
    master.connect(limiter).connect(this.opts.destination ?? ctx.destination);
    this.ctx = ctx;
    this.nodes = {
      master,
      limiter,
      musicDuck,
      musicTunnel,
      musicLevel,
      effectsPause,
      effectsLp,
      effectsLevel,
      uiLevel,
      engine,
      sfx,
      ambience,
      ui,
      reverbSend,
      reverbWet,
    };
    this.applyVolumes(true);
    this.applyPause(true);
    return { ctx, n: this.nodes };
  }

  /** Node to connect a source to. */
  bus(name: BusName): AudioNode {
    const { n } = this.ensure();
    switch (name) {
      case "music":
        return n.musicDuck;
      case "engine":
        return n.engine;
      case "sfx":
        return n.sfx;
      case "ambience":
        return n.ambience;
      case "ui":
        return n.ui;
    }
  }

  /** Resumes the context (must be called from a user gesture the first time). Safe to call repeatedly. */
  unlock(): Promise<void> {
    const { ctx } = this.ensure();
    this.unlocked = true;
    playbackSession();
    // iOS also reports "interrupted" (calls, Siri, another app's audio, fullscreen changes): resume it like "suspended"
    const state = ctx.state as string;
    if ((state === "suspended" || state === "interrupted") && !this.hiddenSuspended) {
      return ctx.resume().catch(() => undefined);
    }
    return Promise.resolve();
  }
  private hiddenSuspended = false;

  /**
   * Listens on `target` (window / document) for the first pointerdown, keydown or touchend and polls the gamepads
   * until one has a button pressed (a pad press is not always a user activation, but resume is tried anyway).
   * Removes itself after the first successful unlock. Returns a disposer.
   */
  installUnlock(target: EventTarget): () => void {
    const events = ["pointerdown", "keydown", "touchend", "click", "mousedown"]; // iOS Safari only unlocks on touchend / click
    let poll: ReturnType<typeof setInterval> | null = null;
    const done = (): void => {
      events.forEach((e) => target.removeEventListener(e, onGesture, true));
      if (poll !== null) clearInterval(poll);
      poll = null;
    };
    // The listeners stay armed for the page's life: iOS can suspend or interrupt a running context at any time (screen
    // lock, a call, backgrounding) and only a later gesture may resume it. A gesture while running costs one check.
    const onGesture = (): void => {
      if (this.ctx?.state === "running" && sessionPrimed) return;
      void this.unlock();
    };
    events.forEach((e) => target.addEventListener(e, onGesture, true));
    if (typeof navigator !== "undefined" && typeof navigator.getGamepads === "function") {
      poll = setInterval(() => {
        if (this.ctx?.state === "running") return;
        const pads = navigator.getGamepads();
        for (const p of pads)
          if (p?.buttons.some((b) => b.pressed)) {
            onGesture();
            return;
          }
      }, 250);
    }
    this.disposers.push(done);
    return done;
  }

  /** Master / music / effects levels in 0..1 (partial updates are fine); applied with short ramps. */
  setVolumes(v: Partial<Volumes>): void {
    this.volumes = { ...this.volumes, ...v };
    if (this.ctx) this.applyVolumes(false);
  }

  private applyVolumes(immediate: boolean): void {
    const n = this.nodes;
    const ctx = this.ctx;
    if (!n || !ctx) return;
    const set = (p: AudioParam, v: number): void => {
      if (immediate) p.setValueAtTime(v, ctx.currentTime);
      else p.setTargetAtTime(v, ctx.currentTime, RAMP);
    };
    set(n.master.gain, volumeToGain(this.volumes.master));
    set(n.musicLevel.gain, volumeToGain(this.volumes.music) * MUSIC_TRIM);
    set(n.effectsLevel.gain, volumeToGain(this.volumes.effects));
    set(n.uiLevel.gain, volumeToGain(this.volumes.effects));
  }

  /** Pause: effects + ambience duck 12 dB behind a lowpass sweep to 800 Hz, music 6 dB down. UI sounds stay clear. */
  setPaused(on: boolean): void {
    this.paused = on;
    if (this.ctx) this.applyPause(false);
  }

  private pauseMusicFactor(): number {
    return this.paused ? dbToLin(PAUSE_MUSIC_DB) : 1;
  }

  private applyPause(immediate: boolean): void {
    const n = this.nodes;
    const ctx = this.ctx;
    if (!n || !ctx) return;
    const tc = immediate ? 0.001 : PAUSE_FADE / 3;
    n.effectsPause.gain.setTargetAtTime(this.paused ? dbToLin(PAUSE_EFFECTS_DB) : 1, ctx.currentTime, tc);
    n.effectsLp.frequency.cancelScheduledValues(ctx.currentTime);
    n.effectsLp.frequency.setTargetAtTime(
      this.paused ? PAUSE_LOWPASS_HZ : 22000,
      ctx.currentTime,
      immediate ? 0.001 : PAUSE_FADE / 2,
    );
    if (!this.duckTimer) n.musicDuck.gain.setTargetAtTime(this.pauseMusicFactor(), ctx.currentTime, tc);
  }

  /** Dips the music by `db` (negative) now and brings it back over `seconds` (ducks under the countdown and big blasts). */
  duckMusic(db: number, seconds: number): void {
    const n = this.nodes;
    const ctx = this.ctx;
    if (!n || !ctx) return;
    const target = this.pauseMusicFactor() * dbToLin(Math.min(0, db));
    n.musicDuck.gain.cancelScheduledValues(ctx.currentTime);
    n.musicDuck.gain.setTargetAtTime(target, ctx.currentTime, 0.03);
    if (this.duckTimer) clearTimeout(this.duckTimer);
    this.duckTimer = setTimeout(
      () => {
        this.duckTimer = null;
        if (this.ctx && this.nodes)
          this.nodes.musicDuck.gain.setTargetAtTime(
            this.pauseMusicFactor(),
            this.ctx.currentTime,
            Math.max(0.05, seconds / 3),
          );
      },
      Math.max(0, seconds * 1000 * 0.35),
    );
  }

  /**
   * Tunnel mix (RaceAudio sets it every frame from the listener's tunnel depth; see mixLogic `tunnelMix`): `wet` is the
   * gain of the reverb return (0 = no reverb, the convolver is disconnected), `ambience` and `music` scale those buses
   * (1 = untouched). Ramped, and a no-op while nothing changed.
   */
  setTunnelMix(m: { wet: number; ambience: number; music: number }): void {
    const n = this.nodes;
    const ctx = this.ctx;
    const prev = this.tunnelMix;
    if (
      Math.abs(m.wet - prev.wet) < 0.004 &&
      Math.abs(m.ambience - prev.ambience) < 0.004 &&
      Math.abs(m.music - prev.music) < 0.004
    )
      return;
    this.tunnelMix = { ...m };
    if (!n || !ctx) return;
    if (m.wet > 0.01 && !this.convolverOn) {
      const conv = this.ensureConvolver();
      if (conv) {
        n.reverbSend.connect(conv);
        this.convolverOn = true;
      }
    }
    n.reverbWet.gain.setTargetAtTime(m.wet, ctx.currentTime, 0.1);
    n.ambience.gain.setTargetAtTime(m.ambience, ctx.currentTime, 0.12);
    n.musicTunnel.gain.setTargetAtTime(m.music, ctx.currentTime, 0.15);
    if (m.wet < 0.002 && this.convolverOn && this.convolver && !this.convolverTimer) {
      // the return fades out first; then stop feeding the convolver (it would run on silence)
      this.convolverTimer = setTimeout(() => {
        this.convolverTimer = null;
        const conv = this.convolver;
        if (!conv || !this.nodes || this.tunnelMix.wet >= 0.002) return;
        this.convolverOn = false;
        try {
          this.nodes.reverbSend.disconnect(conv);
        } catch {
          /* not connected */
        }
      }, 1500);
    }
  }

  /**
   * Builds the tunnel convolver and its impulse response now (not connected until the wet level rises), so the first
   * approach to a tunnel mouth does not render it on the main thread. Cached for the life of this AudioSystem.
   * Returns the CPU ms spent (0 when it already existed).
   */
  prepareTunnel(): number {
    const t0 = performance.now();
    const had = this.convolver !== null;
    this.ensureConvolver();
    return had ? 0 : performance.now() - t0;
  }

  private ensureConvolver(): ConvolverNode | null {
    if (this.convolver) return this.convolver;
    const n = this.nodes ?? this.ensure().n;
    const ctx = this.ctx!;
    const sr = ctx.sampleRate;
    const ir = tunnelImpulse(sr);
    const buf = ctx.createBuffer(2, ir[0]!.length, sr);
    buf.getChannelData(0).set(ir[0]!);
    buf.getChannelData(1).set(ir[1]!);
    const conv = ctx.createConvolver();
    conv.buffer = buf;
    conv.connect(n.reverbWet);
    this.convolver = conv;
    return conv;
  }

  /** Suspends the context while the tab is hidden and resumes it when visible again (only after an unlock). Returns a disposer. */
  suspendWhenHidden(): () => void {
    const onVis = (): void => {
      const ctx = this.ctx;
      if (!ctx) return;
      if (document.hidden) {
        this.hiddenSuspended = true;
        if (ctx.state === "running") void ctx.suspend().catch(() => undefined);
      } else {
        this.hiddenSuspended = false;
        const st = ctx.state as string;
        if (this.unlocked && (st === "suspended" || st === "interrupted")) void ctx.resume().catch(() => undefined);
      }
    };
    document.addEventListener("visibilitychange", onVis);
    const off = (): void => document.removeEventListener("visibilitychange", onVis);
    this.disposers.push(off);
    return off;
  }

  stats(): AudioStats {
    return {
      state: this.ctx?.state ?? "none",
      voices: this.counters.voices,
      buffers: this.counters.buffers,
      stolen: this.counters.stolen,
      dropped: this.counters.dropped,
      volumes: { ...this.volumes },
      paused: this.paused,
    };
  }

  /** Closes the context and removes every listener. */
  dispose(): void {
    if (this.duckTimer) clearTimeout(this.duckTimer);
    this.duckTimer = null;
    for (const d of this.disposers.splice(0)) d();
    if (this.ctx && !this.opts.context) void this.ctx.close().catch(() => undefined);
    this.ctx = null;
    this.nodes = null;
    if (this.convolverTimer) clearTimeout(this.convolverTimer);
    this.convolverTimer = null;
    this.convolver = null;
    this.convolverOn = false;
    this.tunnelMix = { wet: 0, ambience: 1, music: 1 };
    this.counters.voices = 0;
    this.counters.buffers = 0;
  }
}

/** Helper for callers holding a plain position: Vec3Like re-export so audio users need one import. */
export type { Vec3Like };
