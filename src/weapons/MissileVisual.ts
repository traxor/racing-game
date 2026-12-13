// Missile look shared by the simulated HomingMissile and the replica's visual-only MissileVisual.
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { Quaternion } from "@babylonjs/core/Maths/math.vector";
import type { Scene } from "@babylonjs/core/scene";
import type { Particles } from "../effects/Particles";
import { TUNING } from "../config/tuning";

/** Projectile kinds that have a look (NetProjectile.k): the Seeker, the Tail-gunner's missile, a Hornet micro-missile, a Dart, a Chain shot (two weights on a chain), a Grapple bolt. */
export type ProjectileKind = "missile" | "tailgunner" | "hornet" | "dart" | "chainshot" | "grapple" | "skyhammer";

/** Look per kind: size relative to the Seeker, nozzle glow, body tint, and the trail size passed to Particles.missileTrail. */
export const PROJECTILE_LOOKS: Record<
  ProjectileKind,
  { scale: number; glow: [number, number, number]; body: [number, number, number]; trail: number }
> = {
  missile: { scale: 1, glow: [1.0, 0.55, 0.15], body: [0.12, 0.12, 0.14], trail: 1 },
  tailgunner: { scale: 0.9, glow: [0.35, 0.8, 1.0], body: [0.1, 0.13, 0.16], trail: 0.8 },
  hornet: { scale: 0.4, glow: [1.0, 0.8, 0.2], body: [0.2, 0.17, 0.05], trail: 0.3 },
  dart: { scale: 0.55, glow: [1.0, 0.9, 0.6], body: [0.16, 0.16, 0.18], trail: 0.35 },
  chainshot: { scale: 1, glow: [0.6, 0.6, 0.65], body: [0.07, 0.07, 0.08], trail: 0 },
  grapple: { scale: 0.5, glow: [0.45, 1.0, 0.65], body: [0.22, 0.24, 0.22], trail: 0.25 },
  skyhammer: { scale: 2.2, glow: [1.0, 0.35, 0.1], body: [0.14, 0.14, 0.16], trail: 2.2 }, // v26 placeholder: the Seeker's meshes scaled up (WP2 restyles it)
};

/** The look for a wire kind string (unknown kinds look like the Seeker). */
export function projectileLook(kind: string): (typeof PROJECTILE_LOOKS)[ProjectileKind] {
  return PROJECTILE_LOOKS[kind as ProjectileKind] ?? PROJECTILE_LOOKS.missile;
}

export interface MissileMeshes {
  node: TransformNode;
  meshes: Mesh[];
  /** The glowing nozzle: the particle trail attaches here. */
  exhaust: Mesh;
  /** Chain shot only: the child node holding the weights and the chain, which the flight spins about the vertical. */
  spinner?: TransformNode;
  /** Pool bookkeeping (see acquireMissileMeshes). */
  readonly kind: ProjectileKind;
  readonly quat: Quaternion;
}

interface KindPool {
  body: StandardMaterial;
  glow: StandardMaterial;
  free: MissileMeshes[];
}

/** Per scene and kind: the shared materials and the parked visuals. Nothing is built or disposed during a race once a visual
 *  of the kind exists (warm-up fills it, see prefillMissilePool); everything goes with the scene. */
const POOLS = new WeakMap<Scene, Map<ProjectileKind, KindPool>>();

/** How many visuals of each kind warm-up builds ahead. */
const PREFILL: Record<ProjectileKind, number> = { missile: 4, tailgunner: 2, hornet: 8, dart: 6, chainshot: 6, grapple: 6, skyhammer: 2 };

function normKind(kind: string): ProjectileKind {
  return kind in PROJECTILE_LOOKS ? (kind as ProjectileKind) : "missile";
}

function kindPool(scene: Scene, kind: ProjectileKind): KindPool {
  let pools = POOLS.get(scene);
  if (!pools) {
    pools = new Map();
    POOLS.set(scene, pools);
    scene.onDisposeObservable.addOnce(() => POOLS.delete(scene));
  }
  let pool = pools.get(kind);
  if (!pool) {
    const look = PROJECTILE_LOOKS[kind];
    const body = new StandardMaterial("missileBody", scene);
    body.diffuseColor = new Color3(...look.body);
    body.specularColor = new Color3(0.4, 0.4, 0.4);
    const glow = new StandardMaterial("missileGlow", scene);
    glow.diffuseColor = Color3.Black();
    glow.emissiveColor = new Color3(...look.glow);
    pool = { body, glow, free: [] };
    pools.set(kind, pool);
  }
  return pool;
}

/** Builds the missile meshes under a fresh TransformNode (not yet positioned), sized for `kind`, with the kind's shared materials. */
function buildMissileMeshes(scene: Scene, kind: ProjectileKind, pool: KindPool): MissileMeshes {
  const look = PROJECTILE_LOOKS[kind];
  const node = new TransformNode("missile", scene);
  node.scaling.setAll(look.scale);
  if (kind === "chainshot") return buildChainMeshes(scene, node, pool);
  const tube = MeshBuilder.CreateCylinder("missileTube", { height: 1.5, diameter: 0.28, tessellation: 12 }, scene);
  tube.rotation.x = Math.PI / 2;
  tube.material = pool.body;
  const nose = MeshBuilder.CreateCylinder(
    "missileNose",
    { height: 0.5, diameterTop: 0, diameterBottom: 0.28, tessellation: 12 },
    scene,
  );
  nose.rotation.x = Math.PI / 2;
  nose.position.z = 1.0;
  nose.material = pool.body;
  const exhaust = MeshBuilder.CreateCylinder(
    "missileExhaust",
    { height: 0.25, diameterTop: 0.1, diameterBottom: 0.24, tessellation: 10 },
    scene,
  );
  exhaust.rotation.x = -Math.PI / 2;
  exhaust.position.z = -0.85;
  exhaust.material = pool.glow;
  const meshes = [tube, nose, exhaust];
  for (const m of meshes) {
    m.parent = node;
    m.isPickable = false;
  }
  return { node, meshes, exhaust, kind, quat: new Quaternion() };
}

