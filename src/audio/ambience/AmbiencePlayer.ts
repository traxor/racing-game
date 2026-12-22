// Per-map ambience: a long seamless stereo bed, sparse random details around the listener and positional emitter loops.
//
//   const amb = new AmbiencePlayer(audioSystem, ambienceThemeForMap(mapId));
//   await amb.start();                     // renders the bed (yielding between channels) and starts it; resolves when playing
//   amb.addEmitter("fountain", position);  // positional loop (fountain | canal | lake | ice | neon); returns { remove() }
//   amb.update(listenerPos, dt);           // every frame: schedules details, fades emitters by distance
//   amb.setLevel(0.8);                     // optional extra scale (e.g. quieter while paused or underwater)
//   amb.dispose();                         // fades out and releases everything
//
// Themes (see `themes.ts` MAP_THEMES): forest = pinewood-ridge, canyon = sunset-canyon, cityDay = canal-quarter and city-test,
// cityNight = skyline-loop and city-test-night, alpine = frostline-pass, test = test-oval. Everything plays on the "ambience" bus.
import type { AudioSystem } from "../AudioSystem";
import type { Vec3Like } from "../Listener";
import { SfxPlayer } from "../sfx/SfxPlayer";
import type { LoopHandle } from "../sfx/SfxPlayer";
import { DetailScheduler } from "./detailScheduler";
import { EMITTER_CUE, EMITTER_RANGE, THEME_BED, THEME_DETAILS } from "./themes";
import type { AmbienceTheme, EmitterKind } from "./themes";

export interface EmitterHandle {
  remove(): void;
}

/** Emitter loops at once: the player's other voices are for the details. */
export const MAX_EMITTER_LOOPS = 6;
/** A running loop stops only beyond its range times this (it is silent from the range on), so the edge does not restart it. */
const STOP_RANGE = 1.15;
/** A running loop counts as this much nearer, so two emitters about equally far do not trade the last place. */
const KEEP_BIAS = 0.85;

export interface EmitterPick {
  /** Distance to the listener and audible range (m). */
  d: number;
  range: number;
  /** Its loop runs now. */
  playing: boolean;
  /** Out: its loop should run. */
  want: boolean;
}

/** Sets `want` on the (at most `max`) nearest emitters in range. Allocates nothing. */
export function pickEmitters(list: readonly EmitterPick[], max: number): void {
  for (const e of list) e.want = false;
  for (let n = 0; n < max; n++) {
    let best: EmitterPick | null = null;
    let bestScore = Infinity;
    for (const e of list) {
      if (e.want || e.d >= e.range * (e.playing ? STOP_RANGE : 1)) continue;
      const score = e.playing ? e.d * KEEP_BIAS : e.d;
      if (score < bestScore) {
        best = e;
        bestScore = score;
      }
    }
    if (!best) return;
    best.want = true;
  }
}

interface Emitter extends EmitterPick {
  kind: EmitterKind;
  pos: Vec3Like;
  loop: LoopHandle | null;
  gain: number;
}

/** Emitter level by distance: full inside 35% of its range, silent at the range, smooth between. */
export function emitterFade(distance: number, range: number): number {
  const a = range * 0.35;
  if (distance <= a) return 1;
  if (distance >= range) return 0;
  const t = (distance - a) / (range - a);
  return (1 - t) * (1 - t);
}

export class AmbiencePlayer {
  private readonly sfx: SfxPlayer;
  /** The bed has its own player: nothing can steal its voice. */
  private readonly bedSfx: SfxPlayer;
  private readonly scheduler: DetailScheduler;
  private bed: LoopHandle | null = null;
  private emitters: Emitter[] = [];
  private level = 1;
  private started = false;
  private disposed = false;

  constructor(
    system: AudioSystem,
    readonly theme: AmbienceTheme,
    seed = 1,
  ) {
    this.sfx = new SfxPlayer(system, 12);
    this.bedSfx = new SfxPlayer(system, 1);
    this.scheduler = new DetailScheduler(THEME_DETAILS[theme], seed * 7919 + 17);
  }

  async start(): Promise<void> {
    if (this.started || this.disposed) return;
    this.started = true;
    const bedCue = THEME_BED[this.theme];
    await this.bedSfx.preload([bedCue], { includeHeavy: true });
    // the emitter loops start mid-race, when the listener comes near: render them now
    await this.sfx.preload([...new Set(this.emitters.map((e) => EMITTER_CUE[e.kind]))]);
    for (const d of THEME_DETAILS[this.theme]) void this.sfx.preload([d.cue]);
    if (this.disposed) return;
    this.bed = this.bedSfx.loop(bedCue, { gain: 0 });
    this.bed.setGain(this.level, 1.5);
  }

  addEmitter(kind: EmitterKind, position: Vec3Like): EmitterHandle {
    const e: Emitter = {
      kind,
      pos: { x: position.x, y: position.y, z: position.z },
      loop: null,
      gain: 0,
      d: Infinity,
      range: EMITTER_RANGE[kind],
      playing: false,
      want: false,
    };
    this.emitters.push(e);
    if (this.started) void this.sfx.preload([EMITTER_CUE[kind]]);
    return {
      remove: () => {
        e.loop?.stop(0.3);
        e.loop = null;
        this.emitters = this.emitters.filter((x) => x !== e);
      },
    };
  }

  setLevel(level: number): void {
    this.level = Math.max(0, level);
    this.bed?.setGain(this.level, 0.3);
  }

  /** Per frame: details around the listener, which emitter loops run, their fades. */
  update(listener: Vec3Like, dt: number): void {
    if (!this.started || this.disposed) return;
    for (const ev of this.scheduler.step(dt)) {
      const position = {
        x: listener.x + Math.cos(ev.azimuth) * ev.distance,
        y: listener.y + ev.height,
        z: listener.z + Math.sin(ev.azimuth) * ev.distance,
      };
      this.sfx.play(ev.spec.cue, { position, gain: this.level });
    }
    for (const e of this.emitters) {
      e.d = Math.hypot(e.pos.x - listener.x, e.pos.y - listener.y, e.pos.z - listener.z);
      e.playing = e.loop?.active === true;
    }
    pickEmitters(this.emitters, MAX_EMITTER_LOOPS);
    for (const e of this.emitters) {
      if (!e.want) {
        e.loop?.stop(0.3);
        e.loop = null;
        continue;
      }
      if (!e.loop?.active) {
        // new in range, or its voice was stolen
        e.loop = this.sfx.loop(EMITTER_CUE[e.kind], { position: e.pos, gain: 0 });
        e.gain = 0;
      }
      const g = emitterFade(e.d, e.range) * this.level;
      if (Math.abs(g - e.gain) > 0.01) {
        e.gain = g;
        e.loop.setGain(g, 0.25);
      }
    }
  }

  dispose(): void {
    this.disposed = true;
    this.bed?.stop(0.4);
    for (const e of this.emitters) e.loop?.stop(0.3);
    this.emitters = [];
    // let the fades finish before the player releases its voices
    setTimeout(() => {
      this.sfx.dispose();
      this.bedSfx.dispose();
    }, 600);
  }
}
