// The App's audio: one AudioSystem, the UI sound player, the music (menu theme, race track, results sting) and the
// garage's idling engine. Browser only: main.ts constructs it (never in the sim or the server) and hands it to the App,
// which passes it to each RaceSession (RaceAudio) and tells it the app state.
//
//   const audio = new AppAudio({ volumes: settings.audio, mute: params.has("mute") });
//   audio.setVolumes(settings.audio);   // on every settings change
//   audio.ui("uiSelect");               // menu sounds
//   audio.garage("striker" | null);     // the garage's idling engine (null: leave the garage)
//   audio.onAppState(state);            // pause lowpass, music: menu theme / race track / results sting
//   audio.stats();                      // window.__game.audioStats()
import { AudioSystem } from "./AudioSystem";
import type { AudioStats, Volumes } from "./AudioSystem";
import { SfxPlayer } from "./sfx/SfxPlayer";
import type { PlayOpts } from "./sfx/SfxPlayer";
import type { SfxCueId } from "./sfx/cues";
import { SLOW_CUES, raceCueList, raceCueMapOf } from "./sfx/raceCues";
import type { MapDefinition } from "../maps/types";
import { MAX_OTHER_ENGINES } from "./mixLogic";
import { EngineVoice, loadEngineWorklet } from "./engine/EngineVoice";
import { engineProfileFor } from "./engine/profiles";
import { MusicPlayer } from "./music/MusicPlayer";
import { trackIdForMap } from "./music/styles";
import type { TrackId } from "./music/styles";
import { resolveCarSpec, gearboxSpecOf } from "../vehicle/CarClass";
import type { CarClassId } from "../vehicle/CarClass";
import type { AppState } from "../app/AppState";

export interface AppAudioStats extends AudioStats {
  /** Engine voices alive (race view, nearby cars, garage), including those fading out. */
  engineVoices: number;
  /** Race audio views alive (0 outside a race). */
  raceViews: number;
  muted: boolean;
  music: { playing: TrackId | null; cachedMB: number; want: string };
}

type MusicWant = "none" | "menu" | "race" | "results";

export class AppAudio {
  readonly system: AudioSystem;
  private readonly uiPlayer: SfxPlayer;
  private readonly muted: boolean;
  private musicPlayer: MusicPlayer | null = null;
  /** Counters the race view and the garage keep up to date. */
  readonly live = { engineVoices: 0, raceViews: 0 };

  // music director
  private want: MusicWant = "none";
  private raceTrack: TrackId | null = null;
  private raceActive = false;
  private raceIntensity = 0.3;
  private finalLapPending = false;
  private finalLapSent = false;
  private stingPlayed = false;
  private preparing = new Set<string>();
  private abort: AbortController | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;

  // garage engine
  private garageVoice: EngineVoice | null = null;
  private garageClass: CarClassId | null = null;
  private garageTimer: ReturnType<typeof setInterval> | null = null;
  private garageRpm = 0;
  private garageBlipUntil = 0;
  private readonly offs: (() => void)[] = [];

  // menu-idle prerender of the race cues (see `startIdlePrerender`)
  private idleToken = 0;
  private idleRunning = false;
  private idleSince = 0;
  private lastInput = 0;
  private idleListening = false;

  /** Touch devices: the race view runs the view car plus 2 other engines instead of 3 (RaceAudio reads this). */
  readonly maxOtherEngines: number;

  constructor(opts: { volumes: Volumes; mute?: boolean; lowPower?: boolean }) {
    this.muted = !!opts.mute;
    this.maxOtherEngines = opts.lowPower ? 2 : MAX_OTHER_ENGINES;
    this.system = new AudioSystem();
    this.offs.push(this.system.installUnlock(window), this.system.suspendWhenHidden());
    this.setVolumes(opts.volumes);
    this.uiPlayer = new SfxPlayer(this.system);
    this.timer = setInterval(() => this.syncMusic(), 400);
    void this.uiPlayer.preload(["uiHover", "uiSelect", "uiBack", "uiTick", "garageClass", "garagePaint", "startRace"], {
      sliceMs: 4,
    });
  }

  /** Master / music / effects levels from the settings (`?mute` keeps master at 0 without touching the saved value). */
  setVolumes(v: Volumes): void {
    this.system.setVolumes({ ...v, master: this.muted ? 0 : v.master });
  }

  /** A menu sound (flat, on the ui bus). */
  ui(cue: SfxCueId, opts?: PlayOpts): void {
    this.uiPlayer.play(cue, opts);
  }

  get music(): MusicPlayer {
    this.musicPlayer ??= new MusicPlayer(this.system.context, this.system.bus("music"));
    return this.musicPlayer;
  }

  // ------------------------------------------------------------------ app state: pause, music

