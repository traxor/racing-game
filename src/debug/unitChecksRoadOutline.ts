// unit: the road surface is clean: no ground stands in a road (track/clearRoad.ts), and where roads fork, merge or cross the
// edge lines follow the outside of both and meet (track/roadOutline.ts). Pure maths plus every menu map.
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Scene } from "@babylonjs/core/scene";
import { initPhysics } from "../core/Physics";
import { runSync } from "../core/slicing";
import { MAPS } from "../maps";
import type { MapDefinition } from "../maps/types";
import { buildBranch, mapToLap } from "../track/branches";
import { arrayGrid, clearRoadGen } from "../track/clearRoad";
import { edgeDepth, onAnyRoad, outsideRuns, runFrames, selfCrossings } from "../track/roadOutline";
import type { OutlineRoad } from "../track/roadOutline";
import { prepareTrack, Track } from "../track/Track";
import { newHit, roadSurfaceHeight, TrackSpline } from "../track/TrackSpline";
import { TunnelShape } from "../track/Tunnel";
import type { UnitContext, UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

/** The middle of the edge line, measured outward from the road edge (TrackBuilder.buildLines). */
const PAINT = -0.725;

function clearRoadChecks(r: UnitRecorder): void {
  const n = 41;
  const cell = 5;
  const road = new TrackSpline(
    [-60, -30, 0, 30, 60].map((x) => ({ x, y: 1, z: 0, halfWidth: 6, bank: 0 })),
    6,
    true,
  );
  const make = (h: number): Float32Array => new Float32Array(n * n).fill(h);
  const low = make(0.9);
  const clean = runSync(clearRoadGen(arrayGrid(low, n, -100, -100, cell), [road], 0.03));
  r.ok("ground under the road stays as it is", clean === 0 && low.every((h) => h === Math.fround(0.9)));
  const bumpy = make(0.9);
  const at = (x: number, z: number): number => Math.round((z + 100) / cell) * n + Math.round((x + 100) / cell);
  bumpy[at(0, 5)] = 2;
  bumpy[at(0, 60)] = 9; // a hill far from the road
  const before = bumpy.slice();
  runSync(clearRoadGen(arrayGrid(bumpy, n, -100, -100, cell), [road], 0.03));
  r.ok("a bump in the road is lowered under it", bumpy[at(0, 5)]! <= 0.98, bumpy[at(0, 5)]!.toFixed(2));
  r.eq("a hill beside the road is not touched", bumpy[at(0, 60)], 9);
  r.ok(
    "points are only ever lowered",
    bumpy.every((h, i) => h <= before[i]!),
  );
}

function runChecks(r: UnitRecorder): void {
  r.eq("no joining road: the runs as they were", outsideRuns([[0, 10]], null), [[0, 10]]);
  const depth = Float32Array.from([-1, -1, -1, -1, 1, 1, 1, -1, -1, -1]);
  r.eq("cut at the crossing point between two frames", outsideRuns([[0, 9]], depth), [
    [0, 3.5],
    [6.5, 9],
  ]);
  r.eq("slivers are dropped", outsideRuns([[0, 9]], depth, 3), [[0, 3.5]]);
  r.eq("frames of a fractional run", runFrames(1.5, 4), [1.5, 2, 3, 4]);
}

interface Line {
  /** Points along the drawn line. */
  pts: [number, number][];
  /** The ends that were cut by another road. */
  cut: [boolean, boolean];
  name: string;
}

/** The edge lines of a map's roads as drawn. */
function linesOf(main: TrackSpline, roads: ReturnType<typeof buildBranch>[]): Line[] {
  const out: Line[] = [];
  const add = (name: string, sp: TrackSpline, joins: OutlineRoad[], branch: boolean): void => {
    const K = sp.closed ? sp.count : sp.count - 1;
    for (const side of [-1, 1]) {
      const p = (i: number): [number, number] => {
        const k = sp.wrap(i);
        const l = side * (sp.hw[k]! + PAINT);
        return [sp.px[k]! + sp.rx[k]! * l, sp.pz[k]! + sp.rz[k]! * l];
      };
      const at = (f: number): [number, number] => {
        const i = Math.min(Math.floor(f), K - 1);
        const a = p(i);
        const b = p(i + 1);
        return [a[0] + (b[0] - a[0]) * (f - i), a[1] + (b[1] - a[1]) * (f - i)];
      };
      for (const [a, b] of outsideRuns([[0, K]], edgeDepth(sp, joins, side, PAINT, branch)))
        out.push({
          name: `${name} ${side < 0 ? "left" : "right"}`,
          pts: runFrames(a, b).map(at),
          cut: [branch || a > 0, branch || b < K],
        });
    }
  };
  const cross = selfCrossings(main).map((c) => ({ spline: main, ...c }));
  add("main", main, [...roads.map((b) => ({ spline: b.spline, from: b.from, to: b.to })), ...cross], false);
  for (const b of roads) add(b.id, b.spline, [{ spline: main }], true);
  return out;
}

const segDist = (x: number, z: number, a: [number, number], b: [number, number]): number => {
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  const t = Math.min(1, Math.max(0, ((x - a[0]) * dx + (z - a[1]) * dz) / (dx * dx + dz * dz || 1)));
  return Math.hypot(x - a[0] - dx * t, z - a[1] - dz * t);
};

function mapLines(map: MapDefinition): (r: UnitRecorder) => void {
  return (r) => {
    const main = new TrackSpline(map.controlPoints, map.halfWidth);
    const roads = (map.branches ?? []).map((s, i) => buildBranch(s, i, main, map.halfWidth));
    const lines = linesOf(main, roads);
    let worst = 0;
    let where = "";
    for (const l of lines) {
      for (const end of [0, 1] as const) {
        if (!l.cut[end]) continue;
        const [x, z] = l.pts[end ? l.pts.length - 1 : 0]!;
        let best = Infinity;
        for (const o of lines) {
          if (o === l) {
            // a loop between two passes of a crossing: its two ends meet
            const other = l.pts[end ? 0 : l.pts.length - 1]!;
            best = Math.min(best, Math.hypot(other[0] - x, other[1] - z));
          } else for (let i = 1; i < o.pts.length; i++) best = Math.min(best, segDist(x, z, o.pts[i - 1]!, o.pts[i]!));
        }
        if (best > worst) {
          worst = best;
          where = `${l.name} at ${x.toFixed(0)}, ${z.toFixed(0)}`;
        }
      }
    }
    r.ok(
      "every line cut at a junction meets another line (gap < 0.5 m)",
      worst < 0.5,
      `${worst.toFixed(2)} m ${where}`,
    );

    for (const b of roads) {
      const sp = b.spline;
      // a control point behind the one before it folds the road over itself
      let back = 0;
      for (let i = 0; i + 1 < sp.count; i++)
        for (const side of [-1, 1]) {
          const w0 = side * sp.hw[i]!;
          const w1 = side * sp.hw[i + 1]!;
          const dx = sp.px[i + 1]! + sp.rx[i + 1]! * w1 - sp.px[i]! - sp.rx[i]! * w0;
          const dz = sp.pz[i + 1]! + sp.rz[i + 1]! * w1 - sp.pz[i]! - sp.rz[i]! * w0;
          back = Math.max(back, -(dx * sp.tx[i]! + dz * sp.tz[i]!));
        }
      r.ok(`branch ${b.id}: the road never folds back on itself`, back <= 0.01, back.toFixed(2));
      // where the two surfaces overlap at the ends they are level
      const hits = [newHit()];
      let step = 0;
      for (const dir of [1, -1]) {
        for (let k = 0; k < sp.count / 2; k++) {
          const i = dir > 0 ? k : sp.count - 1 - k;
          let over = false;
          for (let q = -4; q <= 4; q++) {
            const l = (sp.hw[i]! * q) / 4;
            const n = main.roadHits(sp.px[i]! + sp.rx[i]! * l, sp.pz[i]! + sp.rz[i]! * l, main.maxHalfWidth, hits);
            if (n === 0 || Math.abs(hits[0]!.lateral) > hits[0]!.hw) continue;
            over = true;
            step = Math.max(step, Math.abs(sp.py[i]! + sp.ry[i]! * l - roadSurfaceHeight(hits[0]!, hits[0]!.lateral)));
          }
          if (!over) break;
        }
      }
      r.ok(`branch ${b.id}: level with the main road while they overlap (< 0.15 m)`, step < 0.15, step.toFixed(2));
    }
  };
}

/** The ground of every map as built: nothing of it stands above a road. */
function mapGround(map: MapDefinition): (r: UnitRecorder) => void {
  return (r) => {
    const p = runSync(prepareTrack(map));
    const N = map.terrain.resolution;
    const size = map.terrain.size;
    const grid = p.tiled ? p.tiled.grid(1) : arrayGrid(p.heights, N, -size / 2, -size / 2, size / (N - 1));
    // what a second pass still finds over the road surface itself (the first one left it 3 cm below)
    r.eq("ground samples above a road", runSync(clearRoadGen(grid, p.net.splines, 0)), 0);
    if (p.city)
      r.eq(
        "no lamp, tree or parked car stands in a road",
        p.city.props.filter((q) => onAnyRoad(p.net.splines, q.x, q.y, q.z)).length,
        0,
      );
  };
}

/** A branch beside a main-road tunnel has the same lap distances under an open sky: nothing there may count as the tunnel
 *  (the chase camera jumped beside the tube on Thames Reach: a grey screen). */
async function branchBesideTunnel(r: UnitRecorder, ctx: UnitContext): Promise<void> {
  let beside = 0;
  for (const map of MAPS.filter((m) => m.branches?.length && m.tunnels?.length)) {
    const scene = new Scene(ctx.engine);
    try {
      await initPhysics(scene, ctx.wasmBinary);
      const track = new Track(scene, map, { lite: true });
      const shape = new TunnelShape(track.spline, track.tunnels);
      let moved = 0;
      let tunnel = 0;
      let mainDepth = 0;
      for (const b of track.branchRoutes) {
        for (let s = 0; s < b.length; s += 4) {
          const f = b.spline.frame(s);
          const d = mapToLap(b, s);
          if (shape.tunnelAt(d) < 0) continue;
          beside++;
          const p = { x: f.x, y: f.y + 3, z: f.z };
          shape.clampInside(p);
          moved = Math.max(moved, Math.hypot(p.x - f.x, p.z - f.z));
          const n = track.nearest(new Vector3(f.x, f.y, f.z));
          tunnel = Math.max(tunnel, track.inTunnel(n.progress * track.length, n.piece));
          mainDepth = Math.max(mainDepth, track.inTunnel(d));
        }
      }
      r.ok(`${map.id}: the camera stays with a car on the branch`, moved === 0, moved.toFixed(1));
      r.eq(`${map.id}: a branch is never in the tunnel`, tunnel, 0);
      if (map.id === "thames-reach") r.ok("thames-reach: the main road beside it is", mainDepth === 1);
    } finally {
      scene.dispose();
    }
  }
  r.ok("at least one branch runs beside a tunnel", beside > 10, String(beside));
}

export const roadOutlineSuites: UnitSuite[] = [
  { name: "unit: clear road", run: clearRoadChecks },
  { name: "unit: road outline runs", run: runChecks },
  { name: "unit: a branch beside a tunnel", run: branchBesideTunnel },
  ...MAPS.map((m): UnitSuite => ({ name: `unit: road lines on ${m.id}`, run: mapLines(m) })),
  ...MAPS.map((m): UnitSuite => ({ name: `unit: ground under the road on ${m.id}`, run: mapGround(m) })),
];
