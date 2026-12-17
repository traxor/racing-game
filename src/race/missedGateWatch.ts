// MissedGateWatch: tells the view car within a fraction of a second that it drove past the next gate without going
// through it. RaceManager only sets `missed` when a LATER gate is crossed (gates are ~700 m apart), far too late for a
// banner. Pure maths (no Babylon, no DOM), updated once per rendered frame by RaceSession for the view car. Presentation
// only: the sim's flag, the bots and the server never read it.
//  - offset = lap arc of the car minus the gate's, wrapped to (-L/2, L/2].
//  - missed: offset past the gate by >= pastM and < L / 3, held holdS (holdJumpS after an arc jump: a shortcut, another deck).
//  - never for a gate the car crossed itself (either direction; online `next` only advances when the snapshot arrives).
//  - latched until the next-gate index changes, the car is back before the gate (offset < -backM), or reset().
//  - a position jump over teleportM in one update (respawn, reset, teleport) resets and never counts as a crossing.
import { TUNING } from "../config/tuning";
import { gateCrossing } from "../track/Checkpoints";
import type { Checkpoint } from "../track/TrackLayout";

const TWO_PI = Math.PI * 2;

export class MissedGateWatch {
  /** The car passed the next gate without going through it. */
  missed = false;
  /** Straight-line (horizontal) distance to the nearest of the gate and its twins, metres. */
  distance = 0;
  /** Bearing of that gate relative to the car's heading, radians: 0 = ahead, positive = right. */
  angle = 0;

  private have = false;
  private px = 0;
  private py = 0;
  private pz = 0;
  private pArc = 0;
  private nextIdx = -1;
  private crossedLocal = false;
  private held = 0;
  private slow = false;

  reset(): void {
    this.missed = false;
    this.have = false;
    this.nextIdx = -1;
    this.crossedLocal = false;
    this.held = 0;
    this.slow = false;
  }

  /** `heading`: the car's yaw (forward = (sin h, cos h)); `arc`: metres along the lap; `gate`: the gate `next` (null: none). */
  update(
    dt: number,
    x: number,
    y: number,
    z: number,
    heading: number,
    arc: number,
    lapLength: number,
    next: number,
    gate: Checkpoint | null,
  ): void {
    const W = TUNING.race.checkpoints.missedWatch;
    if (gate === null || lapLength <= 0) {
      this.reset();
      return;
    }
    if (this.have) {
      const jx = x - this.px;
      const jz = z - this.pz;
      if (jx * jx + jz * jz > W.teleportM * W.teleportM) this.reset();
    }
    if (next !== this.nextIdx) {
      this.nextIdx = next;
      this.missed = false;
      this.crossedLocal = false;
      this.held = 0;
      this.slow = false;
    }
    const L = lapLength;
    const wrap = (v: number): number => {
      let o = ((v % L) + L) % L;
      if (o > L / 2) o -= L;
      return o;
    };
    if (this.have) {
      // the segment of this frame against the gate and each twin: a crossing either way counts as passed
      const prev = { x: this.px, y: this.py, z: this.pz };
      const cur = { x, y, z };
      if (gateCrossing(prev, cur, gate) !== 0) this.markPassed();
      const alts = gate.alts;
      if (alts !== undefined)
        for (let i = 0; i < alts.length; i++) if (gateCrossing(prev, cur, alts[i]!) !== 0) this.markPassed();
      if (Math.abs(wrap(arc - this.pArc)) > W.arcJumpM) this.slow = true;
    }
    const offset = wrap(arc - gate.distance);
    if (offset < -W.backM) {
      this.missed = false;
      this.held = 0;
      this.slow = false;
    } else if (this.have && !this.crossedLocal && offset >= W.pastM && offset < L * W.maxLapFraction) {
      this.held += dt;
      if (this.held >= (this.slow ? W.holdJumpS : W.holdS)) this.missed = true;
    } else if (offset < W.pastM) {
      this.held = 0;
    }
    if (this.crossedLocal) this.missed = false;

    // the nearest of the gate and its twins, and its bearing from the car's heading
    let best = Infinity;
    let bx = gate.x;
    let bz = gate.z;
    const consider = (g: Checkpoint): void => {
      const d = (g.x - x) * (g.x - x) + (g.z - z) * (g.z - z);
      if (d < best) {
        best = d;
        bx = g.x;
        bz = g.z;
      }
    };
    consider(gate);
    if (gate.alts !== undefined) for (let i = 0; i < gate.alts.length; i++) consider(gate.alts[i]!);
    this.distance = Math.sqrt(best);
    let rel = Math.atan2(bx - x, bz - z) - heading;
    rel -= TWO_PI * Math.round(rel / TWO_PI);
    this.angle = rel;

    this.px = x;
    this.py = y;
    this.pz = z;
    this.pArc = arc;
    this.have = true;
  }

  private markPassed(): void {
    this.crossedLocal = true;
    this.missed = false;
    this.held = 0;
  }
}
