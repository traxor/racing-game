// A tiny stand-in gearbox for the audio lab and the probes (the game's own gearbox lives in vehicle/gearbox.ts and is
// not imported here): a speed integrator with a per-class gear table that produces the per-frame inputs an engine voice
// wants (rpm, load, throttle, shift flags). Pure, DOM-free.
import type { EngineProfile } from "./profiles";

export interface DriveFrame {
  t: number;
  speed: number; // m/s
  gear: number;
  rpm: number;
  load: number;
  throttle: number;
  shifting: boolean;
  shiftDir: -1 | 0 | 1;
  shiftSeq: number;
  onLimiter: boolean;
}

const GEARS: Record<string, { n: number; v1: number; accel: number; vmax: number }> = {
  striker: { n: 6, v1: 19, accel: 13, vmax: 74 },
  bulwark: { n: 5, v1: 17, accel: 11, vmax: 66 },
  wasp: { n: 6, v1: 21, accel: 14, vmax: 70 },
  lance: { n: 7, v1: 22, accel: 17, vmax: 90 },
  hauler: { n: 5, v1: 17, accel: 11, vmax: 64 },
  torque: { n: 6, v1: 20, accel: 15, vmax: 70 },
  interceptor: { n: 6, v1: 19, accel: 13, vmax: 71 },
  courier: { n: 5, v1: 16, accel: 10, vmax: 64 },
};

export class TestDrive {
  speed = 0;
  gear = 1;
  rpm: number;
  throttleIn = 0;
  private shiftLeft = 0;
  private shiftFrom = 0;
  private shiftTo = 0;
  private shiftLen = 0.2;
  private seq = 0;
  private dir: -1 | 0 | 1 = 0;
  private t = 0;
  private readonly k: number[] = [];
  private readonly cfg: { n: number; v1: number; accel: number; vmax: number };

  constructor(private readonly prof: EngineProfile) {
    this.cfg = GEARS[prof.id] ?? GEARS.striker!;
    this.rpm = prof.idleRpm;
    const up = prof.redlineRpm * 0.97;
    const k1 = up / this.cfg.v1;
    const kn = (prof.redlineRpm * 0.93) / this.cfg.vmax;
    for (let g = 0; g < this.cfg.n; g++) this.k.push(k1 * Math.pow(kn / k1, g / (this.cfg.n - 1)));
    this.shiftLen = prof.id === "lance" ? 0.12 : prof.id === "bulwark" || prof.id === "hauler" || prof.id === "courier" ? 0.24 : 0.17;
  }

  /** rpm a gear would turn at the current speed (>= idle; a launch floor in first gear). */
  private rpmIn(g: number, thr: number): number {
    const r = this.speed * this.k[g - 1]!;
    if (g === 1) return Math.max(r, this.prof.idleRpm + thr * (this.prof.redlineRpm * 0.55 - this.prof.idleRpm));
    return Math.max(this.prof.idleRpm, r);
  }

  /** Advance dt seconds with the given throttle (0..1) and brake (0..1). */
  step(dt: number, throttle: number, brake = 0): DriveFrame {
    const p = this.prof;
    this.t += dt;
    this.throttleIn = throttle;
    let load: number;
    if (this.shiftLeft > 0) {
      this.shiftLeft -= dt;
      const u = 1 - Math.max(0, this.shiftLeft) / this.shiftLen;
      this.rpm = this.shiftFrom + (this.shiftTo - this.shiftFrom) * u;
      if (this.shiftLeft <= 0) {
        this.dir = 0;
        this.rpm = this.shiftTo;
      }
      load = 0.1;
      this.speed = Math.max(0, this.speed - 0.5 * dt);
    } else {
      const target = this.rpmIn(this.gear, throttle);
      this.rpm += (target - this.rpm) * Math.min(1, dt * 14);
      const drive = throttle * this.cfg.accel * Math.max(0, 1 - Math.pow(this.speed / this.cfg.vmax, 2.2));
      this.speed = Math.max(
        0,
        this.speed + (drive - brake * 18 - (throttle < 0.05 ? 2.2 + this.speed * 0.02 : 0.15)) * dt,
      );
      load =
        throttle > 0.02
          ? Math.min(1, 0.25 + 0.75 * throttle * Math.min(1, (this.rpm / p.redlineRpm) * 1.6 + 0.35))
          : Math.max(0, 0.02);
      if (throttle > 0.5 && this.gear < this.cfg.n && this.rpm >= p.redlineRpm * 0.965) this.shift(1);
      else if (this.gear > 1 && this.rpm < p.redlineRpm * 0.28 + (throttle > 0.5 ? p.idleRpm * 0.5 : 0))
        this.shift(-1, throttle);
    }
    const lim = this.rpm >= p.limiterRpm * 0.995 && throttle > 0.5;
    return {
      t: this.t,
      speed: this.speed,
      gear: this.gear,
      rpm: Math.min(this.rpm, p.limiterRpm),
      load,
      throttle,
      shifting: this.shiftLeft > 0,
      shiftDir: this.dir,
      shiftSeq: this.seq,
      onLimiter: lim,
    };
  }

  forceShift(dir: 1 | -1): void {
    if (dir > 0 && this.gear < this.cfg.n) this.shift(1);
    else if (dir < 0 && this.gear > 1) this.shift(-1, 0.3);
  }

  private shift(dir: 1 | -1, thr = 1): void {
    const g2 = this.gear + dir;
    if (g2 < 1 || g2 > this.cfg.n) return;
    this.shiftFrom = this.rpm;
    this.gear = g2;
    this.shiftTo = this.rpmIn(g2, dir > 0 ? 1 : thr);
    if (dir < 0) this.shiftTo = Math.min(this.prof.redlineRpm * 0.85, this.speed * this.k[g2 - 1]! + 0);
    this.shiftTo = Math.max(this.prof.idleRpm, this.shiftTo);
    this.shiftLeft = dir > 0 ? this.shiftLen : this.shiftLen * 0.7;
    this.dir = dir;
    this.seq++;
  }
}
