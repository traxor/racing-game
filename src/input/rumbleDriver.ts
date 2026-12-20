// Gamepad rumble driver (v41 WP2): streams the mixer's two motors to the pad as short `dual-rumble` effects.
// Feature-detects `vibrationActuator.playEffect` per pad, never throws, drops every promise, and after three failures on a pad
// stops trying for the session. No pad / no support = a silent no-op. Presentation only: it never reads or writes the sim.
//   * `playEffect` replaces the running effect, so one short effect (durationMs) goes out every refreshMs while anything is felt,
//     and a changed value goes out at once (not more often than minGapMs). Never one long effect: a dead tab stops within 90 ms.
//   * `setActive(false)` (menu, pause, results, hidden tab, spectating, a kill cam) stops the pad at once.
import { TUNING } from "../config/tuning";
import { RumbleMixer } from "./rumbleMix";
import type { RumbleChannel, RumbleKind } from "./rumbleMix";
import { vibrationScale } from "./rumbleSetting";
import type { VibrationSetting } from "./rumbleSetting";

/** What the driver needs of a pad (a real Gamepad satisfies it; the checks pass fakes). */
export interface RumblePad {
  readonly id: string;
  readonly index: number;
  readonly connected: boolean;
  readonly vibrationActuator?: {
    playEffect?: (type: string, params: Record<string, number>) => unknown;
    reset?: () => unknown;
  } | null;
}

export interface RumbleEnv {
  pads(): ArrayLike<RumblePad | null | undefined> | null;
  /** The game's pad rule (the same pads `Input.poll` reads). */
  usable(pad: RumblePad): boolean;
  /** Milliseconds, monotonic. */
  now(): number;
}

/** What the race session talks to (absent headless). */
export interface RumbleSink {
  pulse(kind: RumbleKind, strength: number): void;
  level(channel: RumbleChannel, value: number): void;
}

const R = TUNING.input.rumble;

export class RumbleDriver implements RumbleSink {
  readonly mixer: RumbleMixer;
  private active = false;
  private setting: VibrationSetting = "high";
  private scale = vibrationScale("high");
  private lastStrong = 0;
  private lastWeak = 0;
  private lastSendMs = -1e9;
  private playing = false;
  private padKey = "";
  private readonly failures = new Map<string, number>();
  private readonly failedAt = new Map<string, number>();
  private testUntilMs = 0;
  /** Debug counters. */
  sends = 0;
  stops = 0;

  constructor(
    private readonly env: RumbleEnv,
    mixer?: RumbleMixer,
  ) {
    this.mixer = mixer ?? new RumbleMixer();
  }

  setLevel(v: VibrationSetting): void {
    this.setting = v;
    this.scale = vibrationScale(v);
    if (this.scale <= 0) this.stopAll();
  }

  get vibration(): VibrationSetting {
    return this.setting;
  }

  /** The App's gate: own car, in a race, not paused, tab visible. False stops the pad and forgets what was mixed. */
  setActive(on: boolean): void {
    if (on === this.active) return;
    this.active = on;
    if (!on) this.stopAll();
  }

  get isActive(): boolean {
    return this.active;
  }

  pulse(kind: RumbleKind, strength: number): void {
    if (this.active && this.scale > 0) this.mixer.pulse(kind, strength);
  }

  level(channel: RumbleChannel, value: number): void {
    if (this.active && this.scale > 0) this.mixer.level(channel, value);
  }

  /** The 200 ms pulse of a settings change: plays even outside a race, at the new level (nothing at "off"). */
  test(): void {
    if (this.scale <= 0) return;
    const now = this.env.now();
    this.testUntilMs = now + R.testMs;
    this.send(Math.min(1, 0.7 * this.scale), Math.min(1, 0.7 * this.scale), R.testMs, now);
  }

  /** Once per frame: steps the mixer and streams. */
  update(dt: number): void {
    const now = this.env.now();
    if (now < this.testUntilMs) return; // the test pulse plays out
    if (!this.active || this.scale <= 0) {
      if (this.playing) this.stopAll();
      return;
    }
    const o = this.mixer.step(dt);
    const strong = Math.min(1, o.strong * this.scale);
    const weak = Math.min(1, o.weak * this.scale);
    const silent = strong <= 0 && weak <= 0;
    if (silent) {
      if (this.playing) this.stopPad();
      return;
    }
    const since = now - this.lastSendMs;
    const moved = Math.abs(strong - this.lastStrong) > R.changeEps || Math.abs(weak - this.lastWeak) > R.changeEps;
    if (since >= R.refreshMs || (moved && since >= R.minGapMs)) this.send(strong, weak, R.durationMs, now);
  }

  /** Stops the pad and drops what was mixed. */
  stopAll(): void {
    this.mixer.clear();
    this.testUntilMs = 0;
    if (this.playing) this.stopPad();
  }

