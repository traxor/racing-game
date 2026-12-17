// IceSheetBuilder: the scene objects of a frozen lake's ice sheet (heights: src/track/IceSheet.ts): a Havok heightfield
// in the ICE group only (not GROUND, so a car can later fall through a hole, docs/PLAN-v8-snow.md WP2b), marked as
// off-road snow for the wheels (`markIceSheetBody`), and a render mesh over the lake outline. The water plane keeps
// rendering under the sheet and is nudged down a few cm so its waves never poke through.
import { Matrix } from "@babylonjs/core/Maths/math.vector";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { PhysicsBody } from "@babylonjs/core/Physics/v2/physicsBody";
import { PhysicsMotionType } from "@babylonjs/core/Physics/v2/IPhysicsEnginePlugin";
import { PhysicsShapeHeightField } from "@babylonjs/core/Physics/v2/physicsShape";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { Scene } from "@babylonjs/core/scene";
import { TUNING } from "../config/tuning";
import { CollisionGroup } from "../types";
import { pointInPolygon } from "./Terrain";
import type { IceSheetGrid } from "./IceSheet";
import { markIceSheetBody } from "./RoadSurface";

export class IceSheetObjects {
  /** Render mesh (null headless / without a lake render). */
  mesh: Mesh | null = null;
  private node: TransformNode | null = null;
  private body: PhysicsBody | null = null;
  private shape: PhysicsShapeHeightField | null = null;
  private material: StandardMaterial | null = null;
  private readonly water: Mesh | null;
  private readonly waterY0: number;
  private readonly markerMeshes: Mesh[] = [];
  private readonly markerMaterials: StandardMaterial[] = [];

  constructor(
    private readonly scene: Scene,
    grid: IceSheetGrid,
    water: Mesh | null,
    opts: { lite?: boolean; colliders?: boolean; markers?: readonly { x: number; y: number; z: number }[] },
  ) {
    this.water = water;
    this.waterY0 = water ? water.position.y : 0;
    if (water) water.position.y = this.waterY0 - TUNING.track.build.iceSheetWaterDrop;
    if (opts.colliders !== false) this.buildCollider(grid);
    if (!opts.lite) this.buildMesh(grid);
    if (!opts.lite && opts.markers?.length) this.buildMarkers(opts.markers);
  }

  /** Marker poles along the berms: thin instances of one pole and one reflector band (decorative: no collider). */
  private buildMarkers(spots: readonly { x: number; y: number; z: number }[]): void {
    const H = 1.7;
    const pole = MeshBuilder.CreateCylinder(
      "iceMarkerPole",
      { height: H, diameter: 0.09, tessellation: 6 },
      this.scene,
    );
    const band = MeshBuilder.CreateCylinder(
      "iceMarkerBand",
      { height: 0.22, diameter: 0.11, tessellation: 6 },
      this.scene,
    );
    const poleMat = new StandardMaterial("iceMarkerPoleMat", this.scene);
    poleMat.diffuseColor = new Color3(0.8, 0.28, 0.08);
    poleMat.specularColor = new Color3(0.05, 0.05, 0.05);
    const bandMat = new StandardMaterial("iceMarkerBandMat", this.scene);
    bandMat.diffuseColor = new Color3(0.9, 0.92, 0.95);
    bandMat.emissiveColor = new Color3(0.35, 0.36, 0.4);
    pole.material = poleMat;
    band.material = bandMat;
    const polesBuf = new Float32Array(spots.length * 16);
    const bandsBuf = new Float32Array(spots.length * 16);
    const m = new Matrix();
    spots.forEach((s, i) => {
      Matrix.TranslationToRef(s.x, s.y + H / 2 - 0.05, s.z, m);
      m.copyToArray(polesBuf, i * 16);
      Matrix.TranslationToRef(s.x, s.y + H - 0.3, s.z, m);
      m.copyToArray(bandsBuf, i * 16);
    });
    pole.thinInstanceSetBuffer("matrix", polesBuf, 16, true);
    band.thinInstanceSetBuffer("matrix", bandsBuf, 16, true);
    for (const mesh of [pole, band]) {
      mesh.isPickable = false;
      mesh.alwaysSelectAsActiveMesh = true;
      this.markerMeshes.push(mesh);
    }
    this.markerMaterials.push(poleMat, bandMat);
  }

  private buildCollider(g: IceSheetGrid): void {
    const N = g.n;
    // Havok heightfield layout (see Terrain.buildCollider): samples centred on the body, (ix, iz) at data[(N - 1 - iz) * N + ix]
    const data = new Float32Array(N * N);
    for (let iz = 0; iz < N; iz++) for (let ix = 0; ix < N; ix++) data[(N - 1 - iz) * N + ix] = g.heights[iz * N + ix]!;
    const node = new TransformNode("iceSheetBody", this.scene);
    node.position.set(g.minX + g.size / 2, 0, g.minZ + g.size / 2);
    const body = new PhysicsBody(node, PhysicsMotionType.STATIC, false, this.scene);
    const shape = new PhysicsShapeHeightField(g.size, g.size, N, N, data, this.scene);
    shape.material = { friction: TUNING.track.build.iceFriction, restitution: 0 };
    shape.filterMembershipMask = CollisionGroup.ICE;
    shape.filterCollideMask = CollisionGroup.CAR | CollisionGroup.PROJECTILE | CollisionGroup.PROP;
    body.shape = shape;
    markIceSheetBody(body);
    this.node = node;
    this.body = body;
    this.shape = shape;
  }

