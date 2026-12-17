// Unit suite: the sliced refresh schedule of the car reflection cube (effects/probeSlices.ts). Pure logic.
import { cycleFrames, probeSlice } from "../effects/probeSlices";
import type { UnitRecorder } from "./unitRecorder";
import type { UnitSuite } from "./unitChecks";

function scheduleChecks(r: UnitRecorder): void {
  for (const every of [1, 2, 3, 4, 5, 6, 9]) {
    const n = cycleFrames(every);
    r.ok(`cycle of every ${every} is never longer than asked`, n <= Math.min(6, every), String(n));
    for (let cycle = 0; cycle < 2; cycle++) {
      const seen: number[] = [];
      let max = 0;
      let min = 9;
      for (let i = 0; i < n; i++) {
        const s = probeSlice(cycle * n + i, every);
        seen.push(...s.faces);
        max = Math.max(max, s.faces.length);
        min = Math.min(min, s.faces.length);
        r.eq(`every ${every} slice ${i} start flag`, s.start, i === 0);
        r.eq(`every ${every} slice ${i} end flag`, s.end, i === n - 1);
        r.ok(
          `every ${every} slice ${i} faces ascending`,
          s.faces.every((f, k) => k === 0 || s.faces[k - 1]! < f),
        );
        if (i < n - 1) r.ok(`every ${every} slice ${i}: face 5 not before the end`, !s.faces.includes(5));
        else r.ok(`every ${every} final slice holds face 5 last`, s.faces[s.faces.length - 1] === 5);
      }
      r.eq(`every ${every} cycle ${cycle} draws each face once`, seen.slice().sort().join(","), "0,1,2,3,4,5");
      r.ok(`every ${every} slices are even`, max - min <= 1, `${min}..${max}`);
    }
  }
  r.eq("every 3 is two faces per frame", [0, 1, 2].map((i) => probeSlice(i, 3).faces.length).join(","), "2,2,2");
  r.eq("every 1 draws all faces at once", probeSlice(7, 1).faces.join(","), "0,1,2,3,4,5");
  r.eq(
    "every 3: up and down never share a slice",
    [0, 1, 2].some((i) => {
      const f = probeSlice(i, 3).faces;
      return f.includes(2) && f.includes(3);
    }),
    false,
  );
  r.eq("every 0.4 and NaN fall back to one cycle frame", `${cycleFrames(0.4)}${cycleFrames(NaN)}`, "11");
  r.eq("a negative frame counter still lands in the cycle", probeSlice(-1, 3).end, true);
}

export function probeSliceSuites(): UnitSuite[] {
  return [{ name: "unit: probe slices", run: scheduleChecks }];
}
