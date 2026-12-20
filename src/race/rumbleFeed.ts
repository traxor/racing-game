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
  /** Crash read-outs the car keeps for the audio too (Car.impactSeq / lastImpactDv): the feed reads them itself, so no audio is needed. */
  readonly impactSeq: number;
  readonly lastImpactDv: number;
  readonly velocity: { readonly y: number };
}

/** Air time (s) that makes a touchdown a landing, and the quiet time after one (the same numbers the audio uses). */
const LANDING_AIR_S = 0.25;
const LANDING_GAP_S = 0.3;
/** A crash this big is a crash even right after air. */
const AIR_CRASH_DV = 10;

export class RumbleFeed {
  private wasBoosting = false;
  private wasLocked = false;
  private wasWrecked = false;
  private seenImpact = 0;
  private car: RumbleCar | null = null;
  private clock = 0;
  private airTime = 0;
  private airVy = 0;
  private landedAt = -10;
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
    dt = 0,
  ): void {
    this.live = live && view !== null;
    const s = this.sink;
    this.clock += dt;
    if (view) this.watchAir(view, dt);
    if (!this.live || !view) {
      s.level("scrape", 0);
      s.level("surface", 0);
      s.level("gatling", 0);
      s.level("boost", 0);
      s.level("incoming", 0);
      // the edge memory follows the car while gated: a pause or a kill cam never turns a held boost into a new kick
      if (view) {
        const roof0 = view.loadout.roof;
        this.wasBoosting = view.boosting;
        this.wasLocked = roof0 !== null && roof0.id === "gatling" && view.gun.locked;
        this.wasWrecked = view.wrecked;
      }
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

  /** Crashes and landings from the car's own read-outs (never from the audio): air time, then a touchdown or a bump. */
  private watchAir(car: RumbleCar, dt: number): void {
    if (this.car !== car) {
      this.car = car;
      this.seenImpact = car.impactSeq;
      this.airTime = 0;
      this.airVy = 0;
    }
    const airborne = car.wheelsGrounded < 2;
    if (airborne) {
      this.airTime += dt;
      this.airVy = Math.min(this.airVy, car.velocity.y);
    } else if (this.airTime > 0) {
      if (this.airTime >= LANDING_AIR_S && this.clock - this.landedAt > LANDING_GAP_S) this.landing(-this.airVy);
      this.airTime = 0;
      this.airVy = 0;
    }
    if (car.impactSeq !== this.seenImpact) {
      this.seenImpact = car.impactSeq;
      const dv = car.lastImpactDv;
      const afterAir = airborne || this.airTime > LANDING_AIR_S || this.clock - this.landedAt < LANDING_GAP_S;
      if (afterAir && dv < AIR_CRASH_DV) {
        if (this.clock - this.landedAt > LANDING_GAP_S) this.landing(Math.max(dv, -this.airVy));
      } else this.impact("crash", dv);
    }
  }

  private landing(vy: number): void {
    this.landedAt = this.clock;
    this.impact("landing", vy);
  }

  /** The own car lost HP (the same call that shows the floating number). */
  damage(lost: number, absorbed: number, kind: string, wrecked: boolean, immune: boolean): void {
    this.fire(damagePulse(lost, absorbed, kind, wrecked, immune));
  }

  /** A crash (dv m/s) or a landing (downward m/s) of the view car. */
  impact(kind: "crash" | "landing", v: number): void {
    this.fire(kind === "crash" ? crashPulse(v) : landingPulse(v));
  }

  /** An explosion `distM` from the view car. */
  blast(distM: number, scale: number): void {
    this.fire(blastPulse(distM, scale));
  }
}