/** Chain shot: two dark iron weights `span` apart on the node's x axis joined by a chain of links, all under a spinner node (flat spin). */
function buildChainMeshes(scene: Scene, node: TransformNode, pool: KindPool): MissileMeshes {
  const span = TUNING.weapons.chainshot.spanM;
  const spinner = new TransformNode("chainSpinner", scene);
  spinner.parent = node;
  const meshes: Mesh[] = [];
  const add = (m: Mesh, x: number): Mesh => {
    m.parent = spinner;
    m.position.x = x;
    m.material = pool.body;
    m.isPickable = false;
    meshes.push(m);
    return m;
  };
  for (const sx of [-1, 1])
    add(MeshBuilder.CreateSphere("chainWeight", { diameter: 0.34, segments: 8 }, scene), sx * span * 0.5);
  // links: short boxes along the chain, every other one turned a quarter so the chain reads as links
  const links = 7;
  const pitch = span / (links + 1);
  for (let i = 1; i <= links; i++) {
    const l = add(
      MeshBuilder.CreateBox("chainLink", { width: pitch * 0.9, height: 0.07, depth: 0.07 }, scene),
      -span / 2 + pitch * i,
    );
    l.rotation.x = i % 2 === 0 ? Math.PI / 2 : 0;
  }
  const hub = MeshBuilder.CreateBox("chainHub", { size: 0.05 }, scene); // the trail anchor of a replica (replicas start missileTrail on `exhaust`)
  hub.parent = spinner;
  hub.material = pool.glow;
  hub.isPickable = false;
  meshes.push(hub);
  return { node, meshes, exhaust: hub, spinner, kind: "chainshot", quat: new Quaternion() };
}

/**
 * A missile visual of `kind` (unknown kinds look like the Seeker): a parked one from the scene's pool, or a new one.
 * Enabled, with its rotation reset: `quaternion` true for visuals posed by a quaternion (replicas), false for the
 * sim's yaw / pitch posing. Give it back with releaseMissileMeshes.
 */
export function acquireMissileMeshes(scene: Scene, kind: string = "missile", quaternion = false): MissileMeshes {
  const k = normKind(kind);
  const pool = kindPool(scene, k);
  const m = pool.free.pop() ?? buildMissileMeshes(scene, k, pool);
  const n = m.node;
  if (quaternion) {
    m.quat.set(0, 0, 0, 1);
    n.rotationQuaternion = m.quat;
  } else {
    n.rotationQuaternion = null;
  }
  n.rotation.set(0, 0, 0);
  n.setEnabled(true);
  return m;
}

/** Parks a visual in its scene's pool (disabled). */
export function releaseMissileMeshes(scene: Scene, m: MissileMeshes): void {
  m.node.setEnabled(false);
  kindPool(scene, m.kind).free.push(m);
}

/** Warm-up: builds the parked visuals (and the shared materials) of every kind ahead, so launches during a race build nothing. */
export function prefillMissilePool(scene: Scene): void {
  for (const kind of Object.keys(PREFILL) as ProjectileKind[]) {
    const pool = kindPool(scene, kind);
    while (pool.free.length < PREFILL[kind]) {
      const m = buildMissileMeshes(scene, kind, pool);
      m.node.setEnabled(false);
      pool.free.push(m);
    }
  }
}

/** A missile shown from snapshot poses only (no flight, no hits). */
export class MissileVisual {
  private readonly parts: MissileMeshes;
  private readonly scene: Scene;
  private trail: { stop(): void } | null;
  /** Until the trail has started (first pose). */
  private particles: Particles | null;
  private disposed = false;

  /** Where it was last shown (the incoming-missile warning reads it) and whom it homes on (racer index, -1 = nobody). */
  readonly position = { x: 0, y: 0, z: 0 };
  target = -1;
  /** A Skyhammer replica (v26, protocol v11): where it falls (NetProjectile.a; the sim's SkyMissile.aimPoint), null for other kinds / until known;
   *  `phase` is derived from the snapshot motion (RaceSession.updateReplica). */
  aimPoint: { x: number; y: number; z: number } | null = null;
  phase: "climb" | "cruise" | "dive" = "climb";
  /** Projectile kind (NetProjectile.k), for the night glow. */
  readonly kind: string;

  constructor(scene: Scene, particles: Particles | null, kind: string = "missile") {
    this.kind = kind;
    this.scene = scene;
    this.parts = acquireMissileMeshes(scene, kind, true);
    this.particles = particles;
    this.trail = null; // started by the first setPose: the trail reads the nozzle's world position, which a pooled visual only has once posed
  }

  setPose(p: readonly [number, number, number], q: readonly [number, number, number, number]): void {
    const n = this.parts.node;
    this.position.x = p[0];
    this.position.y = p[1];
    this.position.z = p[2];
    n.position.set(p[0], p[1], p[2]);
    n.rotationQuaternion!.set(q[0], q[1], q[2], q[3]);
    // a Chain shot spins flat about the vertical (the sim spins it with its age; a replica by the clock)
    if (this.parts.spinner) this.parts.spinner.rotation.y = (performance.now() / 1000) * TUNING.weapons.chainshot.spinRate;
    if (this.particles) {
      this.trail = this.particles.missileTrail(this.parts.exhaust, projectileLook(this.kind).trail);
      this.particles = null;
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.trail?.stop();
    this.trail = null;
    this.particles = null;
    releaseMissileMeshes(this.scene, this.parts);
  }
}
