// Presentation of the v31 world features (docs/PLAN-v31-maps.md WP2 + WP6), browser only, nothing here feeds the sim:
//  - the mandatory jumps' run-up: rows of amber chevron dashes that run toward the lip along both lane edges (the "launch pad"
//    look; they are drawn from `assistFromM` before the lip to the lip), pulsing while the assist is on;
//  - the force zones: streaks of wind / steam moving along each zone's push direction while its duty level is up, with the
//    colour and density of `ForceZoneSpec.look` ("jet", "steam", else grey wind).
// One pooled additive billboard pool (effects/billboardPool.ts), refilled every frame for what is near the view car.
import type { Scene } from "@babylonjs/core/scene";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { TUNING } from "../config/tuning";
import type { ForceZones } from "../race/ForceZones";
import type { JumpPlan } from "../track/jumps";
import type { TrackLayout } from "../track/TrackLayout";
import { BillboardPool, SHAPE_GLOW, SHAPE_STREAK } from "./billboardPool";
import { createBillboardMaterial } from "./billboardShader";

/** Draw only what is this close (m) to the view car. */
const NEAR = 220;
const CAPACITY = 900;
/** Chevron spacing along the run-up (m) and how fast the pattern runs toward the lip (m/s). */
const CHEVRON_STEP = 9;
const CHEVRON_SPEED = 26;

/** A cheap deterministic hash in [0, 1). */
const hash = (n: number): number => {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
};

export class WorldFx {
  private readonly pool: BillboardPool;
  private readonly tmp = new Vector3();

  constructor(
    scene: Scene,
    private readonly track: TrackLayout,
    private readonly plans: readonly JumpPlan[],
    private readonly forces: ForceZones,
  ) {
    this.pool = new BillboardPool(scene, "worldFx", CAPACITY, createBillboardMaterial(scene, "worldFxMat", true));
  }

  /** `timeS` is the race time driving the duty cycles; `view` the camera / view car position (null: nothing drawn). */
  sync(timeS: number, view: { x: number; y: number; z: number } | null, assistOn: readonly boolean[]): void {
    const pool = this.pool;
    pool.begin();
    if (view) {
      this.chevrons(timeS, view, assistOn);
      this.forceStreaks(timeS, view);
    }
    pool.end();
  }

  private chevrons(timeS: number, view: { x: number; y: number; z: number }, on: readonly boolean[]): void {
    const J = TUNING.world.jump;
    const L = this.track.length;
    for (let k = 0; k < this.plans.length; k++) {
      if (on[k] === false) continue;
      const p = this.plans[k]!;
      const f = p.frame;
      if (Math.hypot(f.x - view.x, f.z - view.z) > NEAR + p.runUp) continue;
      const from = p.lip - Math.min(p.runUp, p.assistFrom, J.assistFromM);
      const phase = (timeS * CHEVRON_SPEED) % CHEVRON_STEP;
      for (let d = from + phase; d < p.lip; d += CHEVRON_STEP) {
        const fr = this.track.spotAt(((d % L) + L) % L, 0);
        if (Math.hypot(fr.position.x - view.x, fr.position.z - view.z) > NEAR) continue;
        const near = (d - from) / Math.max(1, p.lip - from); // brighter toward the lip
        for (const side of [-1, 1]) {
          const q = this.track.spotAt(((d % L) + L) % L, side * (p.halfWidth * 0.55));
          const hy = this.track.heightAt(q.position.x, q.position.z, q.position.y);
          const ax = Math.sin(q.heading) * 3.2;
          const az = Math.cos(q.heading) * 3.2;
          this.pool.push(
            q.position.x,
            hy + 0.12,
            q.position.z,
            0.7,
            ax,
            0,
            az,
            SHAPE_STREAK,
            3.2,
            1.7,
            0.2,
            0.35 + 0.6 * near,
          );
        }
      }
    }
  }

  private forceStreaks(timeS: number, view: { x: number; y: number; z: number }): void {
    const fz = this.forces;
    const t = this.tmp;
    for (let i = 0; i < fz.count; i++) {
      const z = fz.zones[i]!;
      const level = fz.levelOf(i, timeS);
      if (level < 0.05) continue;
      if (Math.hypot(z.cx - view.x, z.cz - view.z) > NEAR) continue;
      const look = z.spec.look ?? "wind";
      const steam = look === "steam";
      const n = Math.round((steam ? 14 : 18) * Math.min(1, level));
      const s = z.spec.size;
      // reach of the zone along its push direction, for the streak run length
      const reach = Math.max(s[0], s[1], s[2]);
      const speed = steam ? 7 : 22;
      for (let q = 0; q < n; q++) {
        const seed = i * 131 + q * 17;
        const life = 0.6 + 0.5 * hash(seed + 3);
        const age = (((timeS + hash(seed) * 3) % life) + life) % life;
        const u = age / life;
        // a start point inside the zone box (road frame), moved along the push direction as it ages
        const a = (hash(seed + 1) * 2 - 1) * s[0];
        const l = (hash(seed + 2) * 2 - 1) * s[1];
        const h = (hash(seed + 5) * 2 - 1) * s[2];
        t.set(
          z.cx + z.t[0] * a + z.r[0] * l + z.u[0] * h,
          z.cy + z.t[1] * a + z.r[1] * l + z.u[1] * h,
          z.cz + z.t[2] * a + z.r[2] * l + z.u[2] * h,
        );
        const travel = (u - 0.5) * Math.min(reach, speed * life);
        const px = t.x + z.dx * travel;
        const py = t.y + z.dy * travel;
        const pz = t.z + z.dz * travel;
        const fade = Math.sin(Math.PI * u) * Math.min(1, level);
        const len = steam ? 2.4 : 4;
        if (steam) this.pool.push(px, py, pz, 1.1 + 1.2 * u, 0, 0, 0, SHAPE_GLOW, 1.0, 1.0, 1.05, 0.22 * fade, seed);
        else
          this.pool.push(
            px,
            py,
            pz,
            0.18,
            z.dx * len,
            z.dy * len,
            z.dz * len,
            SHAPE_STREAK,
            1.1,
            1.2,
            1.3,
            0.5 * fade,
            seed,
          );
      }
    }
  }

  warm(at: Vector3): void {
    this.pool.warm(at);
  }

  dispose(): void {
    this.pool.dispose();
  }
}
