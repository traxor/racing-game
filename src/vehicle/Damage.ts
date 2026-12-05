// Damage: pure car health logic (no Babylon, no DOM). The Car owns one CarHealth and feeds it the
// per-tick chassis velocity change, water depth and missile hits; everything is sim time.
import { TUNING } from "../config/tuning";
import type { HealthState } from "./CarState";

/** What a car needs from the world: the map's water level and the ground height under a point. */
export interface CarEnvironment {
  /** Water surface height, undefined on maps without water. */
  waterLevel?: number;
  /** Ground height at (x, z). `nearY` picks the surface nearest to that height on a crossover. */
  groundHeight(x: number, z: number, nearY?: number): number;
}

/**
 * Crash size of one tick, m/s: how much the velocity changed, counting a bounce back off a wall as the stop
 * it is. Split the change into the speed lost/gained and the sideways turn of the velocity direction
 * (|dv| would also count the rebound, so a wall hit would cost more than the same hit into soft ground).
 * Pure vector maths on {x, y, z} so it stays DOM/Babylon-free; `scratch` avoids allocating.
 */
export function impactDv(
  prev: { x: number; y: number; z: number },
  cur: { x: number; y: number; z: number },
  scratch: { x: number; y: number; z: number },
): number {
  const dx = cur.x - prev.x;
  const dy = cur.y - prev.y;
  const dz = cur.z - prev.z;
  const p = Math.hypot(prev.x, prev.y, prev.z);
  if (p < 0.5) return Math.hypot(dx, dy, dz);
  const c = Math.hypot(cur.x, cur.y, cur.z);
  // component of dv along the previous heading, then what is left over (the direction change)
  const along = (dx * prev.x + dy * prev.y + dz * prev.z) / p;
  scratch.x = dx - (along * prev.x) / p;
  scratch.y = dy - (along * prev.y) / p;
  scratch.z = dz - (along * prev.z) / p;
  return Math.hypot(c - p, scratch.x, scratch.y, scratch.z);
}

/** HP lost for a velocity change of `dv` m/s in one tick (0 below the impact threshold). */
export function impactDamage(dv: number): number {
  const D = TUNING.damage;
  return dv > D.impactThreshold ? (dv - D.impactThreshold) * D.impactScale : 0;
}

/** 0 until the water is deeper than dragStart, then min(depth, 1): scales speed decay and engine fade. */
export function waterBog(depth: number): number {
  return depth > TUNING.damage.water.dragStart ? Math.min(depth, 1) : 0;
}

export class CarHealth {
  health = TUNING.damage.maxHealth;
  wrecked = false;
  /** Seconds of the wreck left (sim time). */
  wreckLeft = 0;
  /** Ticks for which the impact check is skipped (teleport, missile impulse). */
  skipImpact = 0;
  /** Largest single-tick dv seen since the last reset (diagnostics). */
  peakDv = 0;

  getState(): HealthState {
    return { health: this.health, wrecked: this.wrecked, wreckLeft: this.wreckLeft, skipImpact: this.skipImpact };
  }

  setState(s: HealthState): void {
    this.health = s.health;
    this.wrecked = s.wrecked;
    this.wreckLeft = s.wreckLeft;
    this.skipImpact = s.skipImpact;
  }

  reset(): void {
    this.health = TUNING.damage.maxHealth;
    this.wrecked = false;
    this.wreckLeft = 0;
    this.skipImpact = 0;
  }

  /** Subtracts hit points (clamped at 0); a wrecked car takes no more damage. */
  damage(hp: number): void {
    if (this.wrecked || hp <= 0) return;
    this.health = Math.max(0, this.health - hp);
  }

  /** Per tick after physics: `dv` = |v - vPrev| of the chassis. */
  impact(dv: number): void {
    if (this.skipImpact > 0) {
      this.skipImpact--;
      return;
    }
    if (dv > this.peakDv) this.peakDv = dv;
    this.damage(impactDamage(dv));
  }

  /** Engine flooding while deep in water. */
  water(depth: number, dt: number): void {
    const W = TUNING.damage.water;
    if (depth > W.damageDepth) this.damage(W.damagePerSecond * dt);
  }

  /** Health 0 -> wrecked (start the countdown). Returns true on the tick it happens. */
  checkWreck(): boolean {
    if (this.wrecked || this.health > 0) return false;
    this.wrecked = true;
    this.wreckLeft = TUNING.damage.wreckSeconds;
    return true;
  }

  /** Counts the wreck down; true once it is over and the car should respawn. */
  tickWreck(dt: number): boolean {
    if (!this.wrecked) return false;
    this.wreckLeft -= dt;
    return this.wreckLeft <= 0;
  }
}
