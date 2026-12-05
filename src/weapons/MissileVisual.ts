// Missile look shared by the simulated HomingMissile and the replica's visual-only MissileVisual.
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { Quaternion } from "@babylonjs/core/Maths/math.vector";
import type { Scene } from "@babylonjs/core/scene";
import type { Particles } from "../effects/Particles";

export interface MissileMeshes {
  node: TransformNode;
  meshes: Mesh[];
  mats: StandardMaterial[];
  /** The glowing nozzle: the particle trail attaches here. */
  exhaust: Mesh;
}

/** Builds the missile meshes under a fresh TransformNode (not yet positioned). */
export function buildMissileMeshes(scene: Scene): MissileMeshes {
  const node = new TransformNode("missile", scene);
  const body = new StandardMaterial("missileBody", scene);
  body.diffuseColor = new Color3(0.12, 0.12, 0.14);
  body.specularColor = new Color3(0.4, 0.4, 0.4);
  const glow = new StandardMaterial("missileGlow", scene);
  glow.diffuseColor = Color3.Black();
  glow.emissiveColor = new Color3(1.0, 0.55, 0.15);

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

  constructor(scene: Scene, particles: Particles | null) {
    this.parts = buildMissileMeshes(scene);
    this.parts.node.rotationQuaternion = new Quaternion();
    this.trail = particles?.missileTrail(this.parts.exhaust) ?? null;
  }

  setPose(p: readonly [number, number, number], q: readonly [number, number, number, number]): void {
    const n = this.parts.node;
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