  onAppState(s: AppState): void {
    this.system.setPaused(s.kind === "paused");
    if (s.kind !== "menu" && s.kind !== "lobby") this.idleToken++; // a load or race owns the main thread: the idle render stops
    switch (s.kind) {
      case "menu":
      case "lobby":
        this.setWant("menu");
        break;
      case "loading":
        if (this.want !== "race") {
          this.raceTrack = trackIdForMap(s.setup.mapId);
          this.raceActive = false;
          this.finalLapPending = false;
          this.finalLapSent = false;
          this.raceIntensity = 0.3;
          this.setWant("race");
          this.prepare(this.raceTrack);
        }
        break;
      case "race":
      case "paused":
        if (this.want !== "race") {
          this.raceTrack = trackIdForMap(s.setup.mapId);
          this.raceActive = true;
          this.setWant("race");
          this.prepare(this.raceTrack);
        }
        break;
      case "results":
        this.setWant("results");
        break;
      default:
        break;
    }
  }

  private setWant(w: MusicWant): void {
    if (this.want === w) return;
    this.want = w;
    if (w === "results") this.stingPlayed = false;
    if (w !== "race") {
      this.raceActive = false;
      this.abort?.abort();
      this.abort = null;
    }
    this.syncMusic();
  }

  private prepare(id: TrackId | "results"): void {
    if (this.preparing.has(id) || !this.system.running) return;
    const m = this.music;
    if (m.isReady(id)) return;
    this.preparing.add(id);
    const race = id !== "menu" && id !== "results";
    if (race) this.abort ??= new AbortController(); // only a race track is abandoned when the race is
    m.prepare(id, race ? this.abort!.signal : undefined)
      .catch(() => undefined)
      .finally(() => {
        this.preparing.delete(id);
        this.syncMusic();
      });
  }

  /** The race view says the race scene is on screen (first frame): the track may start (soft, under the countdown). */
  raceStarted(): void {
    this.raceActive = true;
    this.syncMusic();
  }
  /** The race view's intensity (0..1) every ~0.5 s. */
  setRaceIntensity(x: number): void {
    this.raceIntensity = x;
    if (this.musicPlayer?.playing === this.raceTrack) this.musicPlayer?.setIntensity(x);
  }
  /** The final lap begins. */
  finalLap(): void {
    this.finalLapPending = true;
    this.syncMusic();
  }

  /** A race restarted in place: the next final lap counts again. */
  resetFinalLap(): void {
    this.finalLapPending = false;
    this.finalLapSent = false;
    this.raceIntensity = 0.3; // the grid's, as at a load: the race view sends its own within half a second
    this.musicPlayer?.resetFinalLap(this.raceIntensity);
  }

  private syncMusic(): void {
    if (!this.system.running) return; // before the first gesture nothing plays; the timer retries
    const m = this.music;
    switch (this.want) {
      case "menu":
        if (m.playing !== null && m.playing !== "menu") m.stop(1.2); // leaving a race
        if (m.playing !== "menu") {
          if (m.isReady("menu")) m.play("menu", { fadeIn: 2 });
          else this.prepare("menu");
        }
        break;
      case "race": {
        const id = this.raceTrack;
        if (!id) break;
        if (m.playing === "menu") m.stop(1.2);
        if (!this.raceActive) {
          this.prepare(id);
          break;
        }
        if (m.playing !== id) {
          if (m.isReady(id)) {
            if (m.play(id, { fadeIn: 1.5, intensity: this.raceIntensity })) this.finalLapSent = false;
          } else this.prepare(id);
        }
        if (m.playing === id && this.finalLapPending && !this.finalLapSent) {
          m.finalLap();
          this.finalLapSent = true;
        }
        break;
      }
      case "results":
        if (!this.stingPlayed) {
          this.stingPlayed = true;
          m.stop(1);
          void m.playSting("results").catch(() => undefined);
        }
        break;
      default:
        break;
    }
  }

  // ------------------------------------------------------------------ menu-idle cue prerender

