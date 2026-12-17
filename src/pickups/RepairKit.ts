// RepairKit: a single map pickup that fully repairs the car that drives through it (MapDefinition.repairKits). A Havok
// trigger volume like PickupBox; it takes no item mount. A car with nothing to repair (full HP, no part damage) and a
// wrecked car drive through and the kit stays. A taken kit is back after TUNING.repair.respawnS. Headless (sim, server):
// no meshes, only the logic. Look: a squat white case with a green band and a wrench emblem (original: not a red cross),
// bobbing in a green glow; all kits of a session share one set of materials (RepairKitSet).
import { setViewCull } from "../effects/viewCulling";
import { Constants } from "@babylonjs/core/Engines/constants";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { Scene } from "@babylonjs/core/scene";
import { TUNING } from "../config/tuning";
import type { GameContext } from "../types";
import type { Car } from "../vehicle/Car";
import { TriggerVolume } from "./TriggerVolume";

const CASE_SCALE = 1.3; // the case is drawn this much bigger than its CASE_* box so it reads from the chase camera
const CASE_W = 1.5;
const CASE_H = 0.6;
const CASE_D = 1.0;

/** What a session's repair kits share: the materials (and the night switch). `render` false (headless): nothing built. */
export class RepairKitSet {
  readonly white: StandardMaterial | null = null;
  readonly green: StandardMaterial | null = null;
  readonly glow: StandardMaterial | null = null;
  readonly ring: StandardMaterial | null = null;

  constructor(
    readonly scene: Scene,
    readonly render: boolean,
  ) {
    if (!render) return;
    const mat = (name: string, diffuse: Color3, emissive: Color3): StandardMaterial => {
      const m = new StandardMaterial(name, scene);
      m.diffuseColor = diffuse;
      m.emissiveColor = emissive;
      m.specularColor = new Color3(0.25, 0.25, 0.25);
      return m;
    };
    this.white = mat("repairKitWhite", new Color3(0.92, 0.94, 0.92), new Color3(0.18, 0.2, 0.18));
    this.green = mat("repairKitGreen", new Color3(0.08, 0.62, 0.24), new Color3(0.02, 0.3, 0.1));
    this.glow = mat("repairKitGlow", Color3.Black(), new Color3(0.2, 1, 0.4));
    this.glow.alpha = 0.1;
    this.glow.backFaceCulling = false;
    this.glow.disableLighting = true;
    this.ring = mat("repairKitRing", Color3.Black(), new Color3(0.2, 1, 0.4));
    this.ring.alpha = 0.55;
    this.ring.alphaMode = Constants.ALPHA_ADD;
    this.ring.backFaceCulling = false;
    this.ring.disableLighting = true;
  }

  /** Night maps: brighter emissive (bloom) so the kits read in the dark, like the item boxes. */
  setNight(on: boolean): void {
    if (!this.green || !this.white || !this.glow || !this.ring) return;
    this.white.emissiveColor = on ? new Color3(0.4, 0.45, 0.4) : new Color3(0.18, 0.2, 0.18);
    this.green.emissiveColor = on ? new Color3(0.05, 0.9, 0.3) : new Color3(0.02, 0.3, 0.1);
    this.glow.emissiveColor = on ? new Color3(0.3, 1.6, 0.6) : new Color3(0.2, 1, 0.4);
    this.glow.alpha = on ? 0.16 : 0.1;
    this.ring.emissiveColor = on ? new Color3(0.3, 1.6, 0.6) : new Color3(0.2, 1, 0.4);
  }

  dispose(): void {
    this.white?.dispose();
    this.green?.dispose();
    this.glow?.dispose();
    this.ring?.dispose();
  }
}

/** A wrench lying on the face whose normal is the node's local +z: a diagonal handle, an open-end head with a notch and a
 *  small round head at the other end. */