  /** Render mesh: the grid at `iceSheetRenderCell`, only the cells that touch the lake outline (plus one cell of margin). Cells
   *  that are not flat (the berms beside the lane) use the grid's own cell, or their slopes would reach over the lane's edge. */
  private buildMesh(g: IceSheetGrid): void {
    const step = Math.max(1, Math.round(TUNING.track.build.iceSheetRenderCell / g.cell));
    const m = Math.floor((g.n - 1) / step); // cells per side at the render step
    const inside = (ix: number, iz: number): boolean =>
      pointInPolygon(g.lake, g.minX + ix * step * g.cell, g.minZ + iz * step * g.cell);
    const ins = new Uint8Array((m + 1) * (m + 1));
    for (let iz = 0; iz <= m; iz++) for (let ix = 0; ix <= m; ix++) ins[iz * (m + 1) + ix] = inside(ix, iz) ? 1 : 0;
    const used = new Uint8Array(m * m);
    for (let iz = 0; iz < m; iz++) {
      for (let ix = 0; ix < m; ix++) {
        const a = iz * (m + 1) + ix;
        if (ins[a] || ins[a + 1] || ins[a + m + 1] || ins[a + m + 2]) {
          // dilate by one cell so the sheet reaches under the shore terrain
          for (let dz = -1; dz <= 1; dz++)
            for (let dx = -1; dx <= 1; dx++) {
              const x = ix + dx;
              const z = iz + dz;
              if (x >= 0 && z >= 0 && x < m && z < m) used[z * m + x] = 1;
            }
        }
      }
    }
    const vid = new Int32Array(g.n * g.n).fill(-1);
    const positions: number[] = [];
    const indices: number[] = [];
    /** Vertex at a grid point (fine indices). */
    const vert = (ix: number, iz: number): number => {
      const k = iz * g.n + ix;
      let id = vid[k]!;
      if (id < 0) {
        id = positions.length / 3;
        vid[k] = id;
        positions.push(g.minX + ix * g.cell, g.heights[k]!, g.minZ + iz * g.cell);
      }
      return id;
    };
    const flat = (x: number, z: number): boolean => {
      for (let jz = z; jz <= z + step; jz++)
        for (let jx = x; jx <= x + step; jx++) if (g.heights[jz * g.n + jx] !== g.heights[z * g.n + x]) return false;
      return true;
    };
    for (let iz = 0; iz < m; iz++) {
      for (let ix = 0; ix < m; ix++) {
        if (!used[iz * m + ix]) continue;
        const size = flat(ix * step, iz * step) ? step : 1;
        for (let jz = iz * step; jz < (iz + 1) * step; jz += size)
          for (let jx = ix * step; jx < (ix + 1) * step; jx += size) {
            const a = vert(jx, jz);
            const b = vert(jx + size, jz);
            const c = vert(jx, jz + size);
            const d = vert(jx + size, jz + size);
            indices.push(a, b, c, b, d, c); // up-facing (same winding as the water grid)
          }
      }
    }
    if (indices.length === 0) return;
    const vd = new VertexData();
    vd.positions = positions;
    vd.indices = indices;
    const normals: number[] = [];
    VertexData.ComputeNormals(positions, indices, normals);
    vd.normals = normals;
    const mesh = new Mesh("iceSheet", this.scene);
    vd.applyToMesh(mesh);
    mesh.isPickable = false;
    mesh.receiveShadows = true;
    // placeholder material: TrackMaterials swaps in the PBR snow-over-ice one
    const mat = new StandardMaterial("iceSheetMat", this.scene);
    mat.diffuseColor = new Color3(0.86, 0.89, 0.94);
    mat.specularColor = new Color3(0.1, 0.1, 0.12);
    mesh.material = mat;
    this.material = mat;
    this.mesh = mesh;
  }

  dispose(): void {
    if (this.water) this.water.position.y = this.waterY0;
    this.body?.dispose();
    this.shape?.dispose();
    this.node?.dispose();
    this.mesh?.dispose();
    this.material?.dispose();
    for (const m of this.markerMeshes) m.dispose();
    for (const m of this.markerMaterials) m.dispose();
    this.markerMeshes.length = 0;
    this.markerMaterials.length = 0;
    this.body = null;
    this.shape = null;
    this.node = null;
    this.mesh = null;
    this.material = null;
  }
}
