// CheckpointGates: browser-only gate visuals. Slim posts just outside both road edges of every gate (one
// mesh, thin instances: a single draw call), plus a taller, emissive pair on the gate the player must pass
// next (red while a gate was missed). Simple StandardMaterials without extra UV sets: keeps the vertex
// output well under WebGPU's 16 inter-stage varyings. Disposed with the session.
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import type { Scene } from "@babylonjs/core/scene";
import { TUNING } from "../config/tuning";
import type { TrackLayout } from "../track/TrackLayout";

const POST_HEIGHT = 3.2;
const POST_WIDTH = 0.22;
const GLOW_HEIGHT = 5;
const GLOW_WIDTH = 0.34;
/** Distance of a post from the road edge, metres. */
const EDGE_OFFSET = 1.3;
const NEXT_COLOR = new Color3(0.25, 0.8, 1);
const MISSED_COLOR = new Color3(1, 0.2, 0.15);

export class CheckpointGates {
  private readonly posts: Mesh | null;
  private readonly glow: Mesh[] = [];
  private readonly glowMat: StandardMaterial;
  private readonly postMat: StandardMaterial;
  /** Per gate: the post pair of the gate and of each twin on a route branch (v31 WP4b). */
  private readonly sides: [Vector3, Vector3][][] = [];
  private next = -1;
  private missed = false;

  constructor(scene: Scene, track: TrackLayout) {
    this.postMat = new StandardMaterial("gatePostMat", scene);
    this.postMat.diffuseColor = new Color3(0.8, 0.83, 0.88);
    this.postMat.specularColor = Color3.Black();
    this.postMat.emissiveColor = new Color3(0.14, 0.15, 0.17);
    this.glowMat = new StandardMaterial("gateGlowMat", scene);
    this.glowMat.diffuseColor = NEXT_COLOR;
    this.glowMat.specularColor = Color3.Black();
    this.glowMat.emissiveColor = NEXT_COLOR;

    const gates = track.checkpoints;
    const margin = TUNING.race.checkpoints.margin;
    let total = 0;
    let maxPairs = 1;
    for (const g of gates) {
      const pairs = 1 + (g.alts?.length ?? 0);
      total += pairs;
      maxPairs = Math.max(maxPairs, pairs);
    }
    const matrices = new Float32Array(total * 2 * 16);
    let n = 0;
    for (const gate of gates) {
      const list: [Vector3, Vector3][] = [];
      for (const g of [gate, ...(gate.alts ?? [])]) {
        const rx = Math.cos(g.heading);
        const rz = -Math.sin(g.heading);
        const off = g.halfSpan - margin + EDGE_OFFSET;
        const pair: [Vector3, Vector3] = [new Vector3(), new Vector3()];
        [-1, 1].forEach((side, k) => {
          const x = g.x + rx * off * side;
          const z = g.z + rz * off * side;
          const y = track.heightAt(x, z, g.y);
          pair[k]!.set(x, y, z);
          Matrix.Translation(x, y + POST_HEIGHT / 2, z).copyToArray(matrices, n * 16);
          n++;
        });
        list.push(pair);
      }
      this.sides.push(list);
    }
    if (gates.length > 0) {
      this.posts = MeshBuilder.CreateBox(
        "gatePosts",
        { width: POST_WIDTH, height: POST_HEIGHT, depth: POST_WIDTH },
        scene,
      );
      this.posts.material = this.postMat;
      this.posts.isPickable = false;
      this.posts.alwaysSelectAsActiveMesh = true; // thin-instance bounds are the base box only
      this.posts.thinInstanceSetBuffer("matrix", matrices, 16, true);
      this.posts.thinInstanceRefreshBoundingInfo(false);
    } else {
      this.posts = null;
    }
    for (let i = 0; i < 2 * maxPairs; i++) {
      const m = MeshBuilder.CreateBox(
        `gateGlow${i}`,
        { width: GLOW_WIDTH, height: GLOW_HEIGHT, depth: GLOW_WIDTH },
        scene,
      );
      m.material = this.glowMat;
      m.isPickable = false;
      m.setEnabled(false);
      this.glow.push(m);
    }
  }

  /** The gate the player must pass next, and whether a gate was missed (the next one shows red). */
  setNext(index: number, missed: boolean): void {
    if (missed !== this.missed) {
      this.missed = missed;
      const c = missed ? MISSED_COLOR : NEXT_COLOR;
      this.glowMat.diffuseColor = c;
    }
    if (index === this.next) return;
    this.next = index;
    const pairs = this.sides[index];
    for (let k = 0; k < this.glow.length; k++) {
      const m = this.glow[k]!;
      const pair = pairs?.[k >> 1];
      if (!pair) {
        m.setEnabled(false);
        continue;
      }
      m.setEnabled(true);
      m.position.set(pair[k & 1]!.x, pair[k & 1]!.y + GLOW_HEIGHT / 2, pair[k & 1]!.z);
    }
  }

  /** Soft pulse of the highlighted pair; `t` in seconds. */
  update(t: number): void {
    const k = 0.7 + 0.3 * Math.sin(t * 4);
    const c = this.missed ? MISSED_COLOR : NEXT_COLOR;
    this.glowMat.emissiveColor.set(c.r * k, c.g * k, c.b * k);
  }

  dispose(): void {
    this.posts?.dispose();
    for (const m of this.glow) m.dispose();
    this.postMat.dispose();
    this.glowMat.dispose();
  }
}