function addWrench(parent: TransformNode, set: RepairKitSet, mat: StandardMaterial, scale: number): Mesh[] {
  const scene = set.scene;
  const out: Mesh[] = [];
  const wrench = new TransformNode("repairKitWrench", scene);
  wrench.parent = parent;
  wrench.rotation.z = Math.PI / 4;
  wrench.scaling.setAll(scale);
  const add = (m: Mesh, x: number, y: number, mt: StandardMaterial): void => {
    m.parent = wrench;
    m.position.set(x, y, 0);
    m.material = mt;
    m.isPickable = false;
    out.push(m);
  };
  add(MeshBuilder.CreateBox("repairKitWrenchHandle", { width: 0.1, height: 0.5, depth: 0.025 }, scene), 0, 0, mat);
  const head = MeshBuilder.CreateCylinder(
    "repairKitWrenchHead",
    { diameter: 0.24, height: 0.025, tessellation: 12 },
    scene,
  );
  head.rotation.x = Math.PI / 2;
  add(head, 0, 0.27, mat);
  const tail = MeshBuilder.CreateCylinder(
    "repairKitWrenchTail",
    { diameter: 0.16, height: 0.025, tessellation: 10 },
    scene,
  );
  tail.rotation.x = Math.PI / 2;
  add(tail, 0, -0.27, mat);
  // the jaw: a notch cut into the head, in the background colour of the case
  add(
    MeshBuilder.CreateBox("repairKitWrenchJaw", { width: 0.09, height: 0.13, depth: 0.04 }, scene),
    0,
    0.35,
    set.white!,
  );
  return out;
}

export class RepairKit {
  /** Kit base point (road surface). */
  readonly position: Vector3;
  private _active = true;
  private respawnLeft = 0;
  private t = 0;
  private readonly root: TransformNode;
  private readonly trigger: TriggerVolume;
  private visRoot: TransformNode | null = null;
  private caseNode: TransformNode | null = null;
  private readonly meshes: Mesh[] = [];

  /** `onTaken(car, kit)` runs when a car takes the kit (the session adds the presentation and the net event). */
  constructor(
    ctx: GameContext,
    base: Vector3,
    private readonly set: RepairKitSet,
    private readonly onTaken: (car: Car, kit: RepairKit) => void,
  ) {
    const T = TUNING.repair;
    this.position = base.clone();
    this.root = new TransformNode("repairKit", ctx.scene);
    this.root.position.copyFrom(base);
    if (set.render) this.buildMesh();
    this.trigger = new TriggerVolume(
      ctx,
      this.root,
      new Vector3(0, 1.3, 0),
      new Vector3(T.triggerSize, 2.6, T.triggerSize),
      (car) => this.tryCollect(car),
    );
  }

  get active(): boolean {
    return this._active;
  }

  /** The point the case floats at (burst and flash position). */
  get casePosition(): Vector3 {
    return new Vector3(
      this.position.x,
      this.position.y + TUNING.repair.hoverHeight + (CASE_H / 2) * CASE_SCALE,
      this.position.z,
    );
  }

