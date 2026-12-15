// Sandbox debug overlay: the AI racing line as a thin unlit ribbon (road height + 0.15 m) and, per "ai" racer, a
// small marker at its current target point (a point `LOOKAHEAD_M` ahead of the car at the bot's targetOffset).
// Browser-only: created by the SandboxController when the toggle is on, disposed with it or with the session scene.
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { racingLine } from "../../ai/RacingLine";
import type { RacingLine } from "../../ai/RacingLine";
import { routeView } from "../../track/routeViews";
import type { RaceSession } from "../../race/RaceSession";

const LOOKAHEAD_M = 18;
const LIFT_M = 0.15;
const RIBBON_HALF_M = 0.15;

export class RacingLineOverlay {
  private readonly lines: Mesh[] = [];
  private lineMat: StandardMaterial | null = null;
  private readonly markers: Mesh[] = [];
  private mat: StandardMaterial | null = null;
  private disposed = false;

  constructor(private readonly session: RaceSession) {
    const scene = session.scene;
    // A flat ribbon RIBBON_HALF_M either side of the line: a 1 px LinesMesh disappears at reduced render scale and
    // under the post-processing chain.
    const ribbon = (rl: RacingLine, i0: number, i1: number): [Vector3[], Vector3[]] => {
      const left: Vector3[] = [];
      const right: Vector3[] = [];
      for (let i = i0; i <= i1; i++) {
        const k = ((i % rl.n) + rl.n) % rl.n;
        const a = (k - 1 + rl.n) % rl.n;
        const b = (k + 1) % rl.n;
        const dx = rl.x[b]! - rl.x[a]!;
        const dz = rl.z[b]! - rl.z[a]!;
        const len = Math.hypot(dx, dz) || 1;
        // right-hand normal in a left-handed, Y-up world with heading atan2(dx, dz): (dz, -dx)
        const nx = (dz / len) * RIBBON_HALF_M;
        const nz = (-dx / len) * RIBBON_HALF_M;
        const y = rl.y[k]! + LIFT_M;
        left.push(new Vector3(rl.x[k]! - nx, y, rl.z[k]! - nz));
        right.push(new Vector3(rl.x[k]! + nx, y, rl.z[k]! + nz));
      }
      return [left, right];
    };
    const rl = racingLine(session.track);
    const paths = [ribbon(rl, 0, rl.n)];
    // v31 WP4b: every route branch gets its own line (the branch's view of the racing line, over the branch's range)
    for (const b of session.track.branches ?? []) {
      const view = racingLine(routeView(session.track, b.piece));
      const h = session.track.length / view.n;
      paths.push(ribbon(view, Math.floor(b.from / h), Math.ceil(b.to / h)));
    }
    const lineMat = new StandardMaterial("sandboxRacingLineMat", scene);
    lineMat.disableLighting = true;
    lineMat.emissiveColor = new Color3(0.2, 1, 0.35);
    lineMat.backFaceCulling = false;
    this.lineMat = lineMat;
    paths.forEach((pathArray, k) => {
      const m = MeshBuilder.CreateRibbon(`sandboxRacingLine${k}`, { pathArray }, scene);
      m.material = lineMat;
      m.isPickable = false;
      m.alwaysSelectAsActiveMesh = true;
      this.lines.push(m);
    });
    const mat = new StandardMaterial("sandboxTargetMat", scene);
    mat.disableLighting = true;
    mat.emissiveColor = new Color3(1, 0.9, 0.1);
    this.mat = mat;
  }

  /** Moves a marker to each ai racer's target point (call once per frame). */
  update(): void {
    if (this.disposed) return;
    const track = this.session.track;
    const snap = this.session.debug.snapshot();
    let used = 0;
    snap.racers.forEach((r, i) => {
      const ai = r.ai;
      const car = this.session.racers[i];
      if (!ai || !car) return;
      let m = this.markers[used];
      if (!m) {
        m = MeshBuilder.CreateSphere(`sandboxTarget${used}`, { diameter: 1, segments: 6 }, this.session.scene);
        m.material = this.mat;
        m.isPickable = false;
        this.markers.push(m);
      }
      const near = track.nearest(car.position);
      const dist = (near.progress * track.length + LOOKAHEAD_M) % track.length;
      const spot = track.spotAt(dist, ai.targetOffset);
      m.position.set(spot.position.x, spot.position.y + 0.6, spot.position.z);
      m.setEnabled(true);
      used++;
    });
    for (let k = used; k < this.markers.length; k++) this.markers[k]!.setEnabled(false);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const m of this.lines) m.dispose();
    for (const m of this.markers) m.dispose();
    this.mat?.dispose();
    this.lineMat?.dispose();
    this.lines.length = 0;
    this.markers.length = 0;
  }
}
