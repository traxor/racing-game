// Missile look shared by the simulated HomingMissile and the replica's visual-only MissileVisual.
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { Scene } from "@babylonjs/core/scene";
import type { Particles } from "../effects/Particles";
import { TUNING } from "../config/tuning";
import { addFlightCable, removeFlightCable } from "../effects/TetherFx";
import type { FlightCable } from "../effects/TetherFx";
import { boosterFlightOf } from "./boosterFlight";
import { meshOn, projectileGeometry, sceneWeaponMaterial } from "./models/weaponMesh";
import type { ProjectileModelKind } from "./models/weaponModels";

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
  // v27: the chain is light steel (it reads against asphalt and at night); the Grapple is a harpoon (built at full size, dull
  // metal, no flame and no smoke: trail 0, the glow only tints the night-light flash of the launch)
  chainshot: { scale: 1, glow: [0.6, 0.6, 0.65], body: [0.62, 0.64, 0.68], trail: 0 },
  grapple: { scale: 1, glow: [0.05, 0.05, 0.06], body: [0.3, 0.31, 0.33], trail: 0 },
  // v26 Skyhammer: a big top-attack missile (ogive nose, tail fins, canards, warning bands: buildSkyhammerMeshes) and a thick,
  // long smoke column (a trail scale >= 2 is the heavy variant: Particles.trailKind)
  skyhammer: { scale: 1.5, glow: [1.0, 0.4, 0.12], body: [0.3, 0.32, 0.34], trail: 2.2 },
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
  /** The scene's shared vertex-coloured weapon material (colours are baked into the model of each kind). */
  body: StandardMaterial;
  glow: StandardMaterial;
  /** Chain shot only: the unlit, mostly transparent spin blur disc. */
  blur: StandardMaterial | null;
  free: MissileMeshes[];
}

/** Chain shot (v27): the spin blur disc's opacity (the weights and links are the weapon model). */
const CHAIN_BLUR_ALPHA = 0.12;
const CHAIN_PUFF_TINT: [number, number, number] = [0.55, 0.5, 0.45];

/** Per scene and kind: the shared materials and the parked visuals. Nothing is built or disposed during a race once a visual
 *  of the kind exists (warm-up fills it, see prefillMissilePool); everything goes with the scene. */
const POOLS = new WeakMap<Scene, Map<ProjectileKind, KindPool>>();

/** How many visuals of each kind warm-up builds ahead. */
const PREFILL: Record<ProjectileKind, number> = {
  // the worst case with 8 racers: every one fires at once (hornet 6 per swarm, darts 3, chain / grapple 2 per car)
  missile: 12,
  tailgunner: 8,
  hornet: 48,
  dart: 24,
  chainshot: 16,
  grapple: 16,
  skyhammer: 4,
};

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
    const body = sceneWeaponMaterial(scene, "projectile");
    const glow = new StandardMaterial("missileGlow", scene);
    glow.diffuseColor = Color3.Black();
    glow.emissiveColor = new Color3(...look.glow);
    let blur: StandardMaterial | null = null;
    if (kind === "chainshot") {
      // the sweep disc: unlit, a few % alpha (no lights = no extra varyings)
      blur = new StandardMaterial("chainBlur", scene);
      blur.disableLighting = true;
      blur.diffuseColor = Color3.Black();
      blur.specularColor = Color3.Black();
      blur.emissiveColor = new Color3(0.75, 0.72, 0.66);
      blur.alpha = CHAIN_BLUR_ALPHA;
      blur.backFaceCulling = false;
      blur.disableDepthWrite = true;
    }
    pool = { body, glow, blur, free: [] };
    pools.set(kind, pool);
  }
  return pool;
}

/** Builds the missile meshes under a fresh TransformNode (not yet positioned), sized for `kind`: the shared weapon model of the
 *  kind (one mesh on the scene's geometry) plus the glowing nozzle. */