  private buildMesh(): void {
    const set = this.set;
    const scene = set.scene;
    const vis = new TransformNode("repairKitVisual", scene);
    vis.position.copyFrom(this.position);
    this.visRoot = vis;
    const keep = <M extends Mesh>(m: M, mat: StandardMaterial, parent: TransformNode, x = 0, y = 0, z = 0): M => {
      m.parent = parent;
      m.position.set(x, y, z);
      m.material = mat;
      m.isPickable = false;
      this.meshes.push(m);
      return m;
    };
    const caseNode = new TransformNode("repairKitCase", scene);
    caseNode.parent = vis;
    caseNode.scaling.setAll(CASE_SCALE);
    this.caseNode = caseNode;
    keep(
      MeshBuilder.CreateBox("repairKitBody", { width: CASE_W, height: CASE_H, depth: CASE_D }, scene),
      set.white!,
      caseNode,
    );
    // a green band around the middle, a lid rim and a carrying handle on the lid
    keep(
      MeshBuilder.CreateBox("repairKitBand", { width: CASE_W + 0.04, height: 0.1, depth: CASE_D + 0.04 }, scene),
      set.green!,
      caseNode,
      0,
      -0.1,
      0,
    );
    keep(
      MeshBuilder.CreateBox("repairKitRim", { width: CASE_W + 0.04, height: 0.05, depth: CASE_D + 0.04 }, scene),
      set.green!,
      caseNode,
      0,
      CASE_H / 2 - 0.02,
      0,
    );
    keep(
      MeshBuilder.CreateBox("repairKitHandle", { width: 0.5, height: 0.07, depth: 0.1 }, scene),
      set.green!,
      caseNode,
      0,
      CASE_H / 2 + 0.1,
      CASE_D * 0.36,
    );
    for (const sx of [-0.2, 0.2])
      keep(
        MeshBuilder.CreateBox("repairKitPost", { width: 0.07, height: 0.1, depth: 0.1 }, scene),
        set.green!,
        caseNode,
        sx,
        CASE_H / 2 + 0.05,
        CASE_D * 0.36,
      );
    // wrench emblem: on the lid and on both long faces
    const top = new TransformNode("repairKitEmblemTop", scene);
    top.parent = caseNode;
    top.position.set(0, CASE_H / 2 + 0.03, -0.12);
    top.rotation.x = -Math.PI / 2;
    this.meshes.push(...addWrench(top, set, set.green!, 0.95));
    for (const side of [1, -1]) {
      const face = new TransformNode("repairKitEmblemSide", scene);
      face.parent = caseNode;
      face.position.set(0, 0.08, side * (CASE_D / 2 + 0.03));
      if (side < 0) face.rotation.y = Math.PI;
      this.meshes.push(...addWrench(face, set, set.green!, 0.8));
    }
    // glow: a faint open column and a ring on the road
    const column = MeshBuilder.CreateCylinder(
      "repairKitGlow",
      { diameterBottom: 2.2, diameterTop: 0.7, height: 2.6, tessellation: 20, cap: 0 },
      scene,
    );
    keep(column, set.glow!, vis, 0, 1.3, 0);
    const ring = MeshBuilder.CreateDisc("repairKitRing", { radius: 1.35, tessellation: 28 }, scene);
    ring.rotation.x = Math.PI / 2;
    keep(ring, set.ring!, vis, 0, 0.06, 0);
    for (const m of this.meshes) setViewCull(m, { cullSmall: true });
    this.show();
  }

  private tryCollect(car: Car): void {
    if (!this._active || car.noPickups) return;
    if (!car.repairKit()) return; // wrecked, or nothing to repair: it drives through and the kit stays
    this._active = false;
    this.respawnLeft = TUNING.repair.respawnS;
    this.show();
    this.onTaken(car, this);
  }

  private show(): void {
    this.visRoot?.setEnabled(this._active);
  }

  /** Spin and bob of the case (presentation only). */
  animate(dt: number): void {
    if (!this.caseNode) return;
    const T = TUNING.repair;
    this.t += dt;
    this.caseNode.rotation.y = this.t * T.spinSpeed;
    this.caseNode.position.y = T.hoverHeight + (CASE_H / 2) * CASE_SCALE + Math.sin(this.t * 2.2) * 0.1;
  }

  /** Replica: show the server's active flag. */
  setActive(active: boolean): void {
    if (active === this._active) return;
    this._active = active;
    this.show();
  }

  update(dt: number): void {
    if (!this._active) {
      this.respawnLeft -= dt;
      if (this.respawnLeft <= 0) {
        this._active = true;
        this.show();
      }
    }
    if (this._active) {
      // a car already inside the volume when the kit is back (or got hurt inside it) takes it now
      for (const car of this.trigger.inside) {
        this.tryCollect(car);
        if (!this._active) break;
      }
    }
    this.animate(dt);
  }

  reset(): void {
    this._active = true;
    this.respawnLeft = 0;
    this.show();
    this.trigger.inside.clear();
  }

  dispose(): void {
    this.trigger.dispose();
    for (const m of this.meshes) m.dispose();
    this.visRoot?.dispose();
    this.root.dispose();
  }
}
