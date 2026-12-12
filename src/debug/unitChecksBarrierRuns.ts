// unit: barrier runs (src/track/barrierRuns.ts): the collider boxes follow exactly the visible runs: every box inside one
// run, none past a run's end (<= 0.1 m), runs fully covered, offsets incl. the parapet flare equal the visual rule.
import { barrierBoxes, barrierLateral, barrierPiecePlan, barrierRuns } from "../track/barrierRuns";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

const K = 100;
const STEP = 4;
const CH = { length: 1.5, drop: 0.3, backDrop: 0.15 };

function synthetic(): { isBridge: Uint8Array; want: Uint8Array; flare: number[]; hw: number[] } {
  const isBridge = new Uint8Array(K + 1);
  const want = new Uint8Array(K + 1);
  const flare = new Array<number>(K + 1).fill(0);
  const hw = new Array<number>(K + 1).fill(0).map((_, i) => 5 + i * 0.01);
  // bridge 11..38 (not step aligned), flared over its first 6 frames, a barrier range 50..61, an overlap 60..70
  for (let i = 11; i <= 38; i++) {
    isBridge[i] = 1;
    flare[i] = Math.max(0, 1.5 * (1 - (i - 11) / 6));
  }
  for (let i = 50; i <= 61; i++) want[i] = 1;
  for (let i = 60; i <= 70; i++) isBridge[i] = 1;
  return { isBridge, want, flare, hw };
}

function runsAndBoxes(r: UnitRecorder): void {
  const { isBridge, want, flare, hw } = synthetic();
  const runs = barrierRuns(isBridge, want, K);
  r.ok(
    "runs are ordered, non-empty and never overlap",
    runs.every((q, i) => q.b > q.a && (i === 0 || q.a >= runs[i - 1]!.b)),
  );
  r.ok(
    "no run where there is neither parapet nor barrier",
    runs.every((q) => isBridge[q.a] || want[q.a]),
  );
  r.ok(
    "the bridge run is a parapet, the barrier range a barrier",
    runs.some((q) => q.kind === 1 && q.a === 11) && runs.some((q) => q.kind === 0 && q.a === 50),
  );
  let worstBeyond = 0;
  let uncovered = 0;
  let badLat = 0;
  let oneRun = true;
  for (const run of runs) {
    const boxes = barrierBoxes(run, STEP);
    r.ok(
      `run ${run.a}..${run.b}: first box starts and last box ends at the run's ends`,
      boxes[0]!.i0 === run.a && boxes[boxes.length - 1]!.i1 === run.b,
    );
    let at = run.a;
    for (const bx of boxes) {
      if (bx.i0 !== at) uncovered++;
      at = bx.i1;
      if (bx.i0 < run.a || bx.i1 > run.b || bx.i1 - bx.i0 > STEP || bx.i1 <= bx.i0) oneRun = false;
      // frames -> chord ~1 m each; the outer (closed) ends must not grow
      const len = (bx.i1 - bx.i0) * 1.0;
      const plan = barrierPiecePlan(len, 0.6, bx.openA, bx.openB, CH);
      const zs = plan.map((p) => p[1]);
      if (!bx.openA) worstBeyond = Math.max(worstBeyond, -len / 2 - Math.min(...zs));
      if (!bx.openB) worstBeyond = Math.max(worstBeyond, Math.max(...zs) - len / 2);
      for (const i of [bx.i0, bx.i1]) {
        const want0 = (run.kind ? hw[i]! + flare[i]! : hw[i]!) * 1;
        if (Math.abs(barrierLateral(run.kind, 1, hw[i]!, flare[i]!) - want0) > 1e-9) badLat++;
      }
    }
    r.ok(`run ${run.a}..${run.b}: boxes fully cover it`, at === run.b);
    r.ok(
      `run ${run.a}..${run.b}: neighbours overlap inside, flush at the ends`,
      boxes.every((bx, i) => bx.openA === i > 0 && bx.openB === i < boxes.length - 1),
    );
  }
  r.ok("every box lies within one run, at most step frames", oneRun);
  r.ok("no gap between the boxes of a run", uncovered === 0);
  r.range("a run's outer ends reach at most 0.1 m past the visible wall (m)", worstBeyond, 0, 0.1);
  r.ok("lateral offsets at the box ends follow the visual rule", badLat === 0);
  // the flared parapet start sits out on the flare, a barrier at the same frame does not
  r.near("parapet at the flared start: hw + flare", barrierLateral(1, -1, hw[11]!, flare[11]!), -(hw[11]! + 1.5));
  r.near("barrier ignores the flare", barrierLateral(0, 1, hw[11]!, flare[11]!), hw[11]!);
  pieceShape(r);
}

