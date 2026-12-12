// ChainWrapFx: the chain loops round the rear wheels of a wrapped car (v23 Chain shot; CarHealth.wrapLeft > 0), browser only.
// One thin-instance mesh of chain links (the same unlit pool as the tether cables: no lights, no extra varyings) sized for
// every car at once and filled in `warm` before the race: nothing is created while racing. Per wrapped car: a ring of links
// round each rear wheel and a short chain across the axle, drawn in the car's render pose; the ring tightens as the wrap
// runs out and the whole thing is gone with the wrap (the sim's `wrapLeft`).
import { Color3 } from "@babylonjs/core/Maths/math.color";
import type { Matrix } from "@babylonjs/core/Maths/math.vector";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import type { Scene } from "@babylonjs/core/scene";
import type { Car } from "../vehicle/Car";
import { wheelRestPivotOf } from "../vehicle/restPose";
import { Pool } from "./GunFx";

const RING_LINKS = 9;
const AXLE_LINKS = 4;
const PER_CAR = 2 * RING_LINKS + AXLE_LINKS;

export class ChainWrapFx {
  private readonly pool: Pool;
  private readonly mat: StandardMaterial;
  private readonly a = new Vector3();
  private readonly b = new Vector3();

  /** `cars`: how many cars can be wrapped at once (the pool holds every one of them). */
  constructor(scene: Scene, cars: number, night = false) {
    this.mat = new StandardMaterial("chainWrapMat", scene);
    this.mat.disableLighting = true;
    this.mat.emissiveColor = new Color3(0.2, 0.2, 0.23).scale(night ? 1.8 : 1);
    this.mat.diffuseColor = Color3.Black();
    this.mat.specularColor = Color3.Black();
    this.pool = new Pool(scene, "chainWrapLinks", Math.max(1, cars) * PER_CAR, { w: 0.06, h: 0.06, d: 1 }, this.mat);
  }

  warm(at: Vector3): void {
    this.pool.warm(at);
  }

  endWarm(): void {
    this.pool.begin();
    this.pool.end();
  }

  /** One frame: rewrites the pool from the cars' wrap state (`time` = seconds, a slow turn of the links round the wheel). */
  sync(cars: readonly Car[], time: number): void {
    const p = this.pool;
    p.begin();
    for (const car of cars) {
      const w = car.hp.wrapLeft;
      if (w <= 0 || car.wrecked) continue;
      const m = car.root.getWorldMatrix();
      const spec = car.spec;
      const rl = wheelRestPivotOf(spec, 2);
      const rr = wheelRestPivotOf(spec, 3);
      const r = spec.wheelRadius * (1.02 + 0.12 * Math.min(1, w / 0.6)); // the loop tightens as it runs out
      for (const wheel of [rl, rr]) {
        for (let i = 0; i < RING_LINKS; i++) {
          const a0 = (i / RING_LINKS) * Math.PI * 2 + time * 3;
          const a1 = ((i + 1) / RING_LINKS) * Math.PI * 2 + time * 3;
          // a ring in the wheel's plane (the car's y / z axes)
          this.link(
            m,
            wheel.x,
            wheel.y + Math.sin(a0) * r,
            wheel.z + Math.cos(a0) * r,
            wheel.x,
            wheel.y + Math.sin(a1) * r,
            wheel.z + Math.cos(a1) * r,
          );
        }
      }
      // across the axle between the two wheels, sagging a little
      const sag = (u: number): number => -0.12 * Math.sin(u * Math.PI);
      for (let i = 0; i < AXLE_LINKS; i++) {
        const u0 = i / AXLE_LINKS;
        const u1 = (i + 1) / AXLE_LINKS;
        this.link(m, rl.x + (rr.x - rl.x) * u0, rl.y + sag(u0), rl.z, rl.x + (rr.x - rl.x) * u1, rl.y + sag(u1), rl.z);
      }
    }
    p.end();
  }

  private link(m: Matrix, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): void {
    Vector3.TransformCoordinatesFromFloatsToRef(x0, y0, z0, m, this.a);
    Vector3.TransformCoordinatesFromFloatsToRef(x1, y1, z1, m, this.b);
    const dx = this.b.x - this.a.x;
    const dy = this.b.y - this.a.y;
    const dz = this.b.z - this.a.z;
    const l = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (l < 1e-4) return;
    this.pool.pushStreak(
      (this.a.x + this.b.x) / 2,
      (this.a.y + this.b.y) / 2,
      (this.a.z + this.b.z) / 2,
      dx / l,
      dy / l,
      dz / l,
      l * 0.92,
    );
  }

  dispose(): void {
    this.pool.mesh.dispose();
    this.mat.dispose();
  }
}
