// Replay recorder (v38 WP2): once per rendered frame, after the render poses are applied, copies what was DRAWN (the
// interpolated pose with the prediction correction, the same for a replica's snapshots) into a ring at 30 Hz. Browser only:
// the sim, the server and the tutorial never build it. It allocates nothing per frame (typed arrays and indices).
// Nothing here changes sim state or reads physics: presentation only.
import { TUNING } from "../config/tuning";
import { replayTiming } from "./replayTiming";
import type { Car } from "../vehicle/Car";
import { cutClip } from "./clip";
import type { ClipMeta, ReplayClip } from "./clip";
import { CF, EventRing, FLAG_OWN, FLAG_PROTECTED, FLAG_WRECKED, FrameRing, PF } from "./frameRing";
import type { ReplayEventKind } from "./frameRing";

/** What the recorder needs of a projectile (a weapon offline, a replica visual online). */
export interface RecordedProjectile {
  readonly kind: string;
  readonly position: { readonly x: number; readonly y: number; readonly z: number };
}

export interface RecorderWreck {
  victim: number;
  killer: number;
  cause: string;
  item?: string;
  hp: number;
  /** Recorder time of the wreck. */
  t: number;
}

export class ReplayRecorder {
  readonly ring: FrameRing;
  readonly events: EventRing;
  /** Recorder clock: seconds of unpaused frames. */
  now = 0;
  /** Wrecks seen, newest last (a short list: the clips are cut from it). */
  readonly wrecks: RecorderWreck[] = [];
  private acc = 0;
  private readonly kinds: string[] = [];
  private frames = 0;

  constructor() {
    const R = TUNING.replay;
    this.ring = new FrameRing(R.frames, R.carSlots, R.projectileSlots);
    this.events = new EventRing(R.eventSlots);
  }

  /** Frames written so far (debug, tests). */
  get written(): number {
    return this.frames;
  }

  /**
   * Once per rendered frame. `own` = index of the local racer (-1 none). `eachProjectile` calls its callback for every
   * projectile in flight (no allocation: the caller passes a stable function).
   */
  sample(
    dt: number,
    cars: readonly Car[],
    own: number,
    eachProjectile: (cb: (p: RecordedProjectile) => void) => void,
  ): void {
    this.now += dt;
    this.acc += dt;
    const period = 1 / TUNING.replay.sampleHz;
    if (this.acc < period - 1e-9) return; // epsilon: float drift must not drop every other frame (30 Hz -> 15 Hz)
    this.acc = this.acc >= 2 * period ? 0 : this.acc - period;
    const ring = this.ring;
    ring.begin(this.now);
    const n = Math.min(cars.length, ring.carSlots);
    for (let i = 0; i < n; i++) {
      const car = cars[i]!;
      if (!car.hasDrawnPose) continue;
      const o = ring.carOffset();
      if (o < 0) break;
      const d = ring.cars;
      d[o + CF.px] = car.drawnPos[0]!;
      d[o + CF.py] = car.drawnPos[1]!;
      d[o + CF.pz] = car.drawnPos[2]!;
      d[o + CF.qx] = car.drawnRot[0]!;
      d[o + CF.qy] = car.drawnRot[1]!;
      d[o + CF.qz] = car.drawnRot[2]!;
      d[o + CF.qw] = car.drawnRot[3]!;
      const w = car.vehicle.wheels[0]!;
      d[o + CF.steer] = w.steerAngle;
      d[o + CF.spin] = w.spin;
      d[o + CF.speed] = car.renderSpeedKmh;
      d[o + CF.flags] =
        (car.wrecked ? FLAG_WRECKED : 0) | (i === own ? FLAG_OWN : 0) | (car.isProtected ? FLAG_PROTECTED : 0);
      d[o + CF.car] = i;
    }
    eachProjectile(this.onProjectile);
    this.frames++;
  }

  private readonly onProjectile = (p: RecordedProjectile): void => {
    const o = this.ring.projOffset();
    if (o < 0) return;
    const d = this.ring.projs;
    d[o + PF.kind] = this.kindIndex(p.kind);
    d[o + PF.px] = p.position.x;
    d[o + PF.py] = p.position.y;
    d[o + PF.pz] = p.position.z;
  };

  /** The projectile kind name of a recorded kind index. */
  kindOf(i: number): string {
    return this.kinds[i] ?? "missile";
  }

  private kindIndex(k: string): number {
    let i = this.kinds.indexOf(k);
    if (i < 0) i = this.kinds.push(k) - 1;
    return i;
  }

  /** A damage event: only hits of `hitMinHp` or more are kept (a gatling's rounds would flush the ring of wrecks and big hits). */
  noteHit(x: number, y: number, z: number, lost: number, victim: number, source: number): void {
    if (lost < TUNING.replay.hitMinHp) return;
    this.events.push(this.now, "hit", x, y, z, lost, victim, source);
  }

  /** An effect event at the current recorder time (a wreck blast, a launch). */
  note(kind: ReplayEventKind, x: number, y: number, z: number, scale: number, a = -1, b = -1): void {
    this.events.push(this.now, kind, x, y, z, scale, a, b);
  }

  /** A resolved wreck (RaceSession.onWreckResolved): booked as an event and in the wreck list. */
  noteWreck(w: Omit<RecorderWreck, "t">, x: number, y: number, z: number): RecorderWreck {
    const rec: RecorderWreck = { ...w, t: this.now };
    this.wrecks.push(rec);
    if (this.wrecks.length > 16) this.wrecks.shift();
    this.events.push(this.now, "wreck", x, y, z, 1, w.victim, w.killer);
    return rec;
  }

  /**
   * Cuts a clip round a wreck: [t - lead, t + tail] (`replayTiming()`) (frames not yet recorded are simply absent: the caller cuts again when
   * more has come). `keep` = the racers in the clip (victim, killer, the nearest others).
   */
  cut(w: RecorderWreck, keep: readonly number[], extra?: Partial<ClipMeta>): ReplayClip | null {
    const tm = replayTiming();
    const meta: ClipMeta = {
      victim: w.victim,
      killer: w.killer,
      cause: w.cause,
      item: w.item,
      tImpact: w.t,
      hp: w.hp,
      kinds: this.kinds.slice(),
      ...extra,
    };
    return cutClip(this.ring, this.events, w.t - tm.lead, w.t + tm.tail, meta, keep);
  }

  reset(): void {
    this.ring.reset();
    this.events.reset();
    this.wrecks.length = 0;
    this.acc = 0;
    this.now = 0;
    this.frames = 0;
  }
}
