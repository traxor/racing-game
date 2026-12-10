// BoostPad: fixed boost strip on the track; a Havok trigger volume that boosts any car touching it.
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { TUNING } from "../config/tuning";
import type { GameContext, Spot } from "../types";
import type { Car } from "../vehicle/Car";
import { TriggerVolume } from "./TriggerVolume";

export class BoostPad {
  readonly spot: Spot;
  private readonly root: TransformNode;
  private readonly meshes: Mesh[] = [];
  private readonly materials: StandardMaterial[] = [];
  private readonly trigger: TriggerVolume;
  private t = 0;

  constructor(ctx: GameContext, spot: Spot) {
    this.spot = spot;
    const T = TUNING.boostPad;
    const scene = ctx.scene;
    this.root = new TransformNode("boostPad", scene);
    this.root.position.copyFrom(spot.position);
    this.root.rotation.y = spot.heading;

    const base = new StandardMaterial("boostPadBase", scene);
    base.diffuseColor = new Color3(0.02, 0.05, 0.08);
    base.emissiveColor = new Color3(0.0, 0.25, 0.4);
    base.specularColor = Color3.Black();
    const chev = new StandardMaterial("boostPadChevron", scene);
    chev.diffuseColor = Color3.Black();
    chev.emissiveColor = new Color3(0.2, 0.95, 1.0);
    chev.specularColor = Color3.Black();
    this.materials.push(base, chev);

    const strip = MeshBuilder.CreateBox("boostPadStrip", { width: T.width, height: 0.03, depth: T.length }, scene);
    strip.parent = this.root;
    strip.position.y = 0.025;
    strip.material = base;
    strip.isPickable = false;
    this.meshes.push(strip);

    // Chevrons pointing along +Z of the node (the heading): two angled bars each.
    const n = 3;
    const barLen = T.width * 0.62;
    const ang = 0.7;
    for (let i = 0; i < n; i++) {
      const z = (i - (n - 1) / 2) * (T.length / (n + 0.2));
      for (const side of [-1, 1]) {
        const bar = MeshBuilder.CreateBox("boostPadChevronBar", { width: barLen, height: 0.02, depth: 0.45 }, scene);
        bar.parent = this.root;
        bar.position.set(
          side * barLen * 0.5 * Math.cos(ang),
          0.05,
          z - Math.abs(side * barLen * 0.5 * Math.sin(ang)) * 0.6,
        );
        bar.rotation.y = side * ang;
        bar.material = chev;
        bar.isPickable = false;
        this.meshes.push(bar);
      }
    }

    this.trigger = new TriggerVolume(
      ctx,
      this.root,
      new Vector3(0, 1.0, 0),
      new Vector3(T.width, 2.2, T.length),
      (car) => this.boost(car),
    );
  }

  private boost(car: Car): void {
    car.applyBoost(TUNING.boostPad.duration);
  }

  update(dt: number): void {
    this.t += dt;
    // Cars that stay on the pad keep the boost topped up (applyBoost takes the max, no stacking).
    for (const car of this.trigger.inside) this.boost(car);
    const pulse = 0.75 + 0.25 * Math.sin(this.t * 6);
    (this.materials[1] as StandardMaterial).emissiveColor.set(0.2 * pulse, 0.95 * pulse, 1.0 * pulse);
  }

  reset(): void {
    this.trigger.inside.clear();
    this.t = 0;
  }

  dispose(): void {
    this.trigger.dispose();
    for (const m of this.meshes) m.dispose();
    for (const m of this.materials) m.dispose();
    this.root.dispose();
  }
}
