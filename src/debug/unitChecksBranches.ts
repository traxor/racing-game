// Unit suites of the v31 WP4 "changing course" systems: the route-branch distance mapping, gate pairing, barrier gaps and
// branch validation (track/branches.ts, pure), and the course phase scheduling (race/CoursePhases.ts, pure). The drive
// tests live in `branches:` / `phases:` (src/debug/branchScenarios.ts).
import { BRANCH_TEST, BRANCH_TEST_LENGTH } from "../maps/branchTest";
import type { CoursePhaseSpec, RouteBranchSpec } from "../maps/types";
import { closureOf, CoursePhases, closureKey, closureVariants, effectsOf, phaseProblems } from "../race/CoursePhases";
import { TUNING } from "../config/tuning";
import { TrackSpline } from "../track/TrackSpline";
import {
  arcOfLap,
  barriersWithGaps,
  branchLengthProblem,
  branchProblem,
  buildBranch,
  mapToLap,
  pairGates,
} from "../track/branches";
import type { BranchRoute } from "../track/branches";
import type { Checkpoint } from "../track/TrackLayout";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

/** A fake branch route for the pure maths: only the mapping fields and a frame() the gate twin reads. */
function fakeBranch(piece: number, from: number, to: number, length: number, j = 12): BranchRoute {
  return {
    index: piece - 1,
    piece,
    id: `b${piece}`,
    spec: { id: `b${piece}`, from, to, points: [] },
    spline: {
      frame: (s: number) => ({ x: s, y: 0, z: 1000 + piece, heading: 0.5, hw: 7 }),
    } as unknown as BranchRoute["spline"],
    from,
    to,
    span: to - from,
    length,
    j,
    minX: 0,
    maxX: 0,
    minZ: 0,
    maxZ: 0,
  };
}

const gate = (index: number, distance: number): Checkpoint => ({
  index,
  distance,
  x: distance,
  y: 0,
  z: 0,
  heading: 0,
  halfSpan: 9,
});

function mapping(r: UnitRecorder): void {
  const b = fakeBranch(1, 100, 700, 400);
  r.near("start of the branch is the fork", mapToLap(b, 0), 100);
  r.near("end of the branch is the merge", mapToLap(b, 400), 700);
  r.near("the junction run maps 1:1 at the fork", mapToLap(b, 8), 108);
  r.near("the junction run maps 1:1 at the merge", mapToLap(b, 392), 692);
  r.near("the middle is linear: half the arc is half the range", mapToLap(b, 200), 400);
  r.near("arc before the start clamps", mapToLap(b, -5), 100);
  r.near("arc past the end clamps", mapToLap(b, 450), 700);
  let prev = -Infinity;
  let mono = true;
  let worstRound = 0;
  for (let s = 0; s <= 400; s += 1) {
    const d = mapToLap(b, s);
    if (d < prev) mono = false;
    prev = d;
    worstRound = Math.max(worstRound, Math.abs(arcOfLap(b, d) - s));
  }
  r.ok("the mapping is monotonic along the branch", mono);
  r.range("arcOfLap inverts mapToLap (m)", worstRound, 0, 1e-6);
  r.near("arcOfLap clamps below the fork", arcOfLap(b, 50), 0);
  r.near("arcOfLap clamps above the merge", arcOfLap(b, 900), 400);
  // a branch longer than its range (ratio 1.4) and one much shorter (0.5) stay monotonic and continuous at the ends
  for (const len of [840, 300]) {
    const c = fakeBranch(2, 100, 700, len);
    let ok = true;
    let p = -Infinity;
    for (let s = 0; s <= len; s += 0.5) {
      const d = mapToLap(c, s);
      if (d < p - 1e-9) ok = false;
      p = d;
    }
    r.ok(`mapping of a ${len} m branch over 600 m is monotonic`, ok);
    r.near(`mapping of a ${len} m branch ends at the merge`, mapToLap(c, len), 700);
  }
}

