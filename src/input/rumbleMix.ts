// Gamepad rumble mixer (v41 WP1). Pure and DOM-free: one-shot pulses (an envelope each) and continuous channels (set every frame)
// become two motor magnitudes, strong (the low-frequency left motor) and weak (the high-frequency right one), 0..1.
// Presentation only: it reads nothing from the sim. Deterministic (the clock is the sum of the dts) and allocation-free in `step`.
import { TUNING } from "../config/tuning";

export type RumbleKind = keyof typeof TUNING.input.rumble.kinds;
export type RumbleChannel = keyof typeof TUNING.input.rumble.channels;

export interface RumbleKindDef {
  strong: number;
  weak: number;
  attackS: number;
  holdS: number;
  decayS: number;
  cooldownS: number;
  muteS: number;
  echoDelayS?: number;
  echoScale?: number;
}
export interface RumbleConfig {
  cap: number;
  knee: number;
  attackFloorS: number;
  smoothS: number;
  quantise: number;
  kinds: Record<RumbleKind, RumbleKindDef>;
  channels: Record<RumbleChannel, { strong: number; weak: number; hzMin?: number; hzMax?: number }>;
}

export const CHANNELS: readonly RumbleChannel[] = ["scrape", "surface", "gatling", "boost", "incoming"];
const KIND_NAMES = Object.keys(TUNING.input.rumble.kinds) as RumbleKind[];
const MAX_PULSES = 12;
/** A pulse is dead once its decay has fallen below this share of its peak. */
const DEAD = 0.01;

interface Pulse {
  alive: boolean;
  kind: number;
  /** Mixer time the pulse starts (an echo starts later than the call). */
  start: number;
  strength: number;
  strongPeak: number;
  weakPeak: number;
  attackS: number;
  holdS: number;
  decayS: number;
  muteS: number;
}

export interface RumbleOut {
  strong: number;
  weak: number;
}

/** Soft clip: linear up to `knee`, then eased towards `cap` (never above it). */
export function softClip(x: number, knee: number, cap: number): number {
  if (x <= knee) return x;
  const room = cap - knee;
  return knee + room * (1 - Math.exp(-(x - knee) / room));
}

export class RumbleMixer {
  private t = 0;
  private readonly pulses: Pulse[] = [];
  private readonly lastStart: number[];
  private readonly target: number[] = CHANNELS.map(() => 0);
  private readonly smooth: number[] = CHANNELS.map(() => 0);
  /** The newest pulses (kind + strength), for the debug view. */
  readonly recent: { kind: RumbleKind; strength: number; t: number }[] = [];
  readonly out: RumbleOut = { strong: 0, weak: 0 };

  constructor(readonly cfg: RumbleConfig = TUNING.input.rumble as unknown as RumbleConfig) {
    for (let i = 0; i < MAX_PULSES; i++)
      this.pulses.push({
        alive: false,
        kind: 0,
        start: 0,
        strength: 0,
        strongPeak: 0,
        weakPeak: 0,
        attackS: 0,
        holdS: 0,
        decayS: 0,
        muteS: 0,
      });
    this.lastStart = KIND_NAMES.map(() => -1e9);
  }

  get time(): number {
    return this.t;
  }

  /** A one-shot. Ignored inside the kind's cooldown. Strength 0..1 scales both motors. */
  pulse(kind: RumbleKind, strength: number): boolean {
    const def = this.cfg.kinds[kind];
    const k = KIND_NAMES.indexOf(kind);
    if (!def || k < 0 || !(strength > 0)) return false;
    if (this.t - this.lastStart[k]! < def.cooldownS) return false;
    this.lastStart[k] = this.t;
    const s = Math.min(1, strength);
    this.spawn(k, def, s, this.t);
    if (def.echoDelayS) this.spawn(k, def, s * (def.echoScale ?? 1), this.t + def.echoDelayS);
    this.recent.push({ kind, strength: s, t: this.t });
    if (this.recent.length > 8) this.recent.shift();
    return true;
  }

  private spawn(k: number, def: RumbleKindDef, s: number, start: number): void {
    // a free slot, else the oldest one is replaced
    let slot = this.pulses[0]!;
    for (const p of this.pulses) {
      if (!p.alive) {
        slot = p;
        break;
      }
      if (p.start < slot.start) slot = p;
    }
    slot.alive = true;
    slot.kind = k;
    slot.start = start;
    slot.strength = s;
    slot.strongPeak = def.strong * s;
    slot.weakPeak = def.weak * s;
    slot.attackS = Math.max(def.attackS, this.cfg.attackFloorS);
    slot.holdS = def.holdS;
    slot.decayS = Math.max(def.decayS, 1e-3);
    slot.muteS = def.muteS;
  }

  /** A continuous channel's level 0..1 (call every frame; it eases in and out). */
  level(channel: RumbleChannel, value: number): void {
    const i = CHANNELS.indexOf(channel);
    if (i >= 0) this.target[i] = value > 0 ? Math.min(1, value) : 0;
  }

  /** Drops everything (a new race, the pad is no longer wanted). */
  clear(): void {
    for (const p of this.pulses) p.alive = false;
    for (let i = 0; i < this.target.length; i++) {
      this.target[i] = 0;
      this.smooth[i] = 0;
    }
    this.lastStart.fill(-1e9);
    this.recent.length = 0;
    this.out.strong = 0;
    this.out.weak = 0;
  }

  /** Advances the clock by `dt` and returns the motors (a reused object). */
  step(dt: number): RumbleOut {
    if (dt > 0) this.t += dt;
    const t = this.t;
    let strong = 0;
    let weak = 0;
    let muted = false;
    for (const p of this.pulses) {
      if (!p.alive) continue;
      const age = t - p.start;
      if (age < 0) continue; // an echo not yet started
      let env: number;
      if (age < p.attackS) env = age / p.attackS;
      else if (age < p.attackS + p.holdS) env = 1;
      else {
        env = Math.exp(-(age - p.attackS - p.holdS) / p.decayS);
        if (env < DEAD) {
          p.alive = false;
          continue;
        }
      }
      if (age < p.muteS) muted = true;
      strong += p.strongPeak * env;
      weak += p.weakPeak * env;
    }
    const k = dt > 0 ? 1 - Math.exp(-dt / Math.max(this.cfg.smoothS, 1e-3)) : 0;
    for (let i = 0; i < CHANNELS.length; i++) {
      this.smooth[i] = this.smooth[i]! + (this.target[i]! - this.smooth[i]!) * k;
      if (muted) continue;
      const lv = this.smooth[i]!;
      if (lv < 1e-3) continue;
      const ch = this.cfg.channels[CHANNELS[i]!];
      let m = lv;
      if (ch.hzMin !== undefined && ch.hzMax !== undefined) {
        // a pulse train that gets faster as the level rises: half the time on, half off
        const hz = ch.hzMin + (ch.hzMax - ch.hzMin) * lv;
        m = lv * (Math.floor(t * hz * 2) % 2 === 0 ? 1 : 0.25);
      }
      strong += ch.strong * m;
      weak += ch.weak * m;
    }
    const q = this.cfg.quantise;
    const cap = this.cfg.cap;
    this.out.strong = Math.min(cap, Math.round(softClip(strong, this.cfg.knee, cap) * q) / q);
    this.out.weak = Math.min(cap, Math.round(softClip(weak, this.cfg.knee, cap) * q) / q);
    return this.out;
  }
}