function buildMissileMeshes(scene: Scene, kind: ProjectileKind, pool: KindPool): MissileMeshes {
  const look = PROJECTILE_LOOKS[kind];
  const node = new TransformNode("missile", scene);
  node.scaling.setAll(look.scale);
  if (kind === "chainshot") return buildChainMeshes(scene, node, pool);
  const body = meshOn(scene, `${kind}Model`, projectileGeometry(scene, kind as ProjectileModelKind), pool.body);
  let exhaust: Mesh;
  if (kind === "grapple") {
    // an invisible anchor (the contract: a replica starts its trail there, and trail 0 means none)
    exhaust = MeshBuilder.CreateBox("harpoonAnchor", { size: 0.02 }, scene);
    exhaust.position.z = -0.62;
    exhaust.material = pool.glow;
    exhaust.isVisible = false;
  } else {
    const sky = kind === "skyhammer";
    exhaust = MeshBuilder.CreateCylinder(
      "missileExhaust",
      sky
        ? { height: 0.22, diameterTop: 0.15, diameterBottom: 0.27, tessellation: 12 }
        : { height: 0.25, diameterTop: 0.1, diameterBottom: 0.24, tessellation: 10 },
      scene,
    );
    exhaust.rotation.x = -Math.PI / 2; // the wide end faces forward, the narrow one points out of the back
    exhaust.position.z = sky ? -1.36 : -0.85;
    exhaust.material = pool.glow;
  }
  const meshes = [body, exhaust];
  for (const m of meshes) {
    m.parent = node;
    m.isPickable = false;
  }
  return { node, meshes, exhaust, kind, quat: new Quaternion() };
}

/** Chain shot: two iron weights `span` apart on the node's x axis joined by a chain of links (one mesh), all under a spinner node (flat spin). */
function buildChainMeshes(scene: Scene, node: TransformNode, pool: KindPool): MissileMeshes {
  const spinner = new TransformNode("chainSpinner", scene);
  spinner.parent = node;
  const model = meshOn(scene, "chainModel", projectileGeometry(scene, "chainshot"), pool.body);
  model.parent = spinner;
  model.isPickable = false;
  const meshes: Mesh[] = [model];
  if (pool.blur) {
    // the swept width: a flat disc the diameter of the span, spinning with the weights
    const span = TUNING.weapons.chainshot.spanM;
    const disc = MeshBuilder.CreateDisc("chainBlur", { radius: span / 2, tessellation: 32 }, scene);
    disc.rotation.x = Math.PI / 2;
    disc.parent = spinner;
    disc.material = pool.blur;
    disc.isPickable = false;
    disc.alphaIndex = 1;
    meshes.push(disc);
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
  setBooster(m, false);
  n.setEnabled(true);
  return m;
}

/** The nozzle glow of a lit booster (longer and wider) or of the plain motor. Scaling only: nothing is built. Both scales
 *  are non-uniform (1 % longer for the plain motor), so the warm-up's shader variant (NONUNIFORMSCALING) serves both: with
 *  (1, 1, 1) the first lit booster of a race compiled its own, a frame of up to 120 ms. */
export function setBooster(m: MissileMeshes, on: boolean): void {
  if (on) m.exhaust.scaling.set(1.4, 2.4, 1.4);
  else m.exhaust.scaling.set(1, 1.01, 1);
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
  private trail: { stop(): void; boost(): void } | null;
  /** When the booster lights (performance.now ms, from its creation); 0 = no booster, or lit already. */
  private boostAtMs = 0;
  /** Until the trail has started (first pose). */
  private particles: Particles | null;
  private disposed = false;
  private readonly tmpAt = new Vector3();
  /** A Grapple bolt replica: the launcher's racer index (NetProjectile.o), set by the session; the flight cable draws once it is known. */
  private flight: FlightCable | null = null;
  setOwner(owner: number): void {
    if (this.kind !== "grapple" || owner < 0) return;
    if (!this.flight) {
      this.flight = { node: this.parts.node, owner };
      addFlightCable(this.flight);
    } else this.flight.owner = owner;
  }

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
    const flight = boosterFlightOf(kind);
    if (flight) this.boostAtMs = performance.now() + flight.boost.delayS * 1000;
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
    if (this.parts.spinner)
      this.parts.spinner.rotation.y = (performance.now() / 1000) * TUNING.weapons.chainshot.spinRate;
    if (this.boostAtMs > 0 && performance.now() >= this.boostAtMs) {
      this.boostAtMs = 0;
      setBooster(this.parts, true);
      this.trail?.boost();
    }
    if (this.particles) {
      const look = projectileLook(this.kind);
      if (look.trail > 0) this.trail = this.particles.missileTrail(this.parts.exhaust, look.trail);
      // a Chain shot leaves the launcher in a short dust puff (once per visual: replicas and the predicted own launch)
      if (this.kind === "chainshot") this.particles.deployPuff(this.tmpAt.set(p[0], p[1] - 0.3, p[2]), CHAIN_PUFF_TINT);
      this.particles = null;
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.flight) removeFlightCable(this.flight);
    this.flight = null;
    this.trail?.stop();
    this.trail = null;
    this.particles = null;
    releaseMissileMeshes(this.scene, this.parts);
  }
}
