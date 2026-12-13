// Unit suites: the host-load helpers (src/debug/hostLoad.ts): telling a stalled host from a busy process, the netsim
// harness's retry gate, timed disturbances, best-of / median. Pure logic (the live probe runs around every netsim section).
import {
  bestOf,
  disturbedShare,
  classifyGap,
  hostDisturbed,
  hostHealthOf,
  measureCpu,
  maxValue,
  median,
  splitByDisturbance,
  type StallReport,
} from "./hostLoad";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

function classifyChecks(r: UnitRecorder): void {
  r.eq("on time: ok", classifyGap({ wallMs: 5.5, cpuMs: 0.1, intervalMs: 5 }), "ok");
  r.eq("19 ms late: still ok (under the 20 ms floor)", classifyGap({ wallMs: 24, cpuMs: 0, intervalMs: 5 }), "ok");
  r.eq("60 ms late with no CPU used: a host stall", classifyGap({ wallMs: 65, cpuMs: 2, intervalMs: 5 }), "stall");
  r.eq(
    "60 ms late with the CPU busy: the process itself (busy)",
    classifyGap({ wallMs: 65, cpuMs: 60, intervalMs: 5 }),
    "busy",
  );
  r.eq(
    "half the wall time as CPU is not a stall (the process had the CPU)",
    classifyGap({ wallMs: 100, cpuMs: 50, intervalMs: 5 }),
    "busy",
  );
}

const report = (stalls: [number, number][], watchedMs: number): StallReport => ({
  stalls: stalls.map(([from, to]) => ({ from, to })),
  watchedMs,
  stalledMs: stalls.reduce((s, [a, b]) => s + (b - a), 0),
  busyWakes: 0,
});

function statChecks(r: UnitRecorder): void {
  r.eq("median of an odd count", median([5, 1, 3]), 3);
  r.eq("median of an even count", median([4, 1, 3, 2]), 2.5);
  r.eq("median of nothing", median([]), 0);
  const seq = [7, 3, 9];
  let i = 0;
  r.eq(
    "bestOf keeps the smallest of the runs",
    bestOf(3, () => seq[i++]!),
    3,
  );
  const m = measureCpu(() => {
    let s = 0;
    for (let k = 0; k < 1e6; k++) s += k;
    return s;
  });
  r.ok("measureCpu returns the value and non-negative times", m.value > 0 && m.cpu >= 0 && m.wall >= 0);
}

function disturbanceChecks(r: UnitRecorder): void {
  const ev = [
    { atS: 10, value: 0.02 },
    { atS: 12.3, value: 0.09 },
    { atS: 20, value: 0.31 },
    { atS: 30, value: 0.04 },
  ];
  // a late input at 11.9 s and a host stall over 19.6 .. 19.8 s; explained up to 0.5 s after, 0.1 s before
  const { clean, explained } = splitByDisturbance(
    ev,
    [
      { fromS: 11.9, toS: 11.9 },
      { fromS: 19.6, toS: 19.8 },
    ],
    0.5,
    0.1,
  );
  r.eq(
    "the corrections after a disturbance are explained, the others clean",
    [clean.map((e) => e.atS), explained.map((e) => e.atS)],
    [
      [10, 30],
      [12.3, 20],
    ],
  );
  r.eq("maxValue of the explained", maxValue(explained), 0.31);
  r.eq("maxValue of nothing", maxValue([]), 0);
  const edge = splitByDisturbance([{ atS: 5.6, value: 1 }], [{ fromS: 5, toS: 5 }], 0.5, 0.1);
  r.ok("just past the window is clean", edge.clean.length === 1 && edge.explained.length === 0);
  const before = splitByDisturbance([{ atS: 4.95, value: 1 }], [{ fromS: 5, toS: 5 }], 0.5, 0.1);
  r.ok("a clock a frame ahead of the disturbance still counts", before.explained.length === 1);
  // windows [4.9, 5.5] and [5.2, 5.8] overlap (0.9 s together), [8.9, 9.5] is apart (0.6 s): 1.5 s of a 10 s run
  const share = disturbedShare(
    [
      { fromS: 5, toS: 5 },
      { fromS: 5.3, toS: 5.3 },
      { fromS: 9, toS: 9 },
    ],
    0.5,
    0.1,
    10,
  );
  r.ok("the disturbed share merges overlapping windows", Math.abs(share - 0.15) < 1e-9);
  r.eq("a run with no disturbance is undisturbed", disturbedShare([], 0.5, 0.1, 10), 0);
  r.ok(
    "a window past the end of the run counts only up to it",
    Math.abs(disturbedShare([{ fromS: 9.9, toS: 9.9 }], 0.5, 0.1, 10) - 0.02) < 1e-9,
  );
}

function retryChecks(r: UnitRecorder): void {
  const h = (stalls: [number, number][], watchedMs: number) => hostHealthOf(report(stalls, watchedMs), 1000);
  r.eq(
    "host health: count, sum and the longest stall",
    [
      h(
        [
          [0, 30],
          [100, 190],
        ],
        60000,
      ).stalls,
      h(
        [
          [0, 30],
          [100, 190],
        ],
        60000,
      ).stalledMs,
      h(
        [
          [0, 30],
          [100, 190],
        ],
        60000,
      ).maxStallMs,
    ],
    [2, 120, 90],
  );
  r.ok("no stall: a failure is the code's (not played again)", !hostDisturbed(h([], 60000)));
  r.ok(
    "any recorded stall (20 ms+, under 1%): disturbed",
    hostDisturbed(
      h(
        [
          [0, 30],
          [5000, 5040],
        ],
        60000,
      ),
    ),
  );
  r.ok("one 60 ms stall: disturbed", hostDisturbed(h([[0, 60]], 60000)));
  r.ok("a 10 ms stall (shorter than the probe records) under 1%: not disturbed", !hostDisturbed(h([[0, 10]], 60000)));
  r.ok(
    "many short stalls adding up to 1% of the run: disturbed",
    hostDisturbed(
      h(
        Array.from({ length: 20 }, (_, i) => [i * 1000, i * 1000 + 30] as [number, number]),
        60000,
      ),
    ),
  );
  r.ok("no host record (a section that never ran): not disturbed", !hostDisturbed(undefined));
}

export function hostLoadSuites(): UnitSuite[] {
  return [
    { name: "unit: host load classify", run: classifyChecks },
    { name: "unit: host load stats", run: statChecks },
    { name: "unit: host load disturbances", run: disturbanceChecks },
    { name: "unit: host load retry gate", run: retryChecks },
  ];
}
