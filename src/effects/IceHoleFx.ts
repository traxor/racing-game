// IceHoleFx: the look of the holes in the ice besides the shader (docs/PLAN-v8-snow.md WP2b). Browser only.
//   * the shader data: every frame the holes are packed into the scene's hole array (scenery/IceHoleData.ts) that the
//     ice-lane and ice-sheet shaders read (discard inside the radius, slush ring, cracks, new dark ice, scars);
//   * a rim: an open pale-blue tube of the hole's current radius, `thickness` tall under the ice surface, so the ice has an
//     edge you can see into (one mesh, thin instances);
//   * floating ice chunks that bob in the water and drift to the rim while the hole freezes (one mesh, thin instances);
//   * a burst of ice shards and mist when a hole opens, a splash with bubbles when a car goes under.
// Nothing here touches the sim.
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Matrix, Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import type { Scene } from "@babylonjs/core/scene";
import { TUNING } from "../config/tuning";
import { ICE_HOLE_SLOTS, holeAge, holeEndAge, holeRadius, packIceHoles } from "../race/IceHoles";
import type { IceHole } from "../race/IceHoles";
import { iceHoleUniforms } from "../scenery/IceHoleData";
import type { TrackLayout } from "../track/TrackLayout";
import type { Particles } from "./Particles";

const CHUNKS_PER_HOLE = 5;
/** Holes further than this from the camera get no rim or chunks (their shader look stays). */
const NEAR_M = 160;

const UP = Vector3.Up();
const hash = (a: number, b: number): number => {
  const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
  return s - Math.floor(s);
};

export class IceHoleFx {
  private readonly rim: Mesh;
  private readonly chunks: Mesh;
  private readonly rimBuf = new Float32Array(ICE_HOLE_SLOTS * 16);
  private readonly chunkBuf = new Float32Array(ICE_HOLE_SLOTS * CHUNKS_PER_HOLE * 16);
  private readonly mats: StandardMaterial[] = [];
  private readonly data: Float32Array;
  private readonly m = new Matrix();
  private readonly q = new Quaternion();
  private readonly qId = Quaternion.Identity();
  private readonly s = new Vector3();
  private readonly p = new Vector3();
  private time = 0;
  /** The shader data holds no holes (it was packed from an empty list): packing again would write the same zeros. */
  private packedEmpty = false;
  /** Rim / chunk instances uploaded last frame (a pool that was empty and is empty needs no upload). */
  private lastRims = 0;
  private lastChunks = 0;
  /** Ice surface height per hole id (cached: the surface under a hole does not change). */
  private readonly surfaceY = new Map<number, number>();

  constructor(
    scene: Scene,
    private readonly track: TrackLayout,
    private readonly particles: Particles | null,
    /** Height of the rendered water plane under the ice (water level - TUNING.track.build.iceSheetWaterDrop). */
    private readonly waterY: number,
  ) {
    this.data = iceHoleUniforms(scene);
    const rimMat = new StandardMaterial("iceRim", scene);
    rimMat.diffuseColor = new Color3(0.5, 0.68, 0.8);
    rimMat.emissiveColor = new Color3(0.1, 0.17, 0.22);
    rimMat.specularColor = new Color3(0.6, 0.7, 0.8);
    rimMat.specularPower = 40;
    rimMat.backFaceCulling = false;
    const chunkMat = new StandardMaterial("iceChunk", scene);
    chunkMat.diffuseColor = new Color3(0.78, 0.88, 0.95);
    chunkMat.emissiveColor = new Color3(0.14, 0.18, 0.22);
    chunkMat.specularColor = new Color3(0.5, 0.55, 0.6);
    this.mats.push(rimMat, chunkMat);

    this.rim = MeshBuilder.CreateCylinder(
      "iceHoleRims",
      { diameter: 2, height: 1, tessellation: 40, cap: Mesh.NO_CAP, sideOrientation: Mesh.DOUBLESIDE },
      scene,
    );
    this.rim.material = rimMat;
    this.rim.isPickable = false;
    this.rim.alwaysSelectAsActiveMesh = true;
    this.rim.thinInstanceSetBuffer("matrix", this.rimBuf, 16, false);
    this.rim.thinInstanceCount = 0;
    this.rim.isVisible = false; // no thin instance: Babylon would draw the base cylinder once at the origin

    this.chunks = MeshBuilder.CreateBox("iceHoleChunks", { width: 1, height: 0.14, depth: 1 }, scene);
    this.chunks.material = chunkMat;
    this.chunks.isPickable = false;
    this.chunks.alwaysSelectAsActiveMesh = true;
    this.chunks.thinInstanceSetBuffer("matrix", this.chunkBuf, 16, false);
    this.chunks.thinInstanceCount = 0;
    this.chunks.isVisible = false;
  }

  private yAt(h: IceHole): number {
    let y = this.surfaceY.get(h.id);
    if (y === undefined) {
      y = this.track.heightAt(h.x, h.z);
      this.surfaceY.set(h.id, y);
      if (this.surfaceY.size > 64) this.surfaceY.delete(this.surfaceY.keys().next().value as number);
    }
    return y;
  }

