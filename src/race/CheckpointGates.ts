// CheckpointGates: browser-only visual of the gate the player must pass next: a big translucent globe resting in the road
// (one per road the gate stands on: the gate and each twin on a route branch, v31 WP4b). Cyan, yellow on the start / finish
// line (hidden there until the race's first crossing: a car on the grid stands in it), red once a gate was missed.
// When the gate is passed the old globe expands and fades (the pop). One unit sphere mesh and one small unlit ShaderMaterial
// per slot (effects/checkpointGlobeShader.ts), all built here, before the warm-up compiles them; nothing is allocated per
// frame. No depth write (so no SSAO / atmosphere depth), not pickable, no shadows. Disposed with the session.
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import type { Scene } from "@babylonjs/core/scene";
import { TUNING } from "../config/tuning";
import { createGlobeMaterial } from "../effects/checkpointGlobeShader";
import type { GlobeMaterial } from "../effects/checkpointGlobeShader";
import type { TrackLayout } from "../track/TrackLayout";

const NEXT_COLOR: readonly [number, number, number] = [0.25, 0.8, 1];
/** The start / finish line (gate 0), shown once the lap's other gates are passed. */
const LINE_COLOR: readonly [number, number, number] = [1, 0.76, 0.08];
const MISSED_COLOR: readonly [number, number, number] = [1, 0.2, 0.15];

interface Slot {
  mesh: Mesh;
  gm: GlobeMaterial;
  radius: number;
}

/** Globe geometry of one gate piece: centre and radius. */
interface Piece {
  readonly centre: Vector3;
  readonly radius: number;
}

export class CheckpointGates {
  /** Two sets of slots: the shown globes and the ones popping; they swap roles when a gate is passed. */
  private readonly sets: Slot[][] = [[], []];
  private front = 0;
  private readonly pieces: Piece[][] = [];
  private next = -1;
  private missed = false;
  private hidden = false;
  private popLine = false;
  private popAge = Infinity;
  private noPop = true;

  constructor(scene: Scene, track: TrackLayout) {
    const G = TUNING.race.checkpoints.globe;
    const margin = TUNING.race.checkpoints.margin;
    let maxPieces = 1;
    for (const gate of track.checkpoints) {
      const list: Piece[] = [];
      for (const g of [gate, ...(gate.alts ?? [])]) {
        const radius = Math.min(G.radiusMax, Math.max(G.radiusMin, g.halfSpan - margin + G.radiusPad));
        const ground = track.heightAt(g.x, g.z, g.y);
        list.push({ centre: new Vector3(g.x, ground + G.lift * radius, g.z), radius });
      }
      maxPieces = Math.max(maxPieces, list.length);
      this.pieces.push(list);
    }
    if (track.checkpoints.length === 0) return;
    for (let set = 0; set < 2; set++) {
      for (let i = 0; i < maxPieces; i++) {
        const gm = createGlobeMaterial(scene, `gateGlobeMat${set}_${i}`);
        const mesh = MeshBuilder.CreateSphere(`gateGlobe${set}_${i}`, { diameter: 2, segments: 24 }, scene);
        mesh.material = gm.mat;
        mesh.isPickable = false;
        mesh.receiveShadows = false;
        mesh.metadata = { noLightShaftOccluder: true };
        mesh.setEnabled(false);
        this.sets[set]!.push({ mesh, gm, radius: 1 });
      }
    }
  }

  /** The gate the player must pass next, whether a gate was missed (the globe turns red), and whether the globe is hidden (the
   *  start line before the first crossing; its crossing then shows no pop either). */
  setNext(index: number, missed: boolean, hidden = false): void {
    this.missed = missed;
    const wasHidden = this.hidden;
    this.hidden = hidden;
    if (index === this.next) {
      if (hidden !== wasHidden) this.showFront();
      return;
    }
    const old = this.next;
    this.next = index;
    const N = this.pieces.length;
    if (N === 0) return;
    const advanced = !this.noPop && !wasHidden && old >= 0 && index === (old + 1) % N;
    this.noPop = false;
    this.popAge = Infinity;
    const shown = this.sets[this.front]!;
    if (advanced) {
      this.popAge = 0;
      this.popLine = old === 0;
      this.front ^= 1; // the shown set stays where it is and pops; the idle set takes the new gate
    } else {
      for (const s of shown) s.mesh.setEnabled(false);
    }
    for (const s of this.sets[this.front ^ 1]!) if (!advanced) s.mesh.setEnabled(false);
    this.showFront();
  }

  /** Puts the front set on the next gate's pieces (none while hidden). */
  private showFront(): void {
    const list = this.hidden ? undefined : this.pieces[this.next];
    const set = this.sets[this.front]!;
    for (let k = 0; k < set.length; k++) {
      const s = set[k]!;
      const p = list?.[k];
      if (!p) {
        s.mesh.setEnabled(false);
        continue;
      }
      s.radius = p.radius;
      s.mesh.position.copyFrom(p.centre);
      s.mesh.scaling.setAll(p.radius);
      s.mesh.setEnabled(true);
    }
  }

  /** Forget the previous gate: the next index change shows no pop (a view car change, a restart, a jump). */
  skipPop(): void {
    this.noPop = true;
    this.popAge = Infinity;
    for (const s of this.sets[this.front ^ 1]!) s.mesh.setEnabled(false);
  }

  /** `t`: session time (s); `dt`: frame time (s). */
  update(t: number, dt: number): void {
    const G = TUNING.race.checkpoints.globe;
    const c = this.missed ? MISSED_COLOR : this.next === 0 ? LINE_COLOR : NEXT_COLOR;
    const pc = this.popLine ? LINE_COLOR : NEXT_COLOR;
    for (const s of this.sets[this.front]!) {
      s.gm.tint.set(c[0], c[1], c[2], 1);
      s.gm.params.x = t;
    }
    const popSet = this.sets[this.front ^ 1]!;
    if (this.popAge < G.popSeconds) {
      this.popAge += dt;
      const k = Math.min(1, this.popAge / G.popSeconds);
      const ease = 1 - (1 - k) * (1 - k);
      for (const s of popSet) {
        if (!s.mesh.isEnabled()) continue;
        s.mesh.scaling.setAll(s.radius * (1 + (G.popScale - 1) * ease));
        s.gm.tint.set(pc[0], pc[1], pc[2], (1 - k) * (1 - k));
        s.gm.params.x = t;
      }
    } else if (this.popAge !== Infinity) {
      this.popAge = Infinity;
      for (const s of popSet) s.mesh.setEnabled(false);
    }
  }

  dispose(): void {
    for (const set of this.sets)
      for (const s of set) {
        s.mesh.dispose();
        s.gm.mat.dispose();
      }
    this.sets[0] = [];
    this.sets[1] = [];
  }
}