  private pickPad(): RumblePad | null {
    const pads = this.readPads();
    if (!pads) return null;
    for (let i = 0; i < pads.length; i++) {
      const p = pads[i];
      if (!p || !p.connected) continue;
      const act = p.vibrationActuator;
      if (!act || typeof act.playEffect !== "function") continue;
      const key = this.keyOf(p);
      if ((this.failures.get(key) ?? 0) >= R.giveUpAfter) {
        // given up on: try again after a while (a pad that woke up or was re-plugged); one more failure gives up again
        if (this.env.now() - (this.failedAt.get(key) ?? 0) < R.retryAfterMs) continue;
        this.failures.set(key, R.giveUpAfter - 1);
      }
      try {
        if (this.env.usable(p)) return p;
      } catch {
        /* a throwing gate means not usable */
      }
    }
    return null;
  }

  /** A connected pad that can rumble (feature check only: the game's own gate is not asked). For the Settings row. */
  hasRumblePad(): boolean {
    const pads = this.readPads();
    if (!pads) return false;
    for (let i = 0; i < pads.length; i++) {
      const p = pads[i];
      if (p && p.connected && p.vibrationActuator && typeof p.vibrationActuator.playEffect === "function") return true;
    }
    return false;
  }

  private readPads(): ArrayLike<RumblePad | null | undefined> | null {
    try {
      return this.env.pads();
    } catch {
      return null;
    }
  }

  private keyOf(p: RumblePad): string {
    return `${p.index}:${p.id}`;
  }

  private send(strong: number, weak: number, durationMs: number, now: number): void {
    const pad = this.pickPad();
    this.lastSendMs = now;
    this.lastStrong = strong;
    this.lastWeak = weak;
    if (!pad) return;
    const key = this.keyOf(pad);
    if (this.padKey && this.padKey !== key) this.resetPad(this.padKey);
    this.padKey = key;
    this.playing = true;
    this.sends++;
    this.play(pad, key, {
      startDelay: 0,
      duration: durationMs,
      strongMagnitude: strong,
      weakMagnitude: weak,
    });
  }

  private play(pad: RumblePad, key: string, params: Record<string, number>): void {
    const fail = (): void => {
      this.failures.set(key, (this.failures.get(key) ?? 0) + 1);
      this.failedAt.set(key, this.env.now());
    };
    try {
      const r = pad.vibrationActuator!.playEffect!("dual-rumble", params);
      if (r && typeof (r as Promise<unknown>).then === "function")
        (r as Promise<unknown>).then((res) => {
          if (res === "failed" || res === "preempted") {
            if (res === "failed") fail();
          } else this.failures.set(key, 0);
        }, fail);
      else this.failures.set(key, 0);
    } catch {
      fail();
    }
  }

  private stopPad(): void {
    this.playing = false;
    this.lastStrong = 0;
    this.lastWeak = 0;
    this.stops++;
    if (this.padKey) this.resetPad(this.padKey);
  }

  /** `reset()` when the pad has it, else a zero effect. Never throws. */
  private resetPad(key: string): void {
    const pads = this.readPads();
    if (!pads) return;
    for (let i = 0; i < pads.length; i++) {
      const p = pads[i];
      if (!p || this.keyOf(p) !== key) continue;
      const act = p.vibrationActuator;
      if (!act) return;
      try {
        const r =
          typeof act.reset === "function"
            ? act.reset()
            : act.playEffect?.("dual-rumble", { startDelay: 0, duration: 1, strongMagnitude: 0, weakMagnitude: 0 });
        if (r && typeof (r as Promise<unknown>).then === "function") (r as Promise<unknown>).then(undefined, () => {});
      } catch {
        /* a pad that cannot stop is not worth a crash */
      }
      return;
    }
  }

  /** Debug (`__game.rumble()`): what is being sent and why. */
  debug(): {
    active: boolean;
    vibration: VibrationSetting;
    strong: number;
    weak: number;
    sends: number;
    stops: number;
    playing: boolean;
    pad: string | null;
    failures: Record<string, number>;
    recent: { kind: string; strength: number; t: number }[];
  } {
    return {
      active: this.active,
      vibration: this.setting,
      strong: this.mixer.out.strong,
      weak: this.mixer.out.weak,
      sends: this.sends,
      stops: this.stops,
      playing: this.playing,
      pad: this.padKey || null,
      failures: Object.fromEntries(this.failures),
      recent: this.mixer.recent.map((r) => ({ ...r })),
    };
  }
}

/** The browser's environment (the shared pad gate); null when there is no gamepad API. */
export function browserRumbleEnv(usable: (pad: never) => boolean): RumbleEnv | null {
  if (typeof navigator === "undefined" || typeof navigator.getGamepads !== "function") return null;
  return {
    pads: () => navigator.getGamepads() as unknown as ArrayLike<RumblePad | null>,
    usable: usable as unknown as (pad: RumblePad) => boolean,
    now: () => performance.now(),
  };
}
