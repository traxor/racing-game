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
import { merge } from "../vehicle/carBody/geom";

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
  body: StandardMaterial;
  glow: StandardMaterial;
  /** Skyhammer only: the red-orange warning bands. */
  accent: StandardMaterial | null;
  /** Chain shot only: the unlit, mostly transparent spin blur disc. */
  blur: StandardMaterial | null;
  free: MissileMeshes[];
}

/** Chain shot (v27): weight diameter, link thickness and the spin blur disc's opacity. */
const CHAIN_WEIGHT_D = 0.45;
const CHAIN_LINK_T = 0.1;
const CHAIN_BLUR_ALPHA = 0.12;
const CHAIN_PUFF_TINT: [number, number, number] = [0.55, 0.5, 0.45];

/** Per scene and kind: the shared materials and the parked visuals. Nothing is built or disposed during a race once a visual
 *  of the kind exists (warm-up fills it, see prefillMissilePool); everything goes with the scene. */
const POOLS = new WeakMap<Scene, Map<ProjectileKind, KindPool>>();

/** How many visuals of each kind warm-up builds ahead. */
const PREFILL: Record<ProjectileKind, number> = {
  missile: 4,
  tailgunner: 2,
  hornet: 8,
  dart: 6,
  chainshot: 6,
  grapple: 6,
  skyhammer: 2,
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
    const body = new StandardMaterial("missileBody", scene);
    body.diffuseColor = new Color3(...look.body);
    body.specularColor = new Color3(0.4, 0.4, 0.4);
    const glow = new StandardMaterial("missileGlow", scene);
    glow.diffuseColor = Color3.Black();
    glow.emissiveColor = new Color3(...look.glow);
    let accent: StandardMaterial | null = null;
    if (kind === "skyhammer") {
      accent = new StandardMaterial("missileBand", scene);
      accent.diffuseColor = new Color3(0.85, 0.16, 0.08);
      accent.emissiveColor = new Color3(0.18, 0.03, 0.01);
      accent.specularColor = new Color3(0.3, 0.3, 0.3);
    }
    let blur: StandardMaterial | null = null;
    if (kind === "chainshot") {
      // faint warm rim so the steel reads in the dark, and the sweep disc: unlit, a few % alpha (no lights = no extra varyings)
      body.emissiveColor = new Color3(0.13, 0.08, 0.04);
      body.specularColor = new Color3(0.7, 0.7, 0.7);
      blur = new StandardMaterial("chainBlur", scene);
      blur.disableLighting = true;
      blur.diffuseColor = Color3.Black();
      blur.specularColor = Color3.Black();
      blur.emissiveColor = new Color3(0.75, 0.72, 0.66);
      blur.alpha = CHAIN_BLUR_ALPHA;
      blur.backFaceCulling = false;
      blur.disableDepthWrite = true;
    }
    if (kind === "grapple") {
      body.specularColor = new Color3(0.25, 0.25, 0.26); // dull metal
    }
    pool = { body, glow, accent, blur, free: [] };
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
  if (kind === "skyhammer") return buildSkyhammerMeshes(scene, node, pool);
  if (kind === "grapple") return buildGrappleMeshes(scene, node, pool);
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

/**
 * Skyhammer (v26): a long top-attack missile along the node's z axis (about 3.3 m at the node scale 1.5): a body with a
 * boat-tail, an ogive nose, four tail fins, two pairs of canards, red-orange warning bands and a glowing nozzle. Three
 * meshes: the grey body and fins, the bands, the nozzle (`exhaust`, where the smoke column attaches).
 */
function buildSkyhammerMeshes(scene: Scene, node: TransformNode, pool: KindPool): MissileMeshes {
  const cyl = (h: number, dTop: number, dBottom: number, z: number): Mesh => {
    const m = MeshBuilder.CreateCylinder(
      "skyPart",
      { height: h, diameterTop: dTop, diameterBottom: dBottom, tessellation: 16 },
      scene,
    );
    m.rotation.x = Math.PI / 2; // the cylinder's +y (top) points along +z
    m.position.z = z;
    return m;
  };
  const fin = (w: number, h: number, d: number, z: number, roll: number): Mesh => {
    const m = MeshBuilder.CreateBox("skyFin", { width: w, height: h, depth: d }, scene);
    m.position.z = z;
    m.rotation.z = roll;
    return m;
  };
  const body = merge("skyBody", [
    cyl(2.0, 0.3, 0.3, -0.05), // z -1.05 .. 0.95
    cyl(0.8, 0.02, 0.3, 1.35), // the ogive nose, 0.95 .. 1.75
    cyl(0.25, 0.3, 0.23, -1.175), // the boat-tail
    fin(0.03, 0.78, 0.55, -0.85, 0), // tail fins: two crossed plates = four fins
    fin(0.03, 0.78, 0.55, -0.85, Math.PI / 2),
    fin(0.025, 0.5, 0.24, 0.62, Math.PI / 4), // canards
    fin(0.025, 0.5, 0.24, 0.62, -Math.PI / 4),
  ])!;
  body.material = pool.body;
  const bands = merge("skyBands", [
    cyl(0.2, 0.312, 0.312, 0.32),
    cyl(0.07, 0.312, 0.312, -0.5),
    cyl(0.07, 0.312, 0.312, -0.65),
  ])!;
  bands.material = pool.accent ?? pool.body;
  const exhaust = MeshBuilder.CreateCylinder(
    "missileExhaust",
    { height: 0.22, diameterTop: 0.15, diameterBottom: 0.27, tessellation: 12 },
    scene,
  );
  exhaust.rotation.x = -Math.PI / 2; // the wide end faces forward, the narrow one points out of the back
  exhaust.position.z = -1.36;
  exhaust.material = pool.glow;
  const meshes = [body, bands, exhaust];
  for (const m of meshes) {
    m.parent = node;
    m.isPickable = false;
  }
  return { node, meshes, exhaust, kind: "skyhammer", quat: new Quaternion() };
}

/**
 * Grapple harpoon (v27) along the node's z axis (about 1.2 m): a thin steel shaft, a barbed arrow head (a cone and four barbs
 * swept back) and a small ring at the tail where the cable attaches. Dull metal, nothing glows. `exhaust` is an invisible
 * anchor (the contract: a replica starts its trail there, and trail 0 means none).
 */
function buildGrappleMeshes(scene: Scene, node: TransformNode, pool: KindPool): MissileMeshes {
  const shaft = MeshBuilder.CreateCylinder("harpoonShaft", { height: 1.0, diameter: 0.05, tessellation: 8 }, scene);
  shaft.rotation.x = Math.PI / 2;
  shaft.position.z = -0.05;
  const head = MeshBuilder.CreateCylinder(
    "harpoonHead",
    { height: 0.3, diameterTop: 0, diameterBottom: 0.13, tessellation: 8 },
    scene,
  );
  head.rotation.x = Math.PI / 2;
  head.position.z = 0.62;
  const parts: Mesh[] = [shaft, head];
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2 + Math.PI / 4;
    const barb = MeshBuilder.CreateBox("harpoonBarb", { width: 0.02, height: 0.02, depth: 0.2 }, scene);
    // from the base of the head, swept back and out
    barb.position.set(Math.cos(a) * 0.09, Math.sin(a) * 0.09, 0.5);
    // swept back and out: the back end leans away from the shaft
    barb.rotationQuaternion = Quaternion.RotationAxis(new Vector3(-Math.sin(a), Math.cos(a), 0), -0.45);
    parts.push(barb);
  }
  const ring = MeshBuilder.CreateTorus("harpoonRing", { diameter: 0.16, thickness: 0.025, tessellation: 14 }, scene);
  ring.rotation.z = Math.PI / 2; // the ring's plane faces sideways
  ring.position.z = -0.6;
  parts.push(ring);
  const body = merge("harpoon", parts)!;
  body.material = pool.body;
  const anchor = MeshBuilder.CreateBox("harpoonAnchor", { size: 0.02 }, scene);
  anchor.position.z = -0.62;
  anchor.material = pool.glow;
  anchor.isVisible = false;
  const meshes = [body, anchor];
  for (const m of meshes) {
    m.parent = node;
    m.isPickable = false;
  }
  return { node, meshes, exhaust: anchor, kind: "grapple", quat: new Quaternion() };
}

/** Chain shot: two iron weights `span` apart on the node's x axis joined by a chain of links, all under a spinner node (flat spin). */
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
    add(MeshBuilder.CreateSphere("chainWeight", { diameter: CHAIN_WEIGHT_D, segments: 10 }, scene), sx * span * 0.5);
  // links: short boxes along the chain, every other one turned a quarter so the chain reads as links
  const links = 7;
  const pitch = span / (links + 1);
  for (let i = 1; i <= links; i++) {
    const l = add(
      MeshBuilder.CreateBox("chainLink", { width: pitch * 0.9, height: CHAIN_LINK_T, depth: CHAIN_LINK_T }, scene),
      -span / 2 + pitch * i,
    );
    l.rotation.x = i % 2 === 0 ? Math.PI / 2 : 0;
  }
  if (pool.blur) {
    // the swept width: a flat disc the diameter of the span, spinning with the weights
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
