// A dark, soft occlusion patch under the car, darkest where the four tyres touch. It is one mesh of nested ellipses that
// all blend with the same small alpha, so the darkness builds up towards the centre (per-vertex and per-texel alpha did
// not draw in this scene, a constant material alpha does). It sits on the turntable and turns with the car.
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import type { Scene } from "@babylonjs/core/scene";
import type { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { CarSpec } from "../../../vehicle/CarClass";

const SEG = 28;
const LAYER_ALPHA = 0.05;

export class CarShadow {
  private readonly mesh: Mesh;
  private readonly mat: StandardMaterial;

  constructor(scene: Scene, spec: CarSpec, parent: TransformNode, y: number) {
    const pos: number[] = [];
    const idx: number[] = [];
    const ellipse = (cx: number, cz: number, rx: number, rz: number): void => {
      const c = pos.length / 3;
      pos.push(cx, 0, cz);
      for (let i = 0; i < SEG; i++) {
        const a = (i / SEG) * Math.PI * 2;
        pos.push(cx + Math.cos(a) * rx, 0, cz + Math.sin(a) * rz);
      }
      for (let i = 0; i < SEG; i++) idx.push(c, c + 1 + i, c + 1 + ((i + 1) % SEG));
    };
    // the body: a broad patch that tightens towards the middle of the car
    const bodyX = spec.trackHalf + 0.55;
    const bodyZ = spec.length * 0.62;
    for (let k = 0; k < 24; k++) {
      const f = 1 - k / 25;
      ellipse(0, 0, bodyX * f, bodyZ * f);
    }
    // under each tyre: tight, dark contacts
    for (const sx of [-1, 1])
      for (const sz of [-1, 1])
        for (let k = 0; k < 28; k++) {
          const f = 1 - k / 29;
          ellipse(sx * spec.trackHalf, sz * spec.wheelBaseHalf, 0.7 * f, 1.0 * f);
        }
    // the tyre's own footprint, the darkest spot under the car
    for (const sx of [-1, 1])
      for (const sz of [-1, 1])
        for (let k = 0; k < 14; k++) {
          const f = 1 - k / 15;
          ellipse(sx * spec.trackHalf, sz * spec.wheelBaseHalf, 0.2 * f, 0.38 * f);
        }
    const data = new VertexData();
    data.positions = pos;
    data.indices = idx;
    data.normals = pos.map((_, n) => (n % 3 === 1 ? 1 : 0));
    this.mat = new StandardMaterial("garageCarShadowMat", scene);
    this.mat.diffuseColor = Color3.Black();
    this.mat.specularColor = Color3.Black();
    this.mat.emissiveColor = Color3.Black();
    this.mat.disableLighting = true;
    this.mat.alpha = LAYER_ALPHA;
    this.mat.backFaceCulling = false;
    this.mat.disableDepthWrite = true;
    this.mat.zOffset = -3;
    this.mat.zOffsetUnits = -3;
    this.mesh = new Mesh("garageCarShadow", scene);
    data.applyToMesh(this.mesh);
    this.mesh.material = this.mat;
    this.mesh.parent = parent;
    this.mesh.position.y = y + 0.006;
    this.mesh.isPickable = false;
    this.mesh.alwaysSelectAsActiveMesh = true;
  }

  dispose(): void {
    this.mesh.dispose(false, false);
    this.mat.dispose(false, false);
  }
}
