// Unit suite: the early missed-gate watch (src/race/missedGateWatch.ts). Pure logic: a straight road along +z.
import { MissedGateWatch } from "../race/missedGateWatch";
import type { Checkpoint } from "../track/TrackLayout";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const L = 1000;
const DT = 1 / 60;
const gate = (index: number, distance: number, x = 0, z = 0, alts?: Checkpoint[]): Checkpoint => ({
  index,
  distance,
  x,
  y: 0,
  z,
  heading: 0, // facing +z
  halfSpan: 20,
  alts,
});
/** The gate stands at z = 0 and lap distance 100, so a car at z has arc 100 + z (wrapped). */
const G = gate(3, 100);

class Drive {
  readonly w = new MissedGateWatch();
  z: number;
  x = 0;
  next = 3;
  gate: Checkpoint | null = G;
  arcOffset = 100;
  constructor(z: number) {
    this.z = z;
  }
  /** One frame: moves to z (and x), updates. */
  step(z: number, x = this.x, arc = z + this.arcOffset, heading = 0): void {
    this.z = z;
    this.x = x;
    this.w.update(DT, x, 0, z, heading, ((arc % L) + L) % L, L, this.next, this.gate);
  }
  /** Drives from z0 to z1 at v m/s; returns the seconds until the watch flagged (or -1). */
  drive(z0: number, z1: number, v: number): number {
    const dir = Math.sign(z1 - z0);
    let t = 0;
    for (let z = z0; dir * (z1 - z) > 0; z += dir * v * DT) {
      this.step(z);
      t += DT;
      if (this.w.missed) return t;
    }
    this.step(z1);
    return this.w.missed ? t : -1;
  }
}

function checks(r: UnitRecorder): void {
  // passing inside the gate never flags
  {
    const d = new Drive(-60);
    d.drive(-60, 80, 40);
    r.eq("passing through the gate: not missed", d.w.missed, false);
  }
  // wide past the gate: flagged within ~0.3 s of the 6 m mark
  {
    const d = new Drive(-60);
    d.step(-60);
    let t = 0;
    let flaggedAt = -1;
    for (let z = -60; z < 80; z += 40 * DT) {
      d.step(z, 60); // x = 60: outside the 20 m half span
      if (z >= 6) t += DT;
      if (d.w.missed && flaggedAt < 0) flaggedAt = t;
    }
    r.ok("wide past the gate: flagged", d.w.missed);
    r.ok("flagged within ~0.3 s of 6 m past", flaggedAt > 0.2 && flaggedAt < 0.4, String(flaggedAt));
  }
  // going back clears it
  {
    const d = new Drive(-60);
    for (let z = -60; z < 60; z += 40 * DT) d.step(z, 60);
    r.ok("flagged before backing up", d.w.missed);
    for (let z = 60; z > -10; z -= 20 * DT) d.step(z, 60);
    r.eq("back before the gate: cleared", d.w.missed, false);
  }
  // the next gate changing clears it
  {
    const d = new Drive(-60);
    for (let z = -60; z < 60; z += 40 * DT) d.step(z, 60);
    d.next = 4;
    d.gate = gate(4, 700, 0, 600);
    d.step(61, 60);
    r.eq("next gate changed: cleared", d.w.missed, false);
  }
  // a teleport (respawn) does not flag at once and never counts as a crossing
  {
    const d = new Drive(-10);
    d.step(-10);
    d.step(40, 0); // 50 m in one frame, over the gate: no crossing counted
    d.step(40);
    r.eq("teleport over the gate: not flagged at once", d.w.missed, false);
    for (let i = 0; i < 40; i++) d.step(40);
    r.eq("... and it did not count as passing the gate", d.w.missed, true);
    const e = new Drive(-60);
    for (let z = -60; z < 60; z += 40 * DT) e.step(z, 60);
    e.step(-300, 0);
    r.eq("teleport: clears", e.w.missed, false);
  }
  // a local pass with a stale `next` never flags (online: next advances with the snapshot)
  {
    const d = new Drive(-30);
    d.drive(-30, 90, 30);
    r.eq("local pass, next still stale: not missed", d.w.missed, false);
    for (let i = 0; i < 120; i++) d.step(90 + i * 0.5);
    r.eq("... even much later", d.w.missed, false);
  }
  // a local pass backward counts too
  {
    const d = new Drive(8);
    d.drive(8, -40, 60);
    r.eq("backward local pass: not missed", d.w.missed, false);
  }
  // twin on a route branch: passing the twin counts
  {
    const twin = gate(3, 100, 200, 5);
    const g = gate(3, 100, 0, 0, [twin]);
    const d = new Drive(-60);
    d.gate = g;
    d.x = 200;
    d.step(-60, 200);
    for (let z = -60; z < 80; z += 30 * DT) d.step(z, 200);
    r.eq("pass through the twin: not missed", d.w.missed, false);
    const e = new Drive(-60);
    e.gate = g;
    for (let z = -60; z < 80; z += 30 * DT) e.step(z, 100); // between them: neither
    r.eq("neither gate: missed", e.w.missed, true);
  }
  // lap seam at gate 0 (distance 0): a car at arc L - 20 .. 30
  {
    const g0 = gate(0, 0, 0, 0);
    const d = new Drive(-20);
    d.next = 0;
    d.gate = g0;
    d.arcOffset = 0; // arc = z, wrapped over the seam
    d.step(-20);
    for (let z = -20; z < 40; z += 30 * DT) d.step(z, 60);
    r.eq("seam: wide past the line: missed", d.w.missed, true);
    const e = new Drive(-20);
    e.next = 0;
    e.gate = g0;
    e.arcOffset = 0;
    e.step(-20);
    for (let z = -20; z < 40; z += 30 * DT) e.step(z, 0);
    r.eq("seam: through the line: not missed", e.w.missed, false);
  }
  // an arc jump (another road deck) needs 1 s
  {
    const d = new Drive(-60);
    d.step(-60);
    d.step(-59, 0, 100 + 50); // the arc jumps 110 m, the car does not
    let first = -1;
    let t = 0;
    for (let i = 0; i < 90; i++) {
      d.step(-58, 0, 100 + 50);
      t += DT;
      if (d.w.missed && first < 0) first = t;
    }
    r.ok("arc jump: flagged after about 1 s", first > 0.9 && first < 1.2, String(first));
  }
  // bearing and distance
  {
    const d = new Drive(-50);
    d.gate = gate(3, 100, 30, 0); // 30 m to the right (+x), 50 m ahead
    d.step(-50, 0, 50, 0);
    r.ok("distance", Math.abs(d.w.distance - Math.hypot(30, 50)) < 1e-6, String(d.w.distance));
    r.ok("bearing: gate right of the heading is positive", d.w.angle > 0.5 && d.w.angle < 0.6, String(d.w.angle));
    d.step(-50, 0, 50, Math.PI / 2 + 0.5); // heading turned right by 90 deg + 0.5: the gate is on the left
    r.ok("bearing: gate left is negative", d.w.angle < 0, String(d.w.angle));
    d.step(-50, 0, 50, Math.atan2(30, 50)); // looking straight at it
    r.ok("bearing: dead ahead is 0", Math.abs(d.w.angle) < 1e-6, String(d.w.angle));
    d.step(-50, 0, 50, Math.atan2(30, 50) + Math.PI - 0.1);
    r.ok("bearing wraps to (-pi, pi]", d.w.angle >= -Math.PI && d.w.angle <= Math.PI, String(d.w.angle));
  }
}

export function missedGateSuites(): UnitSuite[] {
  return [{ name: "unit: missed gate watch", run: checks }];
}
