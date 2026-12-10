// Visible bumper shields: the ram plate (angled steel plate across the nose) and the rear guard (a bar cage across the
// tail), procedural, built hidden at the front / rear mount point of the car's ground-up frame (profiles.ts mountPoints)
// and sized from the class's CarSpec width. Each has an intact and a dented variant (swapped at half hit points) and a
// short unlit flash shell for the hit flash. Browser only (the headless sim builds none). Only the car's own metal / trim
// PBR materials plus one unlit StandardMaterial per car are used: no new PBR variants (WebGPU varying budget).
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

/** What the model shows of a bumper shield: its item and hit points as a fraction of full. */
export interface ShieldView {
  id: ItemId;
  frac: number;
}

/** Below this fraction of hit points the dented variant shows. */
export const DENTED_BELOW = 0.5;
/** Seconds a hit flash takes to fade. */
export const SHIELD_FLASH_S = 0.16;

export interface BumperMounts {
  /** Shows the front / rear shield (null = nothing mounted); `dt` fades the hit flashes. */
  set(front: ShieldView | null, rear: ShieldView | null, dt: number): void;
  /** A short hit flash on a slot. */
  flash(slot: "front" | "rear"): void;
  readonly meshes: Mesh[];
  readonly nodes: TransformNode[];
}

export const NO_BUMPERS: BumperMounts = { set: (): void => {}, flash: (): void => {}, meshes: [], nodes: [] };

interface Slot {
  intact: TransformNode;
  dented: TransformNode;
  flash: Mesh;
  /** 0 = nothing, 1 = intact shown, 2 = dented shown. */
  shown: 0 | 1 | 2;
  flashLeft: number;
}

