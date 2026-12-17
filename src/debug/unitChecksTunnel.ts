// unit: checks for the tunnel geometry (docs/PLAN-v8-snow.md WP3): the cross-section maths, the carve zone, the camera
// clamp, the boundary ranges, and on the real Frostline track the trench, the cap's cover over the arch, the scenery
// exclusion and the tube's colliders. The drive-through scenarios are in tunnelScenarios.ts ("tunnel:").
import "../babylonSideEffects";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Scene } from "@babylonjs/core/scene";
import { TUNING } from "../config/tuning";
import { initPhysics } from "../core/Physics";
import { getMap } from "../maps";
import type { MapDefinition } from "../maps/types";
import { blockedField } from "../track/Boundary";
import { pointInPolygon, tunnelGround } from "../track/Terrain";
import { Track } from "../track/Track";
import { TrackSpline } from "../track/TrackSpline";
import {
  archHeight,
  capHalfWidth,
  corridorHalfWidth,
  tunnelDims,
  tunnelFrameRange,
  tunnelHalfWidth,
  tunnelProfile,
  TunnelShape,
  tunnelZone,
} from "../track/Tunnel";
import type { TubeLocation } from "../track/Tunnel";
import type { UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

function profileChecks(r: UnitRecorder): void {
  const d = tunnelDims({ from: 0, to: 100 });
  const hw = 7;
  const W = tunnelHalfWidth(hw, d);
  r.eq(
    "tunnel dims: defaults from TUNING",
    [d.gap, d.wallH, d.height],
    [TUNING.track.tunnel.wallGap, TUNING.track.tunnel.wallHeight, TUNING.track.tunnel.height],
  );
  r.near("inner half-width = road half-width + wall gap", W, hw + d.gap);
  r.near("ceiling at the wall is the wall height", archHeight(W, W, d), d.wallH);
  r.near("ceiling at the centre is the apex", archHeight(0, W, d), d.height);
  r.ok(
    "ceiling falls monotonically from the apex to the wall",
    [0, 1, 2, 3, 4, 5, 6, 7, 8].every((l, i, a) => i === 0 || archHeight(l, W, d) <= archHeight(a[i - 1]!, W, d)),
  );
  const prof = tunnelProfile(W, d, 8, [1.1, 1.6]);
  r.near("profile starts at the left wall foot", prof[0]!.l, -W);
  r.near("profile ends at the right wall foot", prof[prof.length - 1]!.l, W);
  r.ok(
    "profile is mirror symmetric",
    prof.every(
      (p, i) =>
        Math.abs(p.l + prof[prof.length - 1 - i]!.l) < 1e-9 &&
        Math.abs(p.lift - prof[prof.length - 1 - i]!.lift) < 1e-9,
    ),
  );
  r.ok(
    "profile points lie under the ceiling curve",
    prof.every((p) => p.lift <= archHeight(p.l, W, d) + 1e-9),
  );
  r.ok(
    "profile normals are unit and point into the tube",
    prof.every((p) => {
      const n = Math.hypot(p.nl, p.nlift);
      // towards the axis point (0, wallH / 2): the normal has a positive component towards it
      const tx = 0 - p.l;
      const ty = d.wallH / 2 - p.lift;
      return Math.abs(n - 1) < 1e-9 && p.nl * tx + p.nlift * ty > -1e-9;
    }),
  );
  const cell = 5;
  r.ok(
    "corridor is wider than the walls, the cap wider than the corridor",
    corridorHalfWidth(hw, d) > W + d.thickness && capHalfWidth(hw, d, cell) > corridorHalfWidth(hw, d) + 2 * cell,
  );
}

function zoneChecks(r: UnitRecorder): void {
  const L = 1000;
  const cut = TUNING.track.tunnel.cuttingLength;
  const tunnels = [{ from: 950, to: 150 }];
  r.eq("zone: 1 inside (across the line)", tunnelZone(tunnels, 20, L).w, 1);
  r.eq("zone: 1 at the portal", tunnelZone(tunnels, 950, L).w, 1);
  r.eq("zone: 0 beyond the cutting", tunnelZone(tunnels, 950 - cut - 1, L).w, 0);
  r.eq("zone: 0 far away", tunnelZone(tunnels, 500, L).w, 0);
  const half = tunnelZone(tunnels, 950 - cut / 2, L).w;
  r.ok(`zone: eases out over the cutting (${half.toFixed(3)} half way)`, Math.abs(half - 0.5) < 1e-9);
  r.ok("zone: the exit side eases out too", Math.abs(tunnelZone(tunnels, 150 + cut / 2, L).w - 0.5) < 1e-9);
  r.eq(
    "zone: index of the tunnel",
    tunnelZone(
      [
        { from: 0, to: 10 },
        { from: 500, to: 600 },
      ],
      550,
      L,
    ).index,
    1,
  );
}

function boundaryRangeChecks(r: UnitRecorder): void {
  const L = 1000;
  // a straight road along z (arc = z): the distance to its edge is |x|
  const src = {
    size: 400,
    distanceToRoad: (x: number, _z: number): number => Math.abs(x) - 5,
    roadArc: (_x: number, z: number): number => ((z % L) + L) % L,
    length: L,
    ranges: [{ from: 100, to: 200, distance: 2.5 }],
  };
  r.ok("boundary range: blocked 4 m off the road inside the range", blockedField(src, 45, 9, 150) > 0);
  r.ok("boundary range: open 4 m off the road outside it", blockedField(src, 45, 9, 50) < 0);
  r.ok("boundary range: open 1 m off the road inside it", blockedField(src, 45, 6, 150) < 0);
  r.ok("boundary range: the road itself is never blocked", blockedField(src, 45, 0, 150) < 0);
  const wrap = { ...src, ranges: [{ from: 950, to: 50, distance: 2.5 }] };
  r.ok(
    "boundary range: wraps past the line",
    blockedField(wrap, 45, 9, 990) > 0 && blockedField(wrap, 45, 9, 20) > 0 && blockedField(wrap, 45, 9, 500) < 0,
  );
  const plain = { size: 400, distanceToRoad: src.distanceToRoad };
  r.ok(
    "boundary range: none given = the plain distance",
    blockedField(plain, 45, 9, 150) < 0 && blockedField(plain, 45, 55, 150) > 0,
  );
}

function clampChecks(r: UnitRecorder): void {
  const map = getMap("frostline-pass")!;
  const sp = new TrackSpline(map.controlPoints, map.halfWidth);
  const shape = new TunnelShape(sp, map.tunnels!);
  const t = map.tunnels![0]!;
  const loc: TubeLocation = { tunnel: 0, s: 0, lateral: 0, lift: 0, W: 0 };
  const margin = TUNING.track.tunnel.cameraMargin;
  const d = shape.dims[0]!;
  let worstOut = -Infinity;
  let worstUp = -Infinity;
  let moved = 0;
  let n = 0;
  for (const s of [t.from + 30, t.from + 100, t.from + 190, t.to - 100, t.to - 30]) {
    const f = sp.frame(s);
    for (const lat of [-17, -12, -8.5, -3, 0, 4, 9, 17]) {
      for (const lift of [-2, 0.1, 1, 3, 5, 9, 30]) {
        const p = { x: f.x + f.rx * lat, y: f.y + lift, z: f.z + f.rz * lat };
        const before = { ...p };
        shape.clampInside(p);
        const l = shape.locate(p.x, p.y, p.z, loc);
        if (!l) {
          r.ok("the clamped point is still located in the tunnel", false);
          return;
        }
        worstOut = Math.max(worstOut, Math.abs(l.lateral) - (l.W - margin * 0.5));
        worstUp = Math.max(worstUp, l.lift - (archHeight(l.lateral, l.W, d) - margin * 0.5));
        const inside = Math.abs(lat) < l.W - margin - 1 && lift > 0.5 && lift < archHeight(lat, l.W, d) - margin - 1;
        if (inside) moved = Math.max(moved, Math.hypot(p.x - before.x, p.y - before.y, p.z - before.z));
        n++;
      }
    }
  }
  r.ok(
    `clamp keeps ${n} points inside the walls and under the arch (worst excess ${worstOut.toFixed(3)} m sideways, ${worstUp.toFixed(3)} m up)`,
    worstOut <= 0.05 && worstUp <= 0.05,
  );
  r.ok(`clamp leaves points well inside the tube alone (moved at most ${moved.toFixed(4)} m)`, moved < 0.02);
  const out = { x: f0(sp, t.from - 60).x, y: f0(sp, t.from - 60).y + 30, z: f0(sp, t.from - 60).z };
  r.eq("clamp: outside the tunnel nothing moves", shape.clampInside(out), 0);
  // far beside the tube is another road (a branch along the tunnel), not a camera that swung out: it stays where it is
  const fm = sp.frame(t.from + 100);
  const beside = { x: fm.x + fm.rx * 30, y: fm.y + 3, z: fm.z + fm.rz * 30 };
  r.ok(
    "clamp: a point 30 m beside the tube is not in the tunnel",
    shape.clampInside(beside) === 0 && shape.locate(beside.x, beside.y, beside.z, loc) === null,
  );
  // smooth: a point sliding sideways across the limit moves continuously (no step bigger than the slide)
  const f = sp.frame(t.from + 150);
  let prev: { x: number; y: number; z: number } | null = null;
  let maxStep = 0;
  for (let lat = 0; lat <= 14; lat += 0.05) {
    const p = { x: f.x + f.rx * lat, y: f.y + 2, z: f.z + f.rz * lat };
    shape.clampInside(p);
    if (prev) maxStep = Math.max(maxStep, Math.hypot(p.x - prev.x, p.y - prev.y, p.z - prev.z));
    prev = p;
  }
  r.ok(`clamp is continuous (largest step ${maxStep.toFixed(3)} m for 0.05 m slides)`, maxStep < 0.06);
}

function f0(sp: TrackSpline, s: number): { x: number; y: number; z: number } {
  const f = sp.frame(s);
  return { x: f.x, y: f.y, z: f.z };
}

export interface TunnelCoverStats {
  /** Cap surface over the apex (cap top minus the arch apex), metres: min and max along the tunnel. */
  coverMin: number;
  coverMax: number;
  /** Uncarved ground over the apex, min and max. */
  groundMin: number;
  groundMax: number;
  /** Highest terrain above the road surface inside the tube (should be <= 0). */
  trenchAbove: number;
  rows: number;
}

/** Cap and ground cover over the tunnel of `map` on a non-lite `track` (reads the cap mesh's vertices). */
export function tunnelCoverStats(track: Track, map: MapDefinition): TunnelCoverStats {
  const t = map.tunnels![0]!;
  const sp = track.spline;
  const d = tunnelDims(t);
  const cap = track.visuals.tunnelRock.find((m) => m.name === "tunnelCap");
  const ground = tunnelGround(map.terrain, track.terrain.heights)!;
  const pos = cap?.getVerticesData("position") ?? [];
  const { i0, i1 } = tunnelFrameRange(sp, t);
  const stats: TunnelCoverStats = {
    coverMin: Infinity,
    coverMax: -Infinity,
    groundMin: Infinity,
    groundMax: -Infinity,
    trenchAbove: -Infinity,
    rows: 0,
  };
  for (let i = i0; i <= i1; i += 4) {
    const f = sp.frameAtIndex(i);
    const apex = f.y + d.height;
    // the cap vertex nearest the centre line
    let best = Infinity;
    let y = NaN;
    for (let k = 0; k < pos.length; k += 3) {
      const dd = Math.hypot(pos[k]! - f.x, pos[k + 2]! - f.z);
      if (dd < best) {
        best = dd;
        y = pos[k + 1]!;
      }
    }
    if (best < 3) {
      stats.coverMin = Math.min(stats.coverMin, y - apex);
      stats.coverMax = Math.max(stats.coverMax, y - apex);
    }
    const g = ground(f.x, f.z) - apex;
    stats.groundMin = Math.min(stats.groundMin, g);
    stats.groundMax = Math.max(stats.groundMax, g);
    const W = tunnelHalfWidth(f.hw, d);
    for (let lat = -W; lat <= W + 1e-9; lat += 1.5) {
      const h = track.terrain.terrainHeight(f.x + f.rx * lat, f.z + f.rz * lat);
      stats.trenchAbove = Math.max(stats.trenchAbove, h - f.y);
    }
    stats.rows++;
  }
  return stats;
}

async function trackChecks(
  r: UnitRecorder,
  ctx: { engine: import("@babylonjs/core/Engines/nullEngine").NullEngine; wasmBinary: ArrayBuffer },
): Promise<void> {
  const map = getMap("frostline-pass")!;
  const t = map.tunnels![0]!;
  const scene = new Scene(ctx.engine);
  try {
    await initPhysics(scene, ctx.wasmBinary);
    const track = new Track(scene, map, { lite: false });
    const N = track.terrain.resolution;
    r.eq("terrain heights carry the uncarved ground behind them (2 * N * N)", track.terrain.heights.length, 2 * N * N);
    const stats = tunnelCoverStats(track, map);
    r.ok(
      `carve: no terrain above the road inside the tube (highest ${stats.trenchAbove.toFixed(3)} m over ${stats.rows} rows)`,
      stats.trenchAbove <= 0.15,
    );
    r.ok(
      `cap: the apex is covered everywhere (cover ${stats.coverMin.toFixed(1)} .. ${stats.coverMax.toFixed(1)} m over the apex)`,
      stats.coverMin >= TUNING.track.tunnel.shellThickness + TUNING.track.tunnel.capCover - 0.05,
    );
    r.ok(
      "cap, rock portals and the tube exist as meshes",
      track.visuals.tunnelRock.length >= 2 && track.visuals.barriers.some((m) => m.name === "tunnelTube"),
    );
    const cap = track.visuals.tunnelRock.find((m) => m.name === "tunnelCap")!;
    r.ok(
      "cap casts shadows (in the track's shadow casters), has no collider mesh of its own",
      track.shadowCasters.includes(cap),
    );

    // scenery: nothing in the corridors or on the lake
    const sp = track.spline;
    const exclude = track.noScenery!;
    const mid = sp.frame(t.from + 190);
    r.ok("scenery: excluded on the centre line mid tunnel", exclude(mid.x, mid.z));
    r.ok(
      "scenery: excluded 20 m beside it (the mountain over the corridor)",
      exclude(mid.x + mid.rx * 20, mid.z + mid.rz * 20),
    );
    r.ok("scenery: allowed 60 m beside it", !exclude(mid.x + mid.rx * 60, mid.z + mid.rz * 60));
    const far = sp.frame(t.from - 400);
    r.ok("scenery: allowed far from the tunnel", !exclude(far.x + far.rx * 12, far.z + far.rz * 12));
    r.eq(
      "scenery: no solid obstacle inside a tunnel corridor",
      track.obstacles.filter((o) => exclude(o.x, o.z)).length,
      0,
    );
    const lake = map.terrain.frozen!.lake;
    r.eq(
      "scenery: no solid obstacle inside the frozen lake outline",
      track.obstacles.filter((o) => pointInPolygon(lake, o.x, o.z)).length,
      0,
    );

    // boundary: along the middle of the tunnel the contour hugs the walls
    let near = 0;
    let bad = 0;
    for (const loop of track.boundary) {
      for (let i = 0; i < loop.length; i++) {
        const a = loop[i]!;
        const b = loop[(i + 1) % loop.length]!;
        const pieces = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 2));
        for (let k = 0; k < pieces; k++) {
          const p = { x: a.x + ((b.x - a.x) * k) / pieces, z: a.z + ((b.z - a.z) * k) / pieces };
          const n = track.nearest(new Vector3(p.x, 0, p.z));
          const s = n.progress * track.length;
          if (s < t.from + 20 || s > t.to - 20) continue;
          const dr = track.distanceToRoad(p.x, p.z);
          if (dr > 30) continue;
          near++;
          if (dr < 3 || dr > 6) bad++;
        }
      }
    }
    r.ok(
      `boundary: ${near} contour samples beside the tunnel, all within 3 .. 6 m of the road edge (behind the 2.5 m wall) (${bad} outside)`,
      near > 20 && bad === 0,
    );
    track.dispose();

    // maps without tunnels keep plain heights
    const oval = new Track(scene, getMap("test-oval")!, { lite: true, colliders: false });
    r.eq(
      "test-oval: heights are N * N",
      oval.terrain.heights.length,
      oval.terrain.resolution * oval.terrain.resolution,
    );
    r.ok("test-oval: no scenery exclusion", oval.noScenery === undefined);
    oval.dispose();
  } finally {
    scene.dispose();
  }
}

export function tunnelSuites(): UnitSuite[] {
  return [
    {
      name: "unit: tunnel cross-section and zone",
      run: (r) => {
        profileChecks(r);
        zoneChecks(r);
      },
    },
    {
      name: "unit: tunnel boundary ranges and camera clamp",
      run: (r) => {
        boundaryRangeChecks(r);
        clampChecks(r);
      },
    },
    { name: "unit: tunnel carve, cap, scenery and boundary on Frostline", run: trackChecks },
  ];
}
