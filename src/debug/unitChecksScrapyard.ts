// unit: Scrapyard (src/maps/scrapyardArena.ts, docs/PLAN-v40-battle-arena.md WP2): the layout rules of a battle arena map. Spawns are
// clear and face in, no item stands on a ramp, in its flight path or in cover, the floor is there under everything, every piece
// of cover can be reached from every spawn, the placement helper agrees with the road frame, the crane drops clear.
import { Scene } from "@babylonjs/core/scene";
import { initPhysics } from "../core/Physics";
import { MAPS, getMap } from "../maps";
import {
  SCRAPYARD,
  SCRAPYARD_COVER,
  SCRAPYARD_HALF,
  SCRAPYARD_RING_R,
  SCRAPYARD_SPEC,
  scrapyardAt,
} from "../maps/scrapyardArena";
import type { SetPieceSpec } from "../maps/types";
import { rampExtent, rampLocalToWorld } from "../track/rampFlight";
import { Track } from "../track/Track";
import type { UnitContext, UnitSuite } from "./unitChecks";
import type { UnitRecorder } from "./unitRecorder";

/** Distance (m) from (px, pz) to a solid piece's footprint, 0 inside it. */
function distToPiece(px: number, pz: number, p: SetPieceSpec): number {
  if (p.kind === "cylinder") return Math.max(0, Math.hypot(px - p.x, pz - p.z) - p.r);
  if (p.kind !== "box") return Infinity;
  const h = p.heading ?? 0;
  const dx = px - p.x;
  const dz = pz - p.z;
  const u = dx * Math.cos(h) - dz * Math.sin(h); // across (the box's w)
  const v = dx * Math.sin(h) + dz * Math.cos(h); // along (its d)
  const ex = Math.max(0, Math.abs(u) - p.w / 2);
  const ez = Math.max(0, Math.abs(v) - p.d / 2);
  return Math.hypot(ex, ez);
}
const solids = (): SetPieceSpec[] =>
  SCRAPYARD_COVER.filter((p) => (p.kind === "box" || p.kind === "cylinder") && p.solid);
const nearestCover = (x: number, z: number): number => Math.min(...solids().map((p) => distToPiece(x, z, p)));

function listing(r: UnitRecorder): void {
  r.ok("an arena map: the arena spec is the map's", SCRAPYARD.arena === SCRAPYARD_SPEC);
  r.ok("not in the race menu", !MAPS.some((m) => m.id === "scrapyard") && getMap("scrapyard") === SCRAPYARD);
  r.eq("defaults: 3 lives, 3:00", [SCRAPYARD_SPEC.defaultLives, SCRAPYARD_SPEC.defaultDurationS], [3, 180]);
  r.eq(
    "no dummies, no boost pads, no laps to speak of",
    [SCRAPYARD.dummies.length, SCRAPYARD.boostPads.length],
    [0, 0],
  );
  r.ok("12 spawns", SCRAPYARD_SPEC.spawns.length === 12);
  r.eq(
    "one crane",
    SCRAPYARD.events?.map((e) => e.kind),
    ["crane"],
  );
  r.eq("floor: a 160 m square", SCRAPYARD_SPEC.bounds, {
    minX: -SCRAPYARD_HALF,
    maxX: SCRAPYARD_HALF,
    minZ: -SCRAPYARD_HALF,
    maxZ: SCRAPYARD_HALF,
  });
}

function spawns(r: UnitRecorder): void {
  const sp = SCRAPYARD_SPEC.spawns;
  const b = SCRAPYARD_SPEC.bounds;
  r.ok(
    "spawns inside the bounds",
    sp.every((p) => p.x > b.minX + 4 && p.x < b.maxX - 4 && p.z > b.minZ + 4 && p.z < b.maxZ - 4),
  );
  r.ok(
    "spawns on the ring road",
    sp.every((p) => Math.abs(Math.hypot(p.x, p.z) - SCRAPYARD_RING_R) < 1),
  );
  r.ok(
    "spawn headings face the middle",
    sp.every((p) => {
      let d = Math.abs(p.heading - Math.atan2(-p.x, -p.z)) % (2 * Math.PI);
      if (d > Math.PI) d = 2 * Math.PI - d;
      return d < 0.01;
    }),
  );
  let minGap = Infinity;
  for (let i = 0; i < sp.length; i++)
    for (let j = i + 1; j < sp.length; j++)
      minGap = Math.min(minGap, Math.hypot(sp[i]!.x - sp[j]!.x, sp[i]!.z - sp[j]!.z));
  r.range("spawns at least 20 m apart (m)", minGap, 20, Infinity);
  r.range("spawns clear of cover (m)", Math.min(...sp.map((p) => nearestCover(p.x, p.z))), 10, Infinity);
}

