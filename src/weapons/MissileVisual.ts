// Missile look shared by the simulated HomingMissile and the replica's visual-only MissileVisual.
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { Quaternion } from "@babylonjs/core/Maths/math.vector";
import type { Scene } from "@babylonjs/core/scene";
import type { Particles } from "../effects/Particles";

/** Projectile kinds that have a look (NetProjectile.k): the Seeker, the Tail-gunner's missile, a Hornet micro-missile, a Dart. */
export type ProjectileKind = "missile" | "tailgunner" | "hornet" | "dart";

/** Look per kind: size relative to the Seeker, nozzle glow, body tint, and the trail size passed to Particles.missileTrail. */
export const PROJECTILE_LOOKS: Record<ProjectileKind, { scale: number; glow: [number, number, number]; body: [number, number, number]; trail: number }> = {
  missile: { scale: 1, glow: [1.0, 0.55, 0.15], body: [0.12, 0.12, 0.14], trail: 1 },
  tailgunner: { scale: 0.9, glow: [0.35, 0.8, 1.0], body: [0.1, 0.13, 0.16], trail: 0.8 },
  hornet: { scale: 0.4, glow: [1.0, 0.8, 0.2], body: [0.2, 0.17, 0.05], trail: 0.3 },
  dart: { scale: 0.55, glow: [1.0, 0.9, 0.6], body: [0.16, 0.16, 0.18], trail: 0.35 },
};

/** The look for a wire kind string (unknown kinds look like the Seeker). */
export function projectileLook(kind: string): (typeof PROJECTILE_LOOKS)[ProjectileKind] {
  return PROJECTILE_LOOKS[kind as ProjectileKind] ?? PROJECTILE_LOOKS.missile;
}

export interface MissileMeshes {
  node: TransformNode;
  meshes: Mesh[];
  mats: StandardMaterial[];
  /** The glowing nozzle: the particle trail attaches here. */
  exhaust: Mesh;
}

/** Builds the missile meshes under a fresh TransformNode (not yet positioned), sized and tinted for `kind`. */
export function buildMissileMeshes(scene: Scene, kind: string = "missile"): MissileMeshes {
  const look = projectileLook(kind);
  const node = new TransformNode("missile", scene);
  node.scaling.setAll(look.scale);
  const body = new StandardMaterial("missileBody", scene);
  body.diffuseColor = new Color3(...look.body);
  body.specularColor = new Color3(0.4, 0.4, 0.4);
  const glow = new StandardMaterial("missileGlow", scene);
  glow.diffuseColor = Color3.Black();
  glow.emissiveColor = new Color3(...look.glow);

  const tube = MeshBuilder.CreateCylinder("missileTube", { height: 1.5, diameter: 0.28, tessellation: 12 }, scene);
  tube.rotation.x = Math.PI / 2;
  tube.material = body;
  const nose = MeshBuilder.CreateCylinder("missileNose", { height: 0.5, diameterTop: 0, diameterBottom: 0.28, tessellation: 12 }, scene);
  nose.rotation.x = Math.PI / 2;
  nose.position.z = 1.0;
  nose.material = body;
  const exhaust = MeshBuilder.CreateCylinder("missileExhaust", { height: 0.25, diameterTop: 0.1, diameterBottom: 0.24, tessellation: 10 }, scene);
  exhaust.rotation.x = -Math.PI / 2;
  exhaust.position.z = -0.85;
  exhaust.material = glow;
  const meshes = [tube, nose, exhaust];
  for (const m of meshes) {
    m.parent = node;
    m.isPickable = false;
  }
  return { node, meshes, mats: [body, glow], exhaust };
}

/** A missile shown from snapshot poses only (no flight, no hits). */
export class MissileVisual {
  private readonly parts: MissileMeshes;
  private trail: { stop(): void } | null;
  private disposed = false;

  /** Where it was last shown (the incoming-missile warning reads it) and whom it homes on (racer index, -1 = nobody). */
  readonly position = { x: 0, y: 0, z: 0 };
  target = -1;
  /** Projectile kind (NetProjectile.k), for the night glow. */
  readonly kind: string;

  constructor(scene: Scene, particles: Particles | null, kind: string = "missile") {
    this.kind = kind;
    this.parts = buildMissileMeshes(scene, kind);
    this.parts.node.rotationQuaternion = new Quaternion();
    this.trail = particles?.missileTrail(this.parts.exhaust, projectileLook(kind).trail) ?? null;
  }

  setPose(p: readonly [number, number, number], q: readonly [number, number, number, number]): void {
    const n = this.parts.node;
    this.position.x = p[0];
    this.position.y = p[1];
    this.position.z = p[2];
    n.position.set(p[0], p[1], p[2]);
    n.rotationQuaternion!.set(q[0], q[1], q[2], q[3]);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.trail?.stop();
    this.trail = null;
    for (const m of this.parts.meshes) m.dispose();
    for (const m of this.parts.mats) m.dispose();
    this.parts.node.dispose();
  }
}
