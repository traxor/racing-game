// Visible weapon mounts of one car: the item on the roof, the one in the nose and the one on the tail, drawn with the
// detailed weapon models (weapons/models/). Browser only (the headless sim builds none).
//
// Cost: ONE mesh per mount (the gatling has three: base, yawing turret, spinning barrels) on the car's own weapon
// material. A mount mesh does not own its shape: it borrows the scene's shared Geometry of the mounted item at the
// current detail level (swapped when the item or the detail changes, never per frame), and shows as many loaded rounds
// as the item has charges by cutting the sub-mesh's index range. No mesh, material or geometry is created at run time.
import type { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { Material } from "@babylonjs/core/Materials/material";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { Scene } from "@babylonjs/core/scene";
import type { ItemId } from "../../types";
import type { WeaponPlacement } from "./profiles";
import { GATLING_BARRELS_AT, GATLING_FLASH_Z, GATLING_TURRET_AT } from "../../weapons/models/weaponModels";
import type { WeaponModelId } from "../../weapons/models/weaponModels";
import { meshOn, mountGeometry, showRounds } from "../../weapons/models/weaponMesh";
import type { GeometryPart } from "../../weapons/models/weaponMesh";

/** What a mount shows of its item. */
export interface MountItem {
  readonly id: ItemId;
  readonly charges: number;
}

export interface WeaponMounts {
  /** Shows the items of the three mounts (null or an item without a model of its own, e.g. a bumper shield: nothing). */
  set(roof: MountItem | null, front: MountItem | null, rear: MountItem | null): void;
  /** The gatling turret: yaw relative to the car (rad), barrel angle (rad), muzzle flash lit. */
  setGun(yaw: number, barrel: number): void;
  /** World position of the barrel tips and the turret's forward / right / up axes (false: no gatling mounted). Brings the matrices up to date. */
  gunMuzzle(pos: Vector3, dir: Vector3, right: Vector3, up: Vector3): boolean;
  /** Far models (a distant car, the low preset) instead of the near ones. */
  setFar(far: boolean): void;
  /** Body damage (v35): moves the three mounts from their rest places by these model-frame offsets (x y z each), so they follow the panel they stand on. Looks only. */
  setOffsets(roof: ArrayLike<number>, front: ArrayLike<number>, rear: ArrayLike<number>): void;
  readonly meshes: Mesh[];
  readonly nodes: TransformNode[];
  readonly materials: StandardMaterial[];
}

export const NO_WEAPON_MOUNTS: WeaponMounts = {
  set: (): void => {},
  setGun: (): void => {},
  gunMuzzle: (): boolean => false,
  setFar: (): void => {},
  setOffsets: (): void => {},
  meshes: [],
  nodes: [],
  materials: [],
};

/** Mesh.metadata flag shared with CarModel (a mesh too small to be worth a shadow-map draw). */
const NO_SHADOW = { noShadowCaster: true } as const;

const ROOF_IDS: readonly WeaponModelId[] = [
  "missile",
  "tailgunner",
  "darts",
  "hornet",
  "skyhammer",
  "gatling",
  "chainshot",
];
const FRONT_IDS: readonly WeaponModelId[] = ["grapple"];
const REAR_IDS: readonly WeaponModelId[] = ["mine", "spikes", "oil", "barrier", "smoke", "flares", "boost"];
export const MOUNTED_MODEL_IDS: readonly WeaponModelId[] = [...ROOF_IDS, ...FRONT_IDS, ...REAR_IDS];

/** One borrowed-geometry mesh. */
class Piece {
  readonly mesh: Mesh;
  private part: GeometryPart | null = null;
  private rounds = -1;
  constructor(scene: Scene, name: string, parent: TransformNode, material: Material, first: GeometryPart) {
    this.mesh = meshOn(scene, name, first, material as never);
    this.mesh.parent = parent;
    this.mesh.metadata = NO_SHADOW;
    this.mesh.setEnabled(false); // the mesh itself is toggled (a parent node's flag would hide it from the probe's warm-up)
    this.part = first;
  }
  /** Borrows `part` (or keeps it) and shows `rounds` of it (-1: whole). */
  use(part: GeometryPart, rounds: number): void {
    if (part !== this.part) {
      part.geometry.applyToMesh(this.mesh);
      this.part = part;
      this.rounds = -2; // the sub-mesh is new: the cut must be applied again
    }
    if (rounds !== this.rounds) {
      this.rounds = rounds;
      showRounds(this.mesh, part, rounds < 0 ? part.roundEnd.length - 1 : rounds);
    }
  }
}

interface Slot {
  readonly root: TransformNode;
  readonly pieces: Record<"root" | "turret" | "barrels", Piece | null>;
  id: WeaponModelId | null;
  rounds: number;
  far: boolean;
}

export function buildWeaponMounts(
  scene: Scene,
  name: string,
  parent: TransformNode,
  at: WeaponPlacement,
  material: Material,
  far: boolean,
): WeaponMounts {
  const meshes: Mesh[] = [];
  const nodes: TransformNode[] = [];
  const first = (id: WeaponModelId, i = 0): GeometryPart => mountGeometry(scene, id, "near").parts[i]!;
  const node = (n: string, p: TransformNode, x: number, y: number, z: number): TransformNode => {
    const t = new TransformNode(`${name}_${n}`, scene);
    t.parent = p;
    t.position.set(x, y, z);
    nodes.push(t);
    return t;
  };
  const piece = (n: string, p: TransformNode, g: GeometryPart): Piece => {
    const pc = new Piece(scene, `${name}_${n}`, p, material, g);
    meshes.push(pc.mesh);
    return pc;
  };

  const roofRoot = node("roofMount", parent, at.roof.x, at.roof.y, at.roof.z);
  const turretNode = node("gatTurret", roofRoot, GATLING_TURRET_AT[0], GATLING_TURRET_AT[1], GATLING_TURRET_AT[2]);
  const barrelsNode = node(
    "gatBarrels",
    turretNode,
    GATLING_BARRELS_AT[0],
    GATLING_BARRELS_AT[1],
    GATLING_BARRELS_AT[2],
  );
  const roof: Slot = {
    root: roofRoot,
    pieces: {
      root: piece("roofW", roofRoot, first("missile")),
      turret: piece("turretW", turretNode, first("gatling", 1)),
      barrels: piece("barrelsW", barrelsNode, first("gatling", 2)),
    },
    id: null,
    rounds: -1,
    far: false,
  };
  const frontRoot = node("frontMount", parent, at.front.x, at.front.y, at.front.z);
  frontRoot.rotation.x = at.front.pitch;
  const front: Slot = {
    root: frontRoot,
    pieces: { root: piece("frontW", frontRoot, first("grapple")), turret: null, barrels: null },
    id: null,
    rounds: -1,
    far: false,
  };
  const rearRoot = node("rearMount", parent, at.rear.x, at.rear.y, at.rear.z);
  rearRoot.rotation.x = at.rear.pitch;
  const rear: Slot = {
    root: rearRoot,
    pieces: { root: piece("rearW", rearRoot, first("mine")), turret: null, barrels: null },
    id: null,
    rounds: -1,
    far: false,
  };

  // the gatling's muzzle flash is drawn by GunFx (soft HDR sprites at gunMuzzle): no mesh or material here

  const apply = (slot: Slot, item: MountItem | null, ids: readonly WeaponModelId[]): void => {
    const id = item && (ids as readonly string[]).includes(item.id) ? (item.id as WeaponModelId) : null;
    if (id === null) {
      if (slot.id !== null) {
        slot.id = null;
        for (const pc of Object.values(slot.pieces)) pc?.mesh.setEnabled(false);
      }
      return;
    }
    const entry = mountGeometry(scene, id, far ? "far" : "near");
    const rounds = entry.model.rounds > 0 ? Math.min(entry.model.rounds, Math.max(1, item!.charges)) : -1;
    if (slot.id === id && slot.rounds === rounds && slot.far === far) return;
    slot.id = id;
    slot.rounds = rounds;
    slot.far = far;
    for (const pc of Object.values(slot.pieces)) pc?.mesh.setEnabled(false);
    const parts = entry.parts;
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i]!;
      const pc = slot.pieces[p.node];
      pc?.use(p, p.node === "root" ? rounds : -1);
      pc?.mesh.setEnabled(true);
    }
  };

  const set = (r: MountItem | null, f: MountItem | null, b: MountItem | null): void => {
    apply(roof, r, ROOF_IDS);
    apply(front, f, FRONT_IDS);
    apply(rear, b, REAR_IDS);
  };
  const setGun = (yaw: number, barrel: number): void => {
    turretNode.rotation.y = yaw;
    barrelsNode.rotation.z = barrel;
  };
  // the turret's ancestors from the top: their world matrices are brought up to date for the muzzle (the render has not run yet)
  const chain: TransformNode[] = [];
  for (let n: TransformNode | null = turretNode; n; n = n.parent as TransformNode | null) chain.unshift(n);
  const gunMuzzle = (pos: Vector3, dir: Vector3, right: Vector3, up: Vector3): boolean => {
    if (roof.id !== "gatling") return false;
    for (let i = 0; i < chain.length; i++) chain[i]!.computeWorldMatrix(true);
    const m = turretNode.getWorldMatrix().m;
    Vector3.TransformCoordinatesFromFloatsToRef(
      0,
      GATLING_BARRELS_AT[1],
      GATLING_FLASH_Z,
      turretNode.getWorldMatrix(),
      pos,
    );
    right.set(m[0]!, m[1]!, m[2]!).normalize();
    up.set(m[4]!, m[5]!, m[6]!).normalize();
    dir.set(m[8]!, m[9]!, m[10]!).normalize();
    return true;
  };
  const setFar = (v: boolean): void => {
    if (v === far) return;
    far = v;
  };
  const rest = [roofRoot, frontRoot, rearRoot].map((n) => n.position.clone());
  const setOffsets = (r: ArrayLike<number>, f: ArrayLike<number>, b: ArrayLike<number>): void => {
    [roofRoot, frontRoot, rearRoot].forEach((n, i) => {
      const o = i === 0 ? r : i === 1 ? f : b;
      n.position.set(rest[i]!.x + o[0]!, rest[i]!.y + o[1]!, rest[i]!.z + o[2]!);
    });
  };
  return { set, setGun, setFar, setOffsets, gunMuzzle, meshes, nodes, materials: [] };
}

/** Every model and detail level the mounts can show: warm-up builds them all (one per task) so a race builds none. */
export const WEAPON_PREFILL: readonly (readonly [WeaponModelId, "near" | "far"])[] = MOUNTED_MODEL_IDS.flatMap((id) => [
  [id, "near"] as const,
  [id, "far"] as const,
]);

export function prefillWeaponModel(scene: Scene, id: WeaponModelId, detail: "near" | "far"): void {
  mountGeometry(scene, id, detail);
}