/** Corner points of a ramp's footprint, plus the 25 m flight past a kicker's lip. */
function rampBox(tr: Track, i: number): { pts: [number, number][]; fly: [number, number][] } {
  const fr = tr.rampFrames[i]!;
  const [a0, a1] = rampExtent(fr.spec);
  const hw = fr.spec.width / 2;
  const at = (a: number, l: number): [number, number] => {
    const p = rampLocalToWorld(fr, a, l, 0);
    return [p[0], p[2]];
  };
  const pts: [number, number][] = [at(a0, -hw), at(a0, hw), at(a1, hw), at(a1, -hw)];
  const fly: [number, number][] =
    fr.spec.kind === "kicker" ? [at(a1, -hw), at(a1, hw), at(a1 + 25, hw), at(a1 + 25, -hw)] : [];
  return { pts, fly };
}
const inQuad = (x: number, z: number, q: [number, number][], margin: number): boolean => {
  // convex quad (a rectangle): inside when on the inner side of every edge, `margin` metres widened
  let sign = 0;
  for (let k = 0; k < 4; k++) {
    const [ax, az] = q[k]!;
    const [bx, bz] = q[(k + 1) % 4]!;
    const len = Math.hypot(bx - ax, bz - az) || 1;
    const cross = ((bx - ax) * (z - az) - (bz - az) * (x - ax)) / len;
    if (sign === 0 && Math.abs(cross) > 1e-9) sign = Math.sign(cross);
    if (cross * sign < -margin) return false;
  }
  return true;
};

async function layout(r: UnitRecorder, ctx: UnitContext): Promise<void> {
  const scene = new Scene(ctx.engine);
  try {
    await initPhysics(scene, ctx.wasmBinary);
    const tr = new Track(scene, SCRAPYARD, { lite: true });
    // the placement helper agrees with the road frame (and its sense: lateral + = the middle)
    let worst = 0;
    for (const [x, z] of [
      [0, 0],
      [30, 10],
      [-28, -10],
      [-40, 55],
      [50, -35],
      [-68, 68],
      [0, 30],
    ] as const) {
      const pl = scrapyardAt(x, z);
      const s = tr.spotAt(pl.distance, pl.lateral);
      worst = Math.max(worst, Math.hypot(s.position.x - x, s.position.z - z));
    }
    r.range("scrapyardAt agrees with Track.spotAt (m)", worst, 0, 0.6);
    r.eq("no gates on an arena", tr.checkpoints.length, 0);
    const b = SCRAPYARD_SPEC.bounds;
    const ramps = tr.rampFrames.map((_, i) => rampBox(tr, i));
    // item boxes and repair kits
    const spots = [
      ...tr.pickupSpots.map((p, i) => ({ what: `box ${i}`, x: p.x, z: p.z })),
      ...tr.repairKitSpots.map((p, i) => ({ what: `kit ${i}`, x: p.x, z: p.z })),
    ];
    r.ok(
      "items: 14 boxes (2 rows of 3, 8 singles) and 4 kits",
      tr.pickupSpots.length === 14 && tr.repairKitSpots.length === 4,
    );
    r.ok(
      "items inside the floor, 5 m off the wall",
      spots.every((s) => s.x > b.minX + 5 && s.x < b.maxX - 5 && s.z > b.minZ + 5 && s.z < b.maxZ - 5),
    );
    r.range("items clear of cover (m)", Math.min(...spots.map((s) => nearestCover(s.x, s.z))), 3, Infinity);
    const onRamp = spots.filter((s) =>
      ramps.some((q) => inQuad(s.x, s.z, q.pts, 2) || (q.fly.length > 0 && inQuad(s.x, s.z, q.fly, 2))),
    );
    r.eq(
      "no item on a ramp or in a kicker's flight path",
      onRamp.map((s) => s.what),
      [],
    );
    let kitGap = Infinity;
    const kits = tr.repairKitSpots;
    for (let i = 0; i < kits.length; i++)
      for (let j = i + 1; j < kits.length; j++)
        kitGap = Math.min(kitGap, Math.hypot(kits[i]!.x - kits[j]!.x, kits[i]!.z - kits[j]!.z));
    r.range("repair kits at least 60 m apart (m)", kitGap, 60, Infinity);
    // ramps: inside the floor, clear of cover and of each other
    r.ok(
      "ramps inside the floor",
      ramps.every((q) => q.pts.every(([x, z]) => x > b.minX + 6 && x < b.maxX - 6 && z > b.minZ + 6 && z < b.maxZ - 6)),
    );
    r.range(
      "ramps clear of cover (m)",
      Math.min(...ramps.flatMap((q) => [...q.pts, ...q.fly].map(([x, z]) => nearestCover(x, z)))),
      1.5,
      Infinity,
    );
    // the floor: terrain under every point of a grid (the ramps' tops excepted) within 10 cm of the road
    let off = 0;
    let n = 0;
    for (let x = b.minX + 2; x <= b.maxX - 2; x += 8)
      for (let z = b.minZ + 2; z <= b.maxZ - 2; z += 8) {
        if (ramps.some((q) => inQuad(x, z, q.pts, 2))) continue;
        n++;
        off = Math.max(off, Math.abs(tr.heightAt(x, z)));
      }
    r.range(`the floor is flat under ${n} sample points (max |height|, m)`, off, 0, 0.1);
  } finally {
    scene.dispose();
  }
}