function pairing(r: UnitRecorder): void {
  const a = fakeBranch(1, 100, 400, 250);
  const b = fakeBranch(2, 600, 900, 350);
  const gates = [gate(0, 0), gate(1, 100), gate(2, 250), gate(3, 500), gate(4, 600), gate(5, 750), gate(6, 950)];
  pairGates(gates, [a, b], 2);
  r.eq(
    "twins: only gates strictly inside a range",
    gates.map((g) => g.alts?.length ?? 0),
    [0, 0, 1, 0, 0, 1, 0],
  );
  const t = gates[2]!.alts![0]!;
  r.eq("the twin keeps the gate index and distance", [t.index, t.distance], [2, 250]);
  r.eq("the twin is on the branch piece", t.piece, 1);
  r.near("the twin takes the branch frame's heading", t.heading, 0.5);
  r.near("the twin span is the branch half width plus the margin", t.halfSpan, 9);
  r.eq("gate 0 is never twinned", gates[0]!.alts, undefined);
  const both = [gate(0, 0), gate(1, 300)];
  pairGates(both, [fakeBranch(1, 100, 500, 300), fakeBranch(2, 200, 600, 300)], 2);
  r.eq(
    "overlapping ranges (rejected by branchProblem anyway) give a twin each",
    both[1]!.alts?.map((g) => g.piece),
    [1, 2],
  );
}

function validation(r: UnitRecorder): void {
  const spec = (id: string, from: number, to: number): RouteBranchSpec => ({
    id,
    from,
    to,
    points: [
      { x: 0, y: 0, z: 0 },
      { x: 1, y: 0, z: 1 },
    ],
  });
  r.eq("one branch is fine", branchProblem([spec("a", 100, 400)], 1000), null);
  r.eq(
    "three branches are the limit",
    branchProblem([spec("a", 0, 100), spec("b", 200, 300), spec("c", 400, 500)], 1000),
    null,
  );
  r.ok(
    "four branches are refused",
    (
      branchProblem([spec("a", 0, 100), spec("b", 200, 300), spec("c", 400, 500), spec("d", 600, 700)], 1000) ?? ""
    ).includes("more than"),
  );
  r.ok(
    "nested / overlapping branches are refused",
    (branchProblem([spec("a", 100, 500), spec("b", 300, 600)], 1000) ?? "").includes("overlap"),
  );
  r.ok("a range past the lap is refused", (branchProblem([spec("a", 900, 1100)], 1000) ?? "").includes("bad range"));
  r.ok("an empty range is refused", (branchProblem([spec("a", 500, 500)], 1000) ?? "").includes("bad range"));
  r.ok(
    "duplicate ids are refused",
    (branchProblem([spec("a", 0, 100), spec("a", 200, 300)], 1000) ?? "").includes("duplicate"),
  );
  r.eq("the branch-test map's branches are valid", branchProblem(BRANCH_TEST.branches ?? [], BRANCH_TEST_LENGTH), null);
  r.eq(
    "the branch-test map's phases are valid",
    phaseProblems(
      BRANCH_TEST.phases ?? [],
      (BRANCH_TEST.branches ?? []).map((b) => b.id),
    ),
    [],
  );
}

function lengthRatio(r: UnitRecorder): void {
  const min = TUNING.track.branch.minLenRatio;
  const rt = (length: number, span = 400) => [{ id: "x", length, span }];
  r.eq("a branch as long as its span is fine", branchLengthProblem(rt(400)), null);
  r.eq("a branch exactly at the lower ratio is fine", branchLengthProblem(rt(400 * min)), null);
  r.ok("a too short branch is refused", (branchLengthProblem(rt(400 * min - 1)) ?? "").includes("ratio"));
  r.eq("a branch exactly at the upper ratio is fine", branchLengthProblem(rt(400 / min - 0.01)), null);
  r.ok("a huge detour is refused", (branchLengthProblem(rt(400 / min + 1)) ?? "").includes("ratio"));
  r.ok(
    "the problem names the branch",
    (branchLengthProblem([{ id: "Q", length: 10, span: 400 }]) ?? "").includes("branch Q"),
  );
  const spline = new TrackSpline(BRANCH_TEST.controlPoints, BRANCH_TEST.halfWidth);
  const built = (BRANCH_TEST.branches ?? []).map((b, i) => buildBranch(b, i, spline, BRANCH_TEST.halfWidth));
  r.eq("the branch-test map's built branches are inside the ratio limits", branchLengthProblem(built), null);
}

