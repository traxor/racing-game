// Gamepad rumble, the race side (v41 WP3): turns what happens to the VIEW car into pulses and channel levels on a `RumbleSink`.
// Read-only: it looks at a car's state and never writes the sim. RaceSession calls `frame` once per rendered frame and the
// one-shot methods from the paths that already show a damage number, play a crash / landing sound or an explosion.
// Everything is silent unless `live` (the view car is the own car, racing, not paused or frozen).
import { TUNING } from "../config/tuning";
import {
  blastPulse,
  boostLevel,
  crashPulse,
  damagePulse,
  gatlingLevel,
  incomingLevel,
  landingPulse,
  scrapeLevel,
  surfaceLevel,
} from "../input/rumbleEvents";
import type { RumbleSink } from "../input/rumbleDriver";
import type { PulseSpec } from "../input/rumbleEvents";

/** The part of a car the feed reads. */
export interface RumbleCar {
  readonly wrecked: boolean;
  readonly boosting: boolean;
  readonly inContact: boolean;
  readonly speedKmh: number;
  readonly wheelsGrounded: number;
  readonly wheelsOffRoad: number;
  readonly wheelsOnIce: number;
  readonly gun: { readonly firing: boolean; readonly locked: boolean };
  readonly loadout: { readonly roof: { readonly id: string; readonly heat: number } | null };
  readonly position: { readonly x: number; readonly y: number; readonly z: number };
}

export class RumbleFeed {
  private wasBoosting = false;
  private wasLocked = false;
  private wasWrecked = false;
  /** Set by the session each frame: one-shots count only while true. */
  live = false;

  constructor(private readonly sink: RumbleSink) {}

  private fire(spec: PulseSpec | null): void {
    if (this.live && spec) this.sink.pulse(spec.kind, spec.strength);
  }

  /** Once per rendered frame. `view` is the view car (null = nothing to feel). */
  frame(
    view: RumbleCar | null,
    live: boolean,
    incoming: { side: string; distance: number; safe?: boolean } | null,
  ): void {
    this.live = live && view !== null;
    const s = this.sink;
    if (!this.live || !view) {
      s.level("scrape", 0);
      s.level("surface", 0);
      s.level("gatling", 0);
      s.level("boost", 0);
      s.level("incoming", 0);
      this.wasBoosting = false;
      this.wasLocked = false;
      this.wasWrecked = false;
      return;
    }
    const speed = view.speedKmh / 3.6;
    const off = view.wheelsGrounded > 0 ? view.wheelsOffRoad / view.wheelsGrounded : 0;
    const roof = view.loadout.roof;
    const gat = roof !== null && roof.id === "gatling";
    s.level("scrape", scrapeLevel(view.inContact, speed, view.wrecked));
    s.level("surface", surfaceLevel(off, speed, view.wheelsOnIce > 0, view.wrecked));
    s.level("gatling", gat && !view.wrecked ? gatlingLevel(view.gun.firing, roof.heat) : 0);
    s.level("boost", boostLevel(view.boosting, view.wrecked));
    s.level("incoming", view.wrecked ? 0 : incomingLevel(incoming, TUNING.hud.incomingMissileM));
    // edges: boost ignition and the gatling overheating are a short kick; a wreck is a backup for a wreck with no damage event
    if (view.boosting && !this.wasBoosting) this.fire({ kind: "kick", strength: 0.8 });
    if (gat && view.gun.locked && !this.wasLocked) this.fire({ kind: "kick", strength: 1 });
    if (view.wrecked && !this.wasWrecked) this.fire({ kind: "wreck", strength: 1 });
    this.wasBoosting = view.boosting;
    this.wasLocked = gat && view.gun.locked;
    this.wasWrecked = view.wrecked;
  }

  /** The own car lost HP (the same call that shows the floating number). */
  damage(lost: number, absorbed: number, kind: string, wrecked: boolean, immune: boolean): void {
    this.fire(damagePulse(lost, absorbed, kind, wrecked, immune));
  }

  /** The audio's crash / landing detector fired for the view car. */
  impact(kind: "crash" | "landing", v: number): void {
    this.fire(kind === "crash" ? crashPulse(v) : landingPulse(v));
  }

  /** An explosion `distM` from the view car. */
  blast(distM: number, scale: number): void {
    this.fire(blastPulse(distM, scale));
  }
}
