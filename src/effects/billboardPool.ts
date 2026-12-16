// Pooled billboards: one unit quad mesh, thin instances of 16 floats each (see billboardShader.ts for the layout),
// a fixed capacity and no allocation. One draw call per pool.
import type { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { ShaderMaterial } from "@babylonjs/core/Materials/shaderMaterial";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import type { Scene } from "@babylonjs/core/scene";

export const SHAPE_STREAK = 0;
export const SHAPE_GLOW = 1;
export const SHAPE_PUFF = 2;
export const SHAPE_CHIP = 3;
export const SHAPE_FLAME = 4;
export const SHAPE_HALO = 5;

export class BillboardPool {
  readonly mesh: Mesh;
  private readonly data: Float32Array;
  private count = 0;
  private lastCount = 0;

  constructor(
    scene: Scene,
    name: string,
    readonly capacity: number,
    mat: ShaderMaterial,
  ) {
    this.data = new Float32Array(capacity * 16);
    this.mesh = MeshBuilder.CreatePlane(name, { size: 1 }, scene);
    this.mesh.metadata = { noLightShaftOccluder: true }; // the light shafts (PostProcessing) draw no black occluder for it
    this.mesh.material = mat;
    this.mesh.isPickable = false;
    this.mesh.alwaysSelectAsActiveMesh = true; // thin-instance bounds are the base quad only
    this.mesh.thinInstanceSetBuffer("matrix", this.data, 16, false);
    this.mesh.thinInstanceCount = 0;
    this.mesh.isVisible = false; // shown only while it has entries
  }

  begin(): void {
    this.count = 0;
  }

  get full(): boolean {
    return this.count >= this.capacity;
  }

  /** One sprite: centre, width, axis * length (0 = round), shape, HDR colour, alpha, noise seed. Ignored when full. */
  push(
    x: number,
    y: number,
    z: number,
    width: number,
    ax: number,
    ay: number,
    az: number,
    shape: number,
    r: number,
    g: number,
    b: number,
    a: number,
    seed = 0,
  ): void {
    if (this.count >= this.capacity) return;
    const d = this.data;
    const o = this.count++ * 16;
    d[o] = x;
    d[o + 1] = y;
    d[o + 2] = z;
    d[o + 3] = width;
    d[o + 4] = ax;
    d[o + 5] = ay;
    d[o + 6] = az;
    d[o + 7] = shape;
    d[o + 8] = r;
    d[o + 9] = g;
    d[o + 10] = b;
    d[o + 11] = a;
    d[o + 12] = seed;
    d[o + 13] = 0;
    d[o + 14] = 0;
    d[o + 15] = 0;
  }

  end(): void {
    const n = this.count;
    if (n === 0 && this.lastCount === 0) return;
    this.lastCount = n;
    this.mesh.thinInstanceCount = n;
    this.mesh.isVisible = n > 0;
    this.mesh.thinInstanceBufferUpdated("matrix");
  }

  /** Warm-up: one entry parked at `at`, so the material compiles its THIN_INSTANCES variant. */
  warm(at: Vector3): void {
    this.begin();
    this.push(at.x, at.y, at.z, 1, 0, 0, 0, SHAPE_GLOW, 1, 1, 1, 1);
    this.end();
  }

  dispose(): void {
    this.mesh.dispose();
  }
}
