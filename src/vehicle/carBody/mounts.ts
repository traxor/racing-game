// Visible weapon mounts: procedural meshes for the roof items (launcher pods and the gatling turret), built hidden
// at the roof mount point of the car's ground-up frame (see profiles.ts mountPoints) and switched on while the item is
// mounted. Cheap on purpose: the car's own trim / rim materials plus one unlit emissive material for the muzzle flash
// (the WebGPU varying budget leaves no room for new PBR variants). The garage showroom never switches any on.
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import type { Material } from "@babylonjs/core/Materials/material";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { Scene } from "@babylonjs/core/scene";
import type { ItemId } from "../../types";
import { merge } from "./geom";
import type { MountPoint } from "./profiles";

export interface RoofMounts {
  /** Shows the mesh of roof item `id` (null or an item without a roof mesh: none). */
  set(id: ItemId | null): void;
  /** The gatling turret: yaw relative to the car (rad), barrel angle (rad), muzzle flash lit. */
  setGun(yaw: number, barrel: number, flash: boolean): void;
  readonly meshes: Mesh[];
  readonly nodes: TransformNode[];
  readonly materials: StandardMaterial[];
}

interface Part {
  mesh: Mesh;
}

export function buildRoofMounts(
  scene: Scene,
  name: string,
  parent: TransformNode,
  at: MountPoint,
  trim: Material,
  metal: Material,
): RoofMounts {
  const meshes: Mesh[] = [];
  const nodes: TransformNode[] = [];
  const flashMat = new StandardMaterial(`${name}_flash`, scene);
  flashMat.disableLighting = true;
  flashMat.emissiveColor = new Color3(3, 2.2, 0.9);
  flashMat.diffuseColor = Color3.Black();
  flashMat.specularColor = Color3.Black();

  const root = new TransformNode(`${name}_roofMount`, scene);
  root.parent = parent;
  root.position.set(at.x, at.y, at.z);
  nodes.push(root);

  const box = (w: number, h: number, d: number, x: number, y: number, z: number): Part => {
    const m = MeshBuilder.CreateBox(`${name}_mb`, { width: w, height: h, depth: d }, scene);
    m.position.set(x, y, z);
    return { mesh: m };
  };
  /** A cylinder along z (the barrel / tube axis). */
  const tube = (diam: number, len: number, x: number, y: number, z: number): Part => {
    const m = MeshBuilder.CreateCylinder(`${name}_mc`, { diameter: diam, height: len, tessellation: 12 }, scene);
    m.rotation.x = Math.PI / 2;
    m.position.set(x, y, z);
    return { mesh: m };
  };
  const finish = (label: string, parts: Part[], mat: Material, into: TransformNode): Mesh => {
    const m = merge(
      `${name}_${label}`,
      parts.map((p) => p.mesh),
    )!;
    m.material = mat;
    m.parent = into;
    m.isPickable = false; // hidden with its (disabled) node until the item is mounted
    meshes.push(m);
    return m;
  };
  const slot = (id: string): TransformNode => {
    const n = new TransformNode(`${name}_roof_${id}`, scene);
    n.parent = root;
    n.setEnabled(false);
    nodes.push(n);
    return n;
  };

  // --- launcher pods: a base plate, then the tubes or cells pointing along the item's direction
  const pods = new Map<ItemId, TransformNode>();
  const pod = (id: ItemId, build: (n: TransformNode) => void): void => {
    const n = slot(id);
    build(n);
    pods.set(id, n);
  };
  const plate = (len: number, wide: number): Part => box(wide, 0.05, len, 0, 0.025, 0);
  // Seeker: one fat tube forward
  pod("missile", (n) => {
    finish("seekerBase", [plate(1.0, 0.36), tube(0.22, 1.05, 0, 0.18, 0.02)], trim, n);
    finish("seekerMuzzle", [tube(0.16, 0.06, 0, 0.18, 0.55)], metal, n);
  });
  // Skyhammer (v26): a vertical launch tube: a base plate with a collar and two clamps, a tall tube, a muzzle ring and a dark cap
  const upTube = (diam: number, len: number, y: number, x = 0, z = 0): Part => {
    const m = MeshBuilder.CreateCylinder(`${name}_mv`, { diameter: diam, height: len, tessellation: 14 }, scene);
    m.position.set(x, y, z);
    return { mesh: m };
  };
  pod("skyhammer", (n) => {
    finish(
      "skyBase",
      [
        plate(0.62, 0.5),
        upTube(0.4, 0.1, 0.1), // the collar
        upTube(0.3, 0.74, 0.42), // the launch tube
        box(0.06, 0.34, 0.1, -0.2, 0.25, 0), // clamps to the plate
        box(0.06, 0.34, 0.1, 0.2, 0.25, 0),
      ],
      trim,
      n,
    );
    finish("skyMuzzle", [upTube(0.36, 0.05, 0.8), upTube(0.24, 0.04, 0.8)], metal, n);
  });
  // Tail-gunner: the tube points back
  pod("tailgunner", (n) => {
    finish("tailBase", [plate(1.0, 0.36), tube(0.2, 1.05, 0, 0.17, -0.02)], trim, n);
    finish("tailMuzzle", [tube(0.14, 0.06, 0, 0.17, -0.55)], metal, n);
  });
  // Darts: a triple tube (one over two)
  pod("darts", (n) => {
    finish(
      "dartBase",
      [plate(0.95, 0.4), tube(0.11, 0.95, -0.08, 0.1, 0), tube(0.11, 0.95, 0.08, 0.1, 0), tube(0.11, 0.95, 0, 0.21, 0)],
      trim,
      n,
    );
  });
  // Chain shot: a squat launcher, two short wide muzzles side by side over a chain drum
  pod("chainshot", (n) => {
    finish("chainBase", [plate(0.8, 0.5), box(0.4, 0.14, 0.4, 0, 0.12, -0.12)], trim, n);
    finish("chainMuzzles", [tube(0.15, 0.5, -0.11, 0.16, 0.18), tube(0.15, 0.5, 0.11, 0.16, 0.18)], metal, n);
  });
  // Hornet: a six-cell box, two rows of three cells on its front face
  pod("hornet", (n) => {
    finish("hornetBox", [plate(0.8, 0.62), box(0.58, 0.26, 0.7, 0, 0.18, 0)], trim, n);
    const cells: Part[] = [];
    for (const x of [-0.18, 0, 0.18]) for (const y of [0.12, 0.24]) cells.push(box(0.1, 0.09, 0.03, x, y, 0.355));
    finish("hornetCells", cells, metal, n);
  });

  // --- gatling: a fixed base, a turret that yaws, and a barrel cluster that spins inside it
  const gat = slot("gatling");
  finish("gatBase", [box(0.4, 0.08, 0.4, 0, 0.04, 0), tube(0.22, 0.1, 0, 0.12, 0)], trim, gat);
  const turret = new TransformNode(`${name}_gatTurret`, scene);
  turret.parent = gat;
  turret.position.y = 0.2;
  nodes.push(turret);
  finish("gatHousing", [box(0.26, 0.2, 0.34, 0, 0.05, -0.02), tube(0.1, 0.16, 0, 0.0, 0.2)], trim, turret);
  const barrels = new TransformNode(`${name}_gatBarrels`, scene);
  barrels.parent = turret;
  barrels.position.set(0, 0.02, 0.32);
  nodes.push(barrels);
  const rod: Part[] = [];
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    rod.push(tube(0.035, 0.7, Math.cos(a) * 0.055, Math.sin(a) * 0.055, 0.2));
  }
  rod.push(tube(0.05, 0.7, 0, 0, 0.2));
  finish("gatBarrels", rod, metal, barrels);
  // the muzzle flash: a short unlit star at the barrel tips, lit for a moment after each round
  const flash = MeshBuilder.CreateBox(`${name}_gatFlash`, { width: 0.34, height: 0.04, depth: 0.28 }, scene);
  const flash2 = MeshBuilder.CreateBox(`${name}_gatFlash2`, { width: 0.04, height: 0.34, depth: 0.28 }, scene);
  flash.position.z = 0.64;
  flash2.position.z = 0.64;
  const flashMesh = merge(`${name}_gatFlashMesh`, [flash, flash2])!;
  flashMesh.material = flashMat;
  flashMesh.parent = turret;
  flashMesh.isPickable = false;
  flashMesh.setEnabled(false);
  meshes.push(flashMesh);
  flashMesh.onDisposeObservable.addOnce(() => flashMat.dispose());

  let shown: ItemId | null = null;
  const set = (id: ItemId | null): void => {
    if (id === shown) return;
    shown = id;
    for (const [pid, n] of pods) n.setEnabled(pid === id);
    gat.setEnabled(id === "gatling");
    if (id !== "gatling") flashMesh.setEnabled(false);
  };
  const setGun = (yaw: number, barrel: number, lit: boolean): void => {
    turret.rotation.y = yaw;
    barrels.rotation.z = barrel;
    flashMesh.setEnabled(lit && shown === "gatling");
  };
  return { set, setGun, meshes, nodes, materials: [flashMat] };
}