function barriers(r: UnitRecorder): void {
  r.eq("barriers off stay off", barriersWithGaps(false, 1000, [{ from: 100, to: 200 }]), false);
  r.eq("no cuts leave the setting alone", barriersWithGaps(true, 1000, []), true);
  r.eq("a cut splits the whole lap", barriersWithGaps(true, 1000, [{ from: 100, to: 200 }]), [
    { from: 0, to: 100 },
    { from: 200, to: 1000 },
  ]);
  r.eq(
    "a cut at the lap start trims the first range",
    barriersWithGaps([{ from: 0, to: 300 }], 1000, [{ from: 0, to: 50 }]),
    [{ from: 50, to: 300 }],
  );
  r.eq(
    "a cut over a whole range removes it",
    barriersWithGaps([{ from: 100, to: 200 }], 1000, [{ from: 50, to: 250 }]),
    [],
  );
}

const SPECS: CoursePhaseSpec[] = [
  {
    id: "lane",
    trigger: { kind: "lap", lap: 2 },
    changes: [{ kind: "closeLane", from: 100, to: 140, lateralFrom: 6, lateralTo: 1, prop: "cones" }],
  },
  { id: "late", trigger: { kind: "time", t: 30 }, changes: [{ kind: "surface", from: 500, to: 600, surface: "ice" }] },
  { id: "storm", trigger: { kind: "event", id: "rain" }, changes: [{ kind: "branch", branch: "B", closed: true }] },
  {
    id: "clear",
    trigger: { kind: "lap", lap: 4 },
    changes: [
      { kind: "openLane", ref: "lane" },
      { kind: "branch", branch: "B", closed: false },
    ],
  },
];
const pieceOf = (id: string | undefined): number => (id === undefined ? 0 : id === "A" ? 1 : id === "B" ? 2 : -1);

/** A closure with `innerEnd` slants its inner edge; the bots' rectangle covers the whole span at its widest. */
function tapers(r: UnitRecorder): void {
  const none = (): number => 0;
  const right = closureOf(
    "t",
    { kind: "closeLane", from: 0, to: 20, lateralFrom: 7, lateralTo: 7.5, innerEnd: 1.5 },
    none,
  );
  r.eq("right-hand taper: inner edge from 7 to 1.5", right.innerAt, [7, 1.5]);
  r.eq("right-hand taper: the bots' span is 1.5 .. 7.5", [right.lateralFrom, right.lateralTo], [1.5, 7.5]);
  const left = closureOf(
    "t",
    { kind: "closeLane", from: 0, to: 20, lateralFrom: -7.5, lateralTo: -6, innerEnd: -2 },
    none,
  );
  r.eq("left-hand taper: inner edge from -6 to -2", left.innerAt, [-6, -2]);
  r.eq("left-hand taper: the bots' span is -7.5 .. -2", [left.lateralFrom, left.lateralTo], [-7.5, -2]);
  const flat = closureOf("t", { kind: "closeLane", from: 0, to: 20, lateralTo: 2.5, lateralFrom: 7.5 }, none);
  r.eq(
    "no taper: the inner edge holds, the span is unchanged",
    [flat.innerAt, flat.lateralFrom, flat.lateralTo],
    [[2.5, 2.5], 2.5, 7.5],
  );
}