function pieceShape(r: UnitRecorder): void {
  const T = 0.6;
  let convex = true;
  let roadFace = true;
  let chamferBehind = true;
  let closedFlush = true;
  let chamfersOnlyOpen = true;
  for (const len of [0.5, 2, 4, 5]) {
    for (const openA of [false, true]) {
      for (const openB of [false, true]) {
        const plan = barrierPiecePlan(len, T, openA, openB, CH);
        // convex: every turn the same way
        let sign = 0;
        for (let i = 0; i < plan.length; i++) {
          const a = plan[i]!;
          const b = plan[(i + 1) % plan.length]!;
          const c = plan[(i + 2) % plan.length]!;
          const cr = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
          if (Math.abs(cr) < 1e-12) continue;
          if (sign === 0) sign = Math.sign(cr);
          else if (Math.sign(cr) !== sign) convex = false;
        }
        // the road face (x = -T/2) spans exactly the chord, and nothing sticks out in front of it
        const face = plan.filter((p) => Math.abs(p[0] + T / 2) < 1e-9).map((p) => p[1]);
        if (Math.abs(Math.min(...face) + len / 2) > 1e-9 || Math.abs(Math.max(...face) - len / 2) > 1e-9)
          roadFace = false;
        if (plan.some((p) => p[0] < -T / 2 - 1e-9)) roadFace = false;
        // past a joint the piece is behind the road face plane; past a closed end nothing
        for (const [x, z] of plan) {
          const past = Math.abs(z) - len / 2;
          if (past > 1e-9 && x <= -T / 2 + 1e-9) chamferBehind = false;
          if (past > 1e-9 && ((z < 0 && !openA) || (z > 0 && !openB))) chamfersOnlyOpen = false;
          if (past > CH.length + 1e-9) chamfersOnlyOpen = false;
        }
        const zmin = Math.min(...plan.map((p) => p[1]));
        const zmax = Math.max(...plan.map((p) => p[1]));
        if (!openA && Math.abs(zmin + len / 2) > 1e-9) closedFlush = false;
        if (!openB && Math.abs(zmax - len / 2) > 1e-9) closedFlush = false;
        if (openA && Math.abs(zmin + len / 2 + CH.length) > 1e-9) chamfersOnlyOpen = false;
        if (openB && Math.abs(zmax - len / 2 - CH.length) > 1e-9) chamfersOnlyOpen = false;
      }
    }
  }
  r.ok("piece outline is convex for every length and open flag", convex);
  r.ok("the road-facing face spans exactly the chord and nothing sticks out in front of it", roadFace);
  r.ok("chamfers only on open ends, of the tuned length", chamfersOnlyOpen);
  r.ok("every point past a joint lies behind the road-facing face plane", chamferBehind);
  r.ok("closed ends are flush with the chord end", closedFlush);
  const back = barrierPiecePlan(4, T, true, true, CH);
  r.ok(
    "the back face stays within the wall thickness",
    back.every((p) => p[0] <= T / 2 + 1e-9),
  );
  r.ok("the chamfer tip keeps a positive thickness", CH.drop + CH.backDrop < T);
}

export function barrierRunSuites(): UnitSuite[] {
  return [{ name: "unit: barrier runs (colliders follow the visible runs and the flare)", run: runsAndBoxes }];
}