  /**
   * Renders the race cues of every map while the menu sits idle (App calls it ~2 s after entering the menu or lobby): the
   * first map's list first, then the others'. Cached per AudioContext, so `RaceAudio.prepare` finds them done and only
   * renders what is missing. Slices of ~8 ms with a gap (the backdrop keeps animating). Cues over ~30 ms (`SLOW_CUES`)
   * come last and only once the menu has been open for 5 s and the user has not touched it for 1 s. Stops at the next
   * check when a load starts (`onAppState`); calling it again resumes (finished cues are skipped).
   */
  startIdlePrerender(firstMapId: string, maps: readonly MapDefinition[]): void {
    if (this.idleRunning) return;
    this.idleRunning = true;
    this.idleSince = performance.now();
    this.lastInput = this.idleSince;
    if (!this.idleListening && typeof window !== "undefined") {
      this.idleListening = true;
      const mark = (): void => {
        this.lastInput = performance.now();
      };
      const evs = ["pointermove", "pointerdown", "keydown", "wheel"];
      for (const e of evs) window.addEventListener(e, mark, { passive: true });
      this.offs.push(() => evs.forEach((e) => window.removeEventListener(e, mark)));
    }
    const token = ++this.idleToken;
    const stop = (): boolean => this.idleToken !== token;
    const ordered = [...maps].sort((a, b) => (a.id === firstMapId ? -1 : b.id === firstMapId ? 1 : 0));
    const fast: SfxCueId[] = [];
    const slow: SfxCueId[] = [];
    const seen = new Set<SfxCueId>();
    for (const m of ordered) {
      for (const id of raceCueList(raceCueMapOf(m))) {
        if (seen.has(id)) continue;
        seen.add(id);
        (SLOW_CUES.has(id) ? slow : fast).push(id);
      }
    }
    void (async () => {
      try {
        await this.uiPlayer.preload(fast, { sliceMs: 8, gapMs: 8, shouldStop: stop });
        // the slow ones: wait for a quiet menu
        while (!stop() && slow.length > 0) {
          const t = performance.now();
          if (t - this.idleSince >= 5000 && t - this.lastInput >= 1000) {
            let interrupted = false;
            await this.uiPlayer.preload(slow, {
              sliceMs: 8,
              gapMs: 8,
              shouldStop: () => {
                if (!stop() && performance.now() - this.lastInput < 1000) interrupted = true;
                return stop() || interrupted;
              },
            });
            if (!interrupted) break; // all rendered (or stopped by a load)
          }
          await new Promise<void>((r) => setTimeout(r, 500));
        }
      } finally {
        this.idleRunning = false;
      }
    })();
  }

  // ------------------------------------------------------------------ garage engine

  /** Starts (or retargets) the garage's idling engine of `classId`, with a rev blip on a change; null stops it. */
  garage(classId: CarClassId | null): void {
    if (classId === this.garageClass) return;
    const hadVoice = this.garageVoice !== null;
    this.stopGarage();
    this.garageClass = classId;
    if (classId === null) return;
    const gb = gearboxSpecOf(resolveCarSpec(classId));
    const ctx = this.system.context;
    void loadEngineWorklet(ctx).catch(() => undefined);
    const voice = new EngineVoice(ctx, this.system.bus("engine"), engineProfileFor(classId), { spatial: false });
    this.live.engineVoices++;
    voice.setGain(0.45);
    this.garageVoice = voice;
    this.garageRpm = gb.idleRpm;
    this.garageBlipUntil = performance.now() + (hadVoice ? 650 : 0);
    voice.trigger("starter", 0.6);
    let last = performance.now();
    this.garageTimer = setInterval(() => {
      const now = performance.now();
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      const blip = now < this.garageBlipUntil;
      const target = blip ? gb.idleRpm + (gb.redlineRpm - gb.idleRpm) * 0.5 : gb.idleRpm;
      this.garageRpm += (target - this.garageRpm) * (1 - Math.exp(-(blip ? 9 : 5) * dt));
      voice.update({
        rpm: this.garageRpm,
        load: blip ? 0.8 : 0.05,
        throttle: blip ? 0.8 : 0,
        shifting: false,
        shiftDir: 0,
        shiftSeq: 0,
        onLimiter: false,
        damage: 0,
        running: true,
      });
    }, 33);
  }

  private stopGarage(): void {
    if (this.garageTimer !== null) clearInterval(this.garageTimer);
    this.garageTimer = null;
    const v = this.garageVoice;
    this.garageVoice = null;
    this.garageClass = null;
    if (v) {
      v.setGain(0);
      setTimeout(() => {
        v.dispose();
        this.live.engineVoices--;
      }, 250);
    }
  }

  // ------------------------------------------------------------------ debug

  stats(): AppAudioStats {
    return {
      ...this.system.stats(),
      engineVoices: this.live.engineVoices,
      raceViews: this.live.raceViews,
      muted: this.muted,
      music: {
        playing: this.musicPlayer?.playing ?? null,
        cachedMB: Math.round(((this.musicPlayer?.cachedBytes() ?? 0) / 1048576) * 10) / 10,
        want: this.want,
      },
    };
  }

  dispose(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    this.idleToken++;
    this.stopGarage();
    this.abort?.abort();
    this.musicPlayer?.dispose();
    this.uiPlayer.dispose();
    for (const o of this.offs.splice(0)) o();
    this.system.dispose();
  }
}
