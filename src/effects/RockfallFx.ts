// RockfallFx: the look of a rockfall (docs/PLAN-v31-maps.md WP3): the boulders (a pool of rough spheres per size bucket, moved by the
// very same `rockAt` the colliders use), and a landing reticle on the road while a fall rumbles and its boulders are in the air. The
// dust and the camera shake of a landing come from the session (particles / shakeFor on the `land` event). Browser only; built before
// `raceReady`, parked far below the world until used, so the warm-up compiles the one rock material.
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Quaternion } from "@babylonjs/core/Maths/math.vector";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import type { Scene } from "@babylonjs/core/scene";
import type { WorldHazards } from "../race/WorldHazards";
import { ROCK_BUCKETS, newRockState, rockAt } from "../race/Rockfall";
import type { FallPlan, RockState } from "../race/Rockfall";
import type { TrackLayout } from "../track/TrackLayout";

const PARK_Y = -300;

export class RockfallFx {
  private readonly rocks: Mesh[][] = [];
  private readonly used: number[] = [];
  private readonly reticles: Mesh[] = [];
  private usedReticles = 0;
  private readonly rock: PBRMaterial;
  private readonly ring: PBRMaterial;
  private readonly st: RockState = newRockState();
  private readonly q = Quaternion.Identity();
  private disposed = false;

  constructor(
    scene: Scene,
    private readonly hazards: WorldHazards,
    private readonly track: TrackLayout,
  ) {
    this.rock = new PBRMaterial("rockfall.rock", scene);
    this.rock.albedoColor = new Color3(0.36, 0.32, 0.28);
    this.rock.metallic = 0;
    this.rock.roughness = 0.95;
    this.ring = new PBRMaterial("rockfall.ring", scene);
    this.ring.albedoColor = new Color3(0.5, 0.05, 0.03);
    this.ring.emissiveColor = new Color3(2.4, 0.2, 0.1);
    this.ring.metallic = 0;
    this.ring.roughness = 0.8;
    this.ring.alpha = 0.55;
    const per = Math.max(1, ...hazards.zones.map((z) => z.count * 2));
    for (let b = 0; b < ROCK_BUCKETS; b++) {
      const list: Mesh[] = [];
      for (let k = 0; k < per; k++) {
        const m = MeshBuilder.CreateIcoSphere(`rockfall.rock${b}.${k}`, { radius: 1, subdivisions: 2, flat: true }, scene);
        m.material = this.rock;
        m.isPickable = false;
        m.position.y = PARK_Y;
        m.rotationQuaternion = Quaternion.Identity();
        list.push(m);
      }
      this.rocks.push(list);
      this.used.push(0);
    }
    for (let k = 0; k < per; k++) {
      const r = MeshBuilder.CreateDisc(`rockfall.reticle${k}`, { radius: 1, tessellation: 24 }, scene);
      r.material = this.ring;
      r.isPickable = false;
      r.position.y = PARK_Y;
      r.rotation.x = Math.PI / 2;
      this.reticles.push(r);
    }
  }

  /** Draws the falls live at race time `t` (seconds). */
  sync(t: number): void {
    if (this.disposed) return;
    const sim = this.hazards.rocks;
    if (!sim) return;
    this.used.fill(0);
    this.usedReticles = 0;
    for (const f of sim.falls) this.drawFall(f, t);
    for (let b = 0; b < this.rocks.length; b++) {
      const list = this.rocks[b]!;
      for (let k = this.used[b]!; k < list.length; k++) list[k]!.position.y = PARK_Y;
    }
    for (let k = this.usedReticles; k < this.reticles.length; k++) this.reticles[k]!.position.y = PARK_Y;
  }

  private drawFall(f: FallPlan, t: number): void {
    const u = t - f.startS;
    for (let i = 0; i < f.boulders.length; i++) {
      const b = f.boulders[i]!;
      const shattered = (f.mask & (1 << i)) !== 0;
      const s = rockAt(b, u, shattered, this.st);
      if (s.phase === "gone") continue;
      // the landing reticle: from the rumble until the boulder lands
      if (u < b.tLand && !shattered && this.usedReticles < this.reticles.length) {
        const r = this.reticles[this.usedReticles++]!;
        const gy = this.track.heightAt(b.x1, b.z1, b.y1) + 0.06;
        r.position.set(b.x1, gy, b.z1);
        const k = b.r * (1.2 + 0.25 * Math.sin(u * 10));
        r.scaling.set(k, k, 1);
      }
      if (s.phase === "pending") continue;
      const list = this.rocks[b.bucket]!;
      const idx = this.used[b.bucket]!;
      if (idx >= list.length) continue;
      this.used[b.bucket] = idx + 1;
      const m = list[idx]!;
      const sink = s.phase === "sink" ? Math.max(0, 1 - s.age / 1.5) : 1;
      m.position.set(s.x, s.y - (1 - sink) * s.r, s.z);
      m.scaling.setAll(s.r * (0.6 + 0.4 * sink));
      Quaternion.RotationYawPitchRollToRef(b.spin * s.rot * 0.7, s.rot, b.spin * s.rot * 0.4, this.q);
      m.rotationQuaternion!.copyFrom(this.q);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const l of this.rocks) for (const m of l) m.dispose();
    for (const m of this.reticles) m.dispose();
    this.rock.dispose();
    this.ring.dispose();
  }
}