  /** Every frame: packs the shader data and updates the rims and chunks. `tick` may be fractional; `cam` = the camera position (distance cull). */
  sync(list: readonly IceHole[], tick: number, dt: number, cam: Vector3 | null): void {
    this.time += dt;
    if (list.length > 0 || !this.packedEmpty) {
      packIceHoles(list, tick, this.data);
      this.packedEmpty = list.length === 0;
    }
    let rims = 0;
    let chunks = 0;
    for (const h of list) {
      if (h.r0 <= 0) continue;
      const age = holeAge(h, tick);
      if (age < TUNING.ice.holes.crackS || age >= holeEndAge(h)) continue;
      if (cam && Math.hypot(h.x - cam.x, h.z - cam.z) > NEAR_M) continue;
      const r = holeRadius(h, tick);
      if (r < 0.08) continue;
      const y = this.yAt(h);
      if (rims < ICE_HOLE_SLOTS) {
        // the rim (the broken edge's side) reaches from the ice surface down into the water
        const th = Math.max(0.1, y - this.waterY + 0.04);
        this.s.set(r * 0.998, th, r * 0.998);
        this.p.set(h.x, y - th / 2 + 0.005, h.z);
        Matrix.ComposeToRef(this.s, this.qId, this.p, this.m);
        this.m.copyToArray(this.rimBuf, rims * 16);
        rims++;
      }
      if (r > 0.5) {
        // how far into the freezing the hole is: 0 open, 1 closed (chunks drift to the rim as it closes)
        const u = 1 - r / h.r0;
        for (let i = 0; i < CHUNKS_PER_HOLE && chunks < ICE_HOLE_SLOTS * CHUNKS_PER_HOLE; i++) {
          const a = hash(h.id, i) * Math.PI * 2 + this.time * 0.05 * (hash(i, h.id) - 0.5);
          const t0 = 0.15 + 0.6 * hash(i, h.id + 3);
          const rad = Math.min(r - 0.3, (t0 + (0.92 - t0) * u * u) * r);
          if (rad < 0) continue;
          const size = (0.35 + 0.6 * hash(h.id + 7, i)) * Math.min(1, r / 1.5);
          const bob = 0.03 * Math.sin(this.time * 1.7 + hash(i, h.id) * 6.28);
          this.s.set(size, 1, size * (0.7 + 0.5 * hash(i + 2, h.id)));
          Quaternion.RotationAxisToRef(UP, hash(h.id, i + 9) * 6.28 + this.time * 0.2 * (hash(i, h.id) - 0.5), this.q);
          this.p.set(h.x + Math.cos(a) * rad, this.waterY + 0.02 + bob, h.z + Math.sin(a) * rad); // floes float, half under
          Matrix.ComposeToRef(this.s, this.q, this.p, this.m);
          this.m.copyToArray(this.chunkBuf, chunks * 16);
          chunks++;
        }
      }
    }
    if (rims > 0 || this.lastRims > 0) {
      this.lastRims = rims;
      this.rim.thinInstanceCount = rims;
      this.rim.isVisible = rims > 0;
      this.rim.thinInstanceBufferUpdated("matrix");
    }
    if (chunks > 0 || this.lastChunks > 0) {
      this.lastChunks = chunks;
      this.chunks.thinInstanceCount = chunks;
      this.chunks.isVisible = chunks > 0;
      this.chunks.thinInstanceBufferUpdated("matrix");
    }
  }

  /**
   * Warm-up: shows one hole in each visual phase (cracking, open, freezing) far outside the map, so the rim and floe
   * meshes compile their THIN_INSTANCES variants (the count must be above 0) and the hole shader data is exercised.
   * Call `endWarm()` afterwards. `tick` is any tick number (the fake holes are born relative to it).
   */
  warm(tick: number): void {
    const H = TUNING.ice.holes;
    const dt = TUNING.sim.fixedDt;
    const fake = (id: number, ageS: number): IceHole => ({
      id,
      x: 9000 + id * 40,
      z: 9000,
      r0: 3,
      born: tick - ageS / dt,
      freezeS: 8,
      owner: -1,
      ff: -1,
    });
    const hold = H.openHoldFrac * 8;
    const holes = [fake(-1, H.crackS * 0.5), fake(-2, H.crackS + hold * 0.5), fake(-3, H.crackS + hold + 1)];
    for (const h of holes) this.surfaceY.set(h.id, this.waterY + 0.2); // a fixed height: nothing to look up out there
    this.sync(holes, tick, 0, null);
  }

  /** Warm-up over: no holes, no instances. */
  endWarm(): void {
    this.sync([], 0, 0, null);
    for (const id of [-1, -2, -3]) this.surfaceY.delete(id);
  }

  /** A hole opened: ice shards and mist. */
  openBurst(x: number, y: number, z: number, r: number): void {
    this.particles?.iceBurst(new Vector3(x, y, z), r);
  }

  /** A car went under: a splash and a stream of bubbles' worth of spray. */
  splash(x: number, y: number, z: number): void {
    this.particles?.splash(new Vector3(x, y - 0.05, z), 1.4, 40);
  }

  dispose(): void {
    this.rim.dispose();
    this.chunks.dispose();
    for (const m of this.mats) m.dispose();
    this.data.fill(0);
  }
}
