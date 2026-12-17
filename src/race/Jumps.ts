// Mandatory jumps at run time (docs/PLAN-v31-maps.md section 2): the launch assist on the run-up, the fall zone, the
// enable switch a world event flips, and the debug state. The plans themselves (design speed, zones, geometry) are pure data
// in src/track/jumps.ts; this class only keeps what changes during a race.
//
// ENABLE SWITCH (for a world event such as a bascule bridge): `jumps.setEnabled(id, on)`. A jump declared `conditional`
// starts disabled. A DISABLED jump has no launch assist, no fall zone and no bot floor speed (the AI reads `isEnabled`); the
// chasm's road gap stays absent (it is part of the built track): whatever closes the gap (the bridge deck of the event) must
// bring its own collider. Enabled jumps behave as designed. Call it from the sim only (server / offline): the state is not
// replicated, a client's own copy must be switched by the same deterministic event.
import { TUNING } from "../config/tuning";
import { assistAccelAt, inFallZone, onRunUp } from "../track/jumps";
import type { JumpPlan } from "../track/jumps";
import type { RoadAnchor } from "../track/roadAnchor";
import type { Car } from "../vehicle/Car";

/** Debug / test view of one jump (`__game.jumps()`). */
export interface JumpState {
  id: string;
  enabled: boolean;
  lip: number;
  gap: number;
  far: number;
  runUp: number;
  vReqKmh: number;
  vDesignKmh: number;
  landingTo: number;
  /** Cars wrecked in the fall zone so far, and cars given assist force at least once this race (count of tick-cars). */
  falls: number;
  assistTicks: number;
  /** Per racer: the fastest lip speed (m/s) seen, 0 when none yet. */
  maxLipSpeed: number;
}

export class Jumps {
  private readonly on: boolean[];
  private readonly falls: number[];
  private readonly assistTicks: number[];
  private readonly lipSpeed: number[];

  constructor(readonly plans: readonly JumpPlan[]) {
    this.on = plans.map((p) => !p.conditional);
    this.falls = plans.map(() => 0);
    this.assistTicks = plans.map(() => 0);
    this.lipSpeed = plans.map(() => 0);
  }

  get count(): number {
    return this.plans.length;
  }

  /** Switches the jump named `id` on or off; false when there is no such jump. See the file header for what "off" means. */
  setEnabled(id: string, on: boolean): boolean {
    const i = this.plans.findIndex((p) => p.id === id);
    if (i < 0) return false;
    this.on[i] = on;
    return true;
  }

  /** Is jump `index` (or the one named `id`) enabled? false for an unknown jump. */
  isEnabled(index: number | string): boolean {
    const i = typeof index === "number" ? index : this.plans.findIndex((p) => p.id === index);
    return this.on[i] === true;
  }

  /**
   * The launch assist, once per tick before the physics step: a racer on an enabled jump's run-up, driving forward below the
   * design speed, with at least two wheels on the road, gets a forward push toward it (never above it). Also records the
   * fastest lip speed seen for the debug state. `cars` are the cars to push (all of them in the sim, the predicted ones online).
   */
  stepAssist(cars: readonly Car[], dt: number): void {
    for (let k = 0; k < this.plans.length; k++) {
      if (!this.on[k]) continue;
      const p = this.plans[k]!;
      const f = p.frame;
      for (const car of cars) {
        if (car.role !== "racer" || car.wrecked) continue;
        const pos = car.position;
        if (!onRunUp(p, pos.x, pos.y, pos.z)) continue;
        const v = car.velocity;
        const vf = v.x * f.tx + v.y * f.ty + v.z * f.tz;
        if (vf > this.lipSpeed[k]!) this.lipSpeed[k] = vf;
        if (car.vehicle.wheelsGrounded < 2) continue;
        const a = assistAccelAt(p, vf);
        if (a <= 0) continue;
        this.assistTicks[k]!++;
        // along the road tangent, level with the road frame (the kicker's slope is the road frame's)
        car.push(f.tx * a, f.ty * a, f.tz * a, dt);
      }
    }
  }

  /** The fall zone, once per tick after the physics step: every racer in an enabled jump's chasm is wrecked ("fell"). */
  stepFall(cars: readonly Car[]): void {
    for (let k = 0; k < this.plans.length; k++) {
      if (!this.on[k]) continue;
      const p = this.plans[k]!;
      for (const car of cars) {
        if (car.role !== "racer" || car.wrecked) continue;
        const pos = car.position;
        if (!inFallZone(p, pos.x, pos.y, pos.z)) continue;
        car.fall(k);
        this.falls[k]!++;
      }
    }
  }

  /** The road anchor a car that fell into jump `index` respawns from: `backM` ahead of the run-up start (the respawn backs off to it). */
  fallAnchor(index: number): RoadAnchor | null {
    const p = this.plans[index];
    if (!p) return null;
    return { dist: p.runUpFrom + TUNING.respawn.backM, lateral: 0, y: p.frame.y };
  }

  /** The enabled jump whose run-up holds lap distance `dist` of the main road, or -1: a car put down there is too close to
   *  the gap to reach the speed it needs. */
  runUpAt(dist: number, length: number): number {
    return this.plans.findIndex((p, i) => {
      const o = (((dist - p.runUpFrom) % length) + length) % length;
      return this.on[i] === true && o <= p.lip - p.runUpFrom;
    });
  }

  /** Forgets the per-race counters (a session restart). */
  reset(): void {
    this.falls.fill(0);
    this.assistTicks.fill(0);
    this.lipSpeed.fill(0);
    this.plans.forEach((p, i) => (this.on[i] = !p.conditional));
  }

  state(): JumpState[] {
    return this.plans.map((p, i) => ({
      id: p.id,
      enabled: this.on[i]!,
      lip: p.lip,
      gap: p.gap,
      far: p.far,
      runUp: p.runUp,
      vReqKmh: p.vReq * 3.6,
      vDesignKmh: p.vDesign * 3.6,
      landingTo: p.landingTo,
      falls: this.falls[i]!,
      assistTicks: this.assistTicks[i]!,
      maxLipSpeed: this.lipSpeed[i]!,
    }));
  }
}
