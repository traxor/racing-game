// RockfallFx: the look of a rockfall (docs/PLAN-v31-maps.md WP3): the boulders (irregular displaced-icosphere rocks, a pool of clones per
// size bucket that share one geometry, moved by the very same `rockAt` the colliders use), and a flat landing reticle on the road while
// a fall rumbles and its boulders are in the air. The dust and the camera shake of a landing come from the session (particles /
// shakeFor on the `land` event). Browser only; built before `raceReady`, parked far below the world until used, so the warm-up compiles
// the one rock material. `useSceneryRock()` swaps in the scenery's own rock material once the scenery exists.
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Quaternion } from "@babylonjs/core/Maths/math.vector";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import type { Material } from "@babylonjs/core/Materials/material";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import type { Scene } from "@babylonjs/core/scene";
import type { WorldHazards } from "../race/WorldHazards";
import { ROCK_BUCKETS, newRockState, rockAt } from "../race/Rockfall";
import type { FallPlan, RockState } from "../race/Rockfall";
import type { TrackLayout } from "../track/TrackLayout";
import { primeNonUniformScale } from "./warmScale";
import { WORLD_MATS, boulderMesh, reticleParts } from "./worldModels";

const PARK_Y = -300;

export class RockfallFx {
  private readonly rocks: Mesh[][] = [];
  private readonly used: number[] = [];
  private readonly reticles: Mesh[] = [];
  private usedReticles = 0;
  private readonly rock: PBRMaterial;
  private readonly ring: PBRMaterial;
  private sceneryRock: Material | null = null;
  private readonly st: RockState = newRockState();
  private readonly q = Quaternion.Identity();
  private disposed = false;

  constructor(
    private readonly scene: Scene,
    private readonly hazards: WorldHazards,
    private readonly track: TrackLayout,
  ) {
    this.rock = new PBRMaterial("rockfall.rock", scene);
    this.rock.albedoColor = new Color3(0.38, 0.35, 0.32);
    this.rock.metallic = 0;
    this.rock.roughness = 0.9;
    const rd = WORLD_MATS.reticle!;
    this.ring = new PBRMaterial("rockfall.ring", scene);
    this.ring.albedoColor = new Color3(rd.color[0], rd.color[1], rd.color[2]);
    this.ring.emissiveColor = new Color3(rd.emissive![0], rd.emissive![1], rd.emissive![2]);
    this.ring.metallic = 0;
    this.ring.roughness = 0.8;
    this.ring.backFaceCulling = false;
    const per = Math.max(1, ...hazards.zones.map((z) => z.count * 2));
    for (let b = 0; b < ROCK_BUCKETS; b++) {
      // one irregular rock per size bucket, shared by every clone of the bucket
      const raw = boulderMesh(b + 1);
      const src = new Mesh(`rockfall.rock${b}`, scene);
      const vd = new VertexData();
      vd.positions = raw.pos;
      vd.normals = raw.nor;
      vd.uvs = raw.uv;
      vd.indices = raw.idx;
      vd.applyToMesh(src);
      src.material = this.rock;
      src.isPickable = false;
      src.position.y = PARK_Y;
      src.rotationQuaternion = Quaternion.Identity();
      const list: Mesh[] = [src];
      for (let k = 1; k < per; k++) {
        const m = src.clone(`rockfall.rock${b}.${k}`);
        m.position.y = PARK_Y;
        m.rotationQuaternion = Quaternion.Identity();
        list.push(m);
      }
      this.rocks.push(list);
      this.used.push(0);
    }
    const flat = reticleParts();
    for (let k = 0; k < per; k++) {
      const r = new Mesh(`rockfall.reticle${k}`, scene);
      const vd = new VertexData();
      vd.positions = flat.pos;
      vd.normals = flat.nor;
      vd.indices = flat.idx;
      vd.applyToMesh(r);
      r.material = this.ring;
      r.isPickable = false;
      r.position.y = PARK_Y;
      primeNonUniformScale(r); // drawn at (k, 1, k): the warm-up must compile the NONUNIFORMSCALING variant
      this.reticles.push(r);
    }
  }

  /** Use the scenery's rock material (`rockFallbackMat`) for the boulders once the scenery has been built; keeps ours when absent. */
  useSceneryRock(): void {
    if (this.disposed || this.sceneryRock) return;
    const m = this.scene.getMaterialByName("rockFallbackMat");
    if (!m) return;
    this.sceneryRock = m;
    for (const list of this.rocks) for (const r of list) r.material = m;
    this.rock.dispose();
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
      // the landing reticle: from the rumble until the boulder lands; a ring lying flat on the road
      if (u < b.tLand && !shattered && this.usedReticles < this.reticles.length) {
        const r = this.reticles[this.usedReticles++]!;
        const gy = this.track.heightAt(b.x1, b.z1, b.y1) + 0.07;
        r.position.set(b.x1, gy, b.z1);
        const k = b.r * (1.2 + 0.25 * Math.sin(u * 10));
        r.scaling.set(k, 1, k);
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
