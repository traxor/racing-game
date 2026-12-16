// Dust motes drifting in the key light: one mesh of tiny octahedra with a constant-alpha emissive material, turned and
// bobbed by a node (nothing is allocated per frame, the motes are not simulated).
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import type { Scene } from "@babylonjs/core/scene";
import { mulberry32 } from "../../../core/rng";

export class DustMotes {
  private readonly node: TransformNode;
  private readonly mesh: Mesh;
  private readonly mat: StandardMaterial;

  constructor(scene: Scene, count: number) {
    const rnd = mulberry32(77);
    const pos: number[] = [];
    const idx: number[] = [];
    for (let i = 0; i < count; i++) {
      // inside the key light's cone: it leans from (-3, 5, 3) down to the car
      const t = 0.12 + rnd() * 0.85;
      const cx = -3 * (1 - t) + (rnd() - 0.5) * 2.6 * (0.4 + t);
      const cz = 3 * (1 - t) + (rnd() - 0.5) * 2.6 * (0.4 + t);
      const cy = 0.4 + (1 - t) * 4.4;
      const r = 0.002 + rnd() * 0.003;
      const b = pos.length / 3;
      pos.push(cx + r, cy, cz, cx - r, cy, cz, cx, cy + r, cz, cx, cy - r, cz, cx, cy, cz + r, cx, cy, cz - r);
      idx.push(b + 4, b + 0, b + 2, b + 4, b + 2, b + 1, b + 4, b + 1, b + 3, b + 4, b + 3, b + 0);
      idx.push(b + 5, b + 2, b + 0, b + 5, b + 1, b + 2, b + 5, b + 3, b + 1, b + 5, b + 0, b + 3);
    }
    const data = new VertexData();
    data.positions = pos;
    data.indices = idx;
    data.normals = pos.map((_, n) => (n % 3 === 1 ? 1 : 0));
    this.mat = new StandardMaterial("garageDustMat", scene);
    this.mat.diffuseColor = Color3.Black();
    this.mat.emissiveColor = new Color3(1, 0.9, 0.75);
    this.mat.disableLighting = true;
    this.mat.alpha = 0.3;
    this.mat.backFaceCulling = false;
    this.mat.disableDepthWrite = true;
    this.node = new TransformNode("garageDust", scene);
    this.mesh = new Mesh("garageDustMesh", scene);
    data.applyToMesh(this.mesh);
    this.mesh.material = this.mat;
    this.mesh.parent = this.node;
    this.mesh.isPickable = false;
    this.mesh.alwaysSelectAsActiveMesh = true;
  }

  update(t: number): void {
    this.node.rotation.y = t * 0.03;
    this.node.position.y = 0.12 * Math.sin(t * 0.21);
  }

  dispose(): void {
    this.mesh.dispose(false, false);
    this.mat.dispose(false, false);
    this.node.dispose();
  }
}