/** Every piece of cover can be reached: a flood fill on a 1.5 m grid with the cars' half width round every solid. */
function reachability(r: UnitRecorder): void {
  const b = SCRAPYARD_SPEC.bounds;
  const cell = 1.5;
  const nx = Math.ceil((b.maxX - b.minX) / cell);
  const nz = Math.ceil((b.maxZ - b.minZ) / cell);
  const clearance = 1.2;
  const pieces = solids();
  const blocked = new Uint8Array(nx * nz);
  const cx = (i: number): number => b.minX + (i + 0.5) * cell;
  const cz = (j: number): number => b.minZ + (j + 0.5) * cell;
  for (let i = 0; i < nx; i++)
    for (let j = 0; j < nz; j++)
      blocked[i * nz + j] = pieces.some((p) => distToPiece(cx(i), cz(j), p) < clearance) ? 1 : 0;
  const idx = (x: number, z: number): number => Math.floor((x - b.minX) / cell) * nz + Math.floor((z - b.minZ) / cell);
  const seen = new Uint8Array(nx * nz);
  const s0 = SCRAPYARD_SPEC.spawns[0]!;
  const stack = [idx(s0.x, s0.z)];
  seen[stack[0]!] = 1;
  while (stack.length > 0) {
    const c = stack.pop()!;
    const i = Math.floor(c / nz);
    const j = c % nz;
    for (const [di, dj] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ] as const) {
      const ni = i + di;
      const nj = j + dj;
      if (ni < 0 || nj < 0 || ni >= nx || nj >= nz) continue;
      const k = ni * nz + nj;
      if (!seen[k] && !blocked[k]) {
        seen[k] = 1;
        stack.push(k);
      }
    }
  }
  r.ok(
    "every spawn is in the one open area",
    SCRAPYARD_SPEC.spawns.every((p) => seen[idx(p.x, p.z)] === 1),
  );
  const unreachable = pieces.filter((p) => {
    // a free reachable cell within 3 m of the piece
    for (let i = 0; i < nx; i++)
      for (let j = 0; j < nz; j++) if (seen[i * nz + j] && distToPiece(cx(i), cz(j), p) < 3) return false;
    return true;
  });
  r.eq("every piece of cover can be reached", unreachable.length, 0);
  let open = 0;
  for (let k = 0; k < seen.length; k++) open += seen[k]!;
  r.range("most of the floor is open (share)", open / (nx * nz), 0.8, 1);
}

function crane(r: UnitRecorder): void {
  const ev = SCRAPYARD.events![0]!;
  if (ev.kind !== "crane") return;
  const b = SCRAPYARD_SPEC.bounds;
  const pts = ev.slots.map((s) => {
    // road frame -> world: the helper's inverse for the ring (angle from the distance, radius from the lateral)
    const total = 2 * Math.PI * SCRAPYARD_RING_R;
    const a = (s.distance / total) * 2 * Math.PI;
    const rad = SCRAPYARD_RING_R - s.lateral;
    return { x: rad * Math.sin(a), z: rad * Math.cos(a) };
  });
  r.ok(
    "crane slots inside the floor",
    pts.every((p) => Math.abs(p.x) < b.maxX - 10 && Math.abs(p.z) < b.maxZ - 10),
  );
  r.range("crane slots clear of cover (m)", Math.min(...pts.map((p) => nearestCover(p.x, p.z))), 6, Infinity);
  r.range("the two slots 40 m+ apart (m)", Math.hypot(pts[0]!.x - pts[1]!.x, pts[0]!.z - pts[1]!.z), 40, Infinity);
  r.ok("lethal with a warning", ev.lethal && ev.warnS >= 2);
}

export function scrapyardSuites(): UnitSuite[] {
  return [
    { name: "unit: scrapyard listing and spec", run: listing },
    { name: "unit: scrapyard spawns", run: spawns },
    { name: "unit: scrapyard items, ramps and floor", run: layout },
    { name: "unit: scrapyard cover reachable", run: reachability },
    { name: "unit: scrapyard crane drops clear", run: crane },
  ];
}