export function buildBumperMounts(
  scene: Scene,
  name: string,
  parent: TransformNode,
  width: number,
  front: MountPoint,
  rear: MountPoint,
  trim: Material,
  metal: Material,
): BumperMounts {
  const meshes: Mesh[] = [];
  const nodes: TransformNode[] = [];
  const w = width;
  const flashMat = new StandardMaterial(`${name}_shieldFlash`, scene);
  flashMat.disableLighting = true;
  flashMat.emissiveColor = new Color3(0.5, 1.5, 2.4);
  flashMat.diffuseColor = Color3.Black();
  flashMat.specularColor = Color3.Black();
  flashMat.backFaceCulling = false;
  flashMat.alpha = 0;

  const box = (bw: number, bh: number, bd: number, x: number, y: number, z: number, rx = 0, rz = 0): Mesh => {
    const m = MeshBuilder.CreateBox(`${name}_sb`, { width: bw, height: bh, depth: bd }, scene);
    m.position.set(x, y, z);
    m.rotation.x = rx;
    m.rotation.z = rz;
    return m;
  };
  /** A cylinder along x (a cross bar) or y (an upright). */
  const bar = (axis: "x" | "y", len: number, x: number, y: number, z: number, tilt = 0): Mesh => {
    const m = MeshBuilder.CreateCylinder(`${name}_sc`, { diameter: 0.05, height: len, tessellation: 8 }, scene);
    m.rotation.z = axis === "x" ? Math.PI / 2 + tilt : tilt;
    m.position.set(x, y, z);
    return m;
  };
  const mount = (at: MountPoint, label: string): TransformNode => {
    const n = new TransformNode(`${name}_${label}Mount`, scene);
    n.parent = parent;
    n.position.set(at.x, at.y, at.z);
    nodes.push(n);
    return n;
  };
  const variant = (into: TransformNode, label: string, parts: [Mesh[], Material][]): TransformNode => {
    const n = new TransformNode(`${name}_${label}`, scene);
    n.parent = into;
    n.setEnabled(false);
    nodes.push(n);
    for (const [ms, mat] of parts) {
      const m = merge(`${name}_${label}Mesh`, ms)!;
      m.material = mat;
      m.parent = n;
      m.isPickable = false;
      meshes.push(m);
    }
    return n;
  };
  const flashShell = (into: TransformNode, label: string, bw: number, bh: number, bd: number, z: number): Mesh => {
    const m = MeshBuilder.CreateBox(`${name}_${label}Flash`, { width: bw, height: bh, depth: bd }, scene);
    m.position.set(0, 0, z);
    m.material = flashMat;
    m.parent = into;
    m.isPickable = false;
    m.setEnabled(false);
    meshes.push(m);
    return m;
  };

  // --- ram plate: a plate leaning back across the nose on two struts, a splitter lip and end wings
  const fNode = mount(front, "front");
  const plateRX = -0.3;
  const plateW = w * 0.94;
  const ramIntact = variant(fNode, "ramIntact", [
    [
      [
        box(plateW, 0.3, 0.05, 0, 0.02, 0.17, plateRX),
        box(plateW, 0.05, 0.14, 0, -0.14, 0.2),
        box(0.07, 0.07, 0.3, -w * 0.28, 0, 0.04),
        box(0.07, 0.07, 0.3, w * 0.28, 0, 0.04),
        box(0.05, 0.27, 0.18, -plateW / 2, 0.01, 0.12, plateRX),
        box(0.05, 0.27, 0.18, plateW / 2, 0.01, 0.12, plateRX),
      ],
      metal,
    ],
  ]);
  // dented: the plate is charred (trim) and skewed, a bright crack runs across it, a wing is bent off
  const ramDented = variant(fNode, "ramDented", [
    [
      [
        box(plateW, 0.3, 0.05, 0.02, 0.0, 0.17, plateRX - 0.08, 0.06),
        box(plateW * 0.9, 0.05, 0.14, -0.04, -0.15, 0.19),
        box(0.07, 0.07, 0.3, -w * 0.28, 0, 0.04),
        box(0.07, 0.07, 0.3, w * 0.28, 0, 0.04),
        box(0.05, 0.27, 0.18, -plateW / 2, -0.02, 0.1, plateRX - 0.3),
      ],
      trim,
    ],
    [
      [
        box(plateW * 0.55, 0.018, 0.012, -0.12, 0.05, 0.2, plateRX - 0.08, 0.5),
        box(plateW * 0.3, 0.018, 0.012, 0.3, -0.04, 0.2, plateRX - 0.08, -0.6),
        box(0.05, 0.27, 0.18, plateW / 2, 0.01, 0.12, plateRX),
      ],
      metal,
    ],
  ]);
  const ramFlash = flashShell(fNode, "ram", plateW * 1.04, 0.36, 0.14, 0.18);

  // --- rear guard: a cage of cross bars and uprights behind the tail on two stays
  const rNode = mount(rear, "rear");
  const cageW = w * 0.9;
  const guardIntact = variant(rNode, "guardIntact", [
    [
      [
        bar("x", cageW, 0, 0.22, -0.2),
        bar("x", cageW, 0, -0.18, -0.2),
        bar("y", 0.46, -cageW / 2, 0.02, -0.2),
        bar("y", 0.46, cageW / 2, 0.02, -0.2),
        bar("y", 0.4, -cageW * 0.17, 0.02, -0.2),
        bar("y", 0.4, cageW * 0.17, 0.02, -0.2),
        box(0.06, 0.06, 0.24, -cageW * 0.4, 0.2, -0.08),
        box(0.06, 0.06, 0.24, cageW * 0.4, 0.2, -0.08),
        box(0.06, 0.06, 0.24, -cageW * 0.4, -0.16, -0.08),
        box(0.06, 0.06, 0.24, cageW * 0.4, -0.16, -0.08),
      ],
      metal,
    ],
  ]);
  // dented: bars bent and charred, a slat missing
  const guardDented = variant(rNode, "guardDented", [
    [
      [
        bar("x", cageW, 0, 0.21, -0.21, 0.1),
        bar("x", cageW * 0.8, -cageW * 0.08, -0.19, -0.19, -0.05),
        bar("y", 0.4, -cageW / 2, 0.0, -0.2, 0.15),
        bar("y", 0.4, cageW * 0.17, 0.02, -0.2, -0.1),
        box(0.06, 0.06, 0.24, -cageW * 0.4, 0.2, -0.08),
        box(0.06, 0.06, 0.24, cageW * 0.4, 0.2, -0.08),
        box(0.06, 0.06, 0.24, -cageW * 0.4, -0.16, -0.08),
        box(0.06, 0.06, 0.24, cageW * 0.4, -0.16, -0.08),
      ],
      trim,
    ],
    [[bar("y", 0.46, cageW / 2, 0.02, -0.2, 0.04)], metal],
  ]);
  const guardFlash = flashShell(rNode, "guard", cageW * 1.04, 0.52, 0.12, -0.2);

  const slots: Record<"front" | "rear", Slot> = {
    front: { intact: ramIntact, dented: ramDented, flash: ramFlash, shown: 0, flashLeft: 0 },
    rear: { intact: guardIntact, dented: guardDented, flash: guardFlash, shown: 0, flashLeft: 0 },
  };
  ramFlash.onDisposeObservable.addOnce(() => flashMat.dispose());

  const apply = (s: Slot, v: ShieldView | null, dt: number): void => {
    const want: 0 | 1 | 2 = v === null ? 0 : v.frac < DENTED_BELOW ? 2 : 1;
    if (want !== s.shown) {
      s.shown = want;
      s.intact.setEnabled(want === 1);
      s.dented.setEnabled(want === 2);
    }
    if (s.flashLeft > 0 && want === 0) s.flashLeft = 0;
    if (s.flashLeft > 0) s.flashLeft = Math.max(0, s.flashLeft - dt);
    const lit = s.flashLeft > 0;
    if (s.flash.isEnabled() !== lit) s.flash.setEnabled(lit);
  };
  const set = (f: ShieldView | null, r: ShieldView | null, dt: number): void => {
    apply(slots.front, f, dt);
    apply(slots.rear, r, dt);
    // one shared material: the brighter of the two flashes drives its alpha
    flashMat.alpha = (Math.max(slots.front.flashLeft, slots.rear.flashLeft) / SHIELD_FLASH_S) * 0.8;
  };
  const flash = (slot: "front" | "rear"): void => {
    if (slots[slot].shown !== 0) slots[slot].flashLeft = SHIELD_FLASH_S;
  };
  return { set, flash, meshes, nodes };
}