function phases(r: UnitRecorder): void {
  const p = new CoursePhases(SPECS, pieceOf);
  r.eq("nothing starts at lap 1, time 0", p.update(1, 0), []);
  r.eq("the lap trigger fires when the leader starts lap 2", p.update(2, 10), ["lane"]);
  r.eq("a phase fires once", p.update(2, 11), []);
  r.eq("the time trigger fires at its time", p.update(2, 30), ["late"]);
  r.eq("an event phase does not start by lap or time", p.update(3, 99), []);
  r.eq("firing an unknown event starts nothing", p.fire("nothing"), []);
  r.eq("firing the event starts its phase", p.fire("rain"), ["storm"]);
  r.eq("firing it again starts nothing", p.fire("rain"), []);
  r.eq("active phases keep their activation order", [...p.active], ["lane", "late", "storm"]);
  const fx = p.effects();
  r.eq(
    "one closure, ordered span, on the main road",
    fx.closures.map((c) => [c.from, c.to, c.lateralFrom, c.lateralTo, c.piece]),
    [[100, 140, 1, 6, 0]],
  );
  r.eq(
    "the surface change is listed",
    fx.surfaces.map((s) => [s.from, s.to, s.surface, s.piece]),
    [[500, 600, "ice", 0]],
  );
  r.eq("branch B is closed", fx.closedBranches, ["B"]);
  r.eq("the last phase opens the lane and the branch", p.update(4, 120), ["clear"]);
  const fx2 = p.effects();
  r.eq("the lane is open again", fx2.closures.length, 0);
  r.eq("the branch is open again", fx2.closedBranches, []);
  p.reset();
  r.eq("reset: no active phase", [...p.active], []);
  r.eq("reset: the effects are empty", p.effects().closures.length + p.effects().closedBranches.length, 0);
  const q = new CoursePhases(SPECS, pieceOf);
  r.eq("one update can start several phases, in spec order", q.update(4, 60), ["lane", "late", "clear"]);
  r.eq("a phase fires by its own id (the debug hook)", new CoursePhases(SPECS, pieceOf).fire("storm"), ["storm"]);
  r.eq("activate refuses an unknown id", new CoursePhases(SPECS, pieceOf).activate("nope"), false);
  r.eq(
    "a branch lane closure carries the branch piece",
    effectsOf(
      [
        {
          id: "x",
          trigger: { kind: "lap", lap: 2 },
          changes: [{ kind: "closeLane", from: 1, to: 9, lateralFrom: 0, lateralTo: 3, branch: "A" }],
        },
      ],
      ["x"],
      pieceOf,
    ).closures[0]!.piece,
    1,
  );
  r.eq(
    "closure keys do not depend on order",
    closureKey([
      { from: 1, to: 2, lateralFrom: 0, lateralTo: 1, piece: 0 },
      { from: 5, to: 6, lateralFrom: 0, lateralTo: 1, piece: 1 },
    ]),
    closureKey([
      { from: 5, to: 6, lateralFrom: 0, lateralTo: 1, piece: 1 },
      { from: 1, to: 2, lateralFrom: 0, lateralTo: 1, piece: 0 },
    ]),
  );
  r.eq(
    "variants: the sets the phases reach (the lane closure once; the open lane leaves none)",
    closureVariants(SPECS, pieceOf).map((v) => v.length),
    [1],
  );
  r.eq("problems of a good list", phaseProblems(SPECS, ["A", "B"]), []);
  r.ok(
    "an unknown branch is a problem",
    phaseProblems(SPECS, ["A"]).some((m) => m.includes("unknown branch")),
  );
  r.ok(
    "a duplicate id is a problem",
    phaseProblems([SPECS[0]!, SPECS[0]!], []).some((m) => m.includes("duplicate")),
  );
  r.ok(
    "an openLane of nothing is a problem",
    phaseProblems([{ id: "o", trigger: { kind: "lap", lap: 2 }, changes: [{ kind: "openLane", ref: "zz" }] }], []).some(
      (m) => m.includes("unknown"),
    ),
  );
}

export function branchSuites(): UnitSuite[] {
  return [
    { name: "unit: route branch distance mapping", run: mapping },
    { name: "unit: route branch gate pairing", run: pairing },
    { name: "unit: route branch validation", run: validation },
    { name: "unit: route branch length ratio", run: lengthRatio },
    { name: "unit: route branch barrier gaps", run: barriers },
    { name: "unit: course phases", run: phases },
    { name: "unit: tapered lane closures (innerEnd)", run: tapers },
  ];
}
