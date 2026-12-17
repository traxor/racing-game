// Finds scenery standing in the road: every render triangle of a map's track (ground, every terrain LOD, ice sheet, kerbs,
// tunnel rock, pads, ...) against the road ribbon's own triangles, branches included.
//   node scripts/run-ts.mjs scripts/probes/roadClip.ts [map,map|all] [--list]
// Per mesh kind: how many road samples it stands above, the highest, and where (lap metres / lateral). --list prints the spots.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import "../../src/babylonSideEffects";
import { ALL_MAPS, MAPS } from "../../src/maps";
import { Track } from "../../src/track/Track";
import { newHit } from "../../src/track/TrackSpline";

const ABOVE = 1.5; // m over the road: higher is an overpass, a portal or a sign, not ground in the road
const BIN = 4;

interface Tris {
  kind: string;
  p: Float32Array | number[];
  idx: ArrayLike<number>;
}
const worldTris = (m: Mesh, kind: string): Tris | null => {
  const pos = m.getVerticesData(VertexBuffer.PositionKind);
  const idx = m.getIndices();
  if (!pos || !idx) return null;
  const w = m.computeWorldMatrix(true).m;
  const p = new Float32Array(pos.length);
  for (let i = 0; i < pos.length; i += 3) {
    const [x, y, z] = [pos[i]!, pos[i + 1]!, pos[i + 2]!];
    p[i] = x * w[0]! + y * w[4]! + z * w[8]! + w[12]!;
    p[i + 1] = x * w[1]! + y * w[5]! + z * w[9]! + w[13]!;
    p[i + 2] = x * w[2]! + y * w[6]! + z * w[10]! + w[14]!;
  }
  return { kind, p, idx };
};

export default async function (ctx: { args: string[] }): Promise<void> {
  const list = ctx.args.includes("--list");
  const want = ctx.args.find((a) => !a.startsWith("--")) ?? "all";
  const maps = want === "all" ? MAPS : ALL_MAPS.filter((m) => want.split(",").includes(m.id));
  for (const map of maps) {
    const engine = new NullEngine();
    const scene = new Scene(engine);
    const track = new Track(scene, map, { colliders: false });
    const v = track.visuals;
    const isRoad = (m: Mesh): boolean => /^road\d*$/.test(m.name);
    const road: Tris[] = [];
    const others: Tris[] = [];
    for (const m of scene.meshes as Mesh[]) {
      if (!m.isVisible || m.name.startsWith("roadCollider")) continue;
      if (v.water === m) continue;
      const lod = /^terrain\d+_\d+_(\d)$/.exec(m.name);
      const kind = lod ? `terrain LOD ${lod[1]}` : m.name.replace(/[\d_.-]+$/, "");
      const t = worldTris(m, kind);
      if (!t) continue;
      if (isRoad(m)) road.push(t);
      else others.push(t);
    }
    // bins of the other triangles
    const bins = new Map<number, number[]>(); // key -> [mesh, tri, ...]
    const key = (ix: number, iz: number): number => (ix + 8192) * 16384 + (iz + 8192);
    // only bins the road touches
    const roadBins = new Set<number>();
    for (const r of road)
      for (let t = 0; t < r.idx.length; t++) {
        const i = r.idx[t]! * 3;
        const ix = Math.floor(r.p[i]! / BIN);
        const iz = Math.floor(r.p[i + 2]! / BIN);
        for (let a = -3; a <= 3; a++) for (let b = -3; b <= 3; b++) roadBins.add(key(ix + a, iz + b));
      }
    others.forEach((o, mi) => {
      for (let t = 0; t < o.idx.length; t += 3) {
        const [a, b, c] = [o.idx[t]! * 3, o.idx[t + 1]! * 3, o.idx[t + 2]! * 3];
        const x0 = Math.floor(Math.min(o.p[a]!, o.p[b]!, o.p[c]!) / BIN);
        const x1 = Math.floor(Math.max(o.p[a]!, o.p[b]!, o.p[c]!) / BIN);
        const z0 = Math.floor(Math.min(o.p[a + 2]!, o.p[b + 2]!, o.p[c + 2]!) / BIN);
        const z1 = Math.floor(Math.max(o.p[a + 2]!, o.p[b + 2]!, o.p[c + 2]!) / BIN);
        for (let ix = x0; ix <= x1; ix++)
          for (let iz = z0; iz <= z1; iz++) {
            const k = key(ix, iz);
            if (!roadBins.has(k)) continue;
            let l = bins.get(k);
            if (!l) bins.set(k, (l = []));
            l.push(mi, t);
          }
      }
    });
    interface Found {
      n: number;
      max: number;
      inMax: number;
      inAt: string;
      at: string;
      spots: Map<number, { h: number; lat: number }>;
    }
    const found = new Map<string, Found>();
    let samples = 0;
    const hits = [newHit()];
    const seen = new Set<string>();
    for (const r of road)
      for (let t = 0; t < r.idx.length; t += 3) {
        const [a, b, c] = [r.idx[t]! * 3, r.idx[t + 1]! * 3, r.idx[t + 2]! * 3];
        const D = 14;
        for (let u = 0; u <= D; u++)
          for (let w = 0; w <= D - u; w++) {
            const fu = u / D;
            const fw = w / D;
            const f0 = 1 - fu - fw;
            const x = r.p[a]! * f0 + r.p[b]! * fu + r.p[c]! * fw;
            const y = r.p[a + 1]! * f0 + r.p[b + 1]! * fu + r.p[c + 1]! * fw;
            const z = r.p[a + 2]! * f0 + r.p[b + 2]! * fu + r.p[c + 2]! * fw;
            samples++;
            const l = bins.get(key(Math.floor(x / BIN), Math.floor(z / BIN)));
            if (!l) continue;
            seen.clear();
            for (let q = 0; q < l.length; q += 2) {
              const o = others[l[q]!]!;
              const j = l[q + 1]!;
              const [A, B, C] = [o.idx[j]! * 3, o.idx[j + 1]! * 3, o.idx[j + 2]! * 3];
              const bx = o.p[B]! - o.p[A]!;
              const bz = o.p[B + 2]! - o.p[A + 2]!;
              const cx = o.p[C]! - o.p[A]!;
              const cz = o.p[C + 2]! - o.p[A + 2]!;
              const det = bx * cz - bz * cx;
              if (Math.abs(det) < 1e-9) continue;
              const px = x - o.p[A]!;
              const pz = z - o.p[A + 2]!;
              const s1 = (px * cz - pz * cx) / det;
              const s2 = (bx * pz - bz * px) / det;
              if (s1 < -1e-6 || s2 < -1e-6 || s1 + s2 > 1 + 1e-6) continue;
              const h = o.p[A + 1]! + (o.p[B + 1]! - o.p[A + 1]!) * s1 + (o.p[C + 1]! - o.p[A + 1]!) * s2 - y;
              if (h < 0.001 || h > ABOVE || seen.has(o.kind)) continue;
              seen.add(o.kind);
              let f = found.get(o.kind);
              if (!f) found.set(o.kind, (f = { n: 0, max: 0, at: "", inMax: 0, inAt: "", spots: new Map() }));
              f.n++;
              if (h > f.max || list || h > f.inMax) {
                const n = track.net.roadHits(x, z, track.net.maxHalfWidth + 2, hits);
                let best = hits[0]!;
                for (let i = 1; i < n; i++) if (Math.abs(hits[i]!.y - y) < Math.abs(best.y - y)) best = hits[i]!;
                const lap = n ? best.lap : -1;
                const lat = n ? best.lateral : 0;
                // well inside the lanes: not a curb, line or barrier at the road's own edge
                if (n && h > f.inMax && best.hw - Math.abs(lat) > 1) {
                  f.inMax = h;
                  f.inAt = `${lap.toFixed(0)} m, lateral ${lat.toFixed(1)} of ${best.hw.toFixed(1)}`;
                }
                if (h > f.max) {
                  f.max = h;
                  f.at = `${lap.toFixed(0)} m, lateral ${lat.toFixed(1)}`;
                }
                const k = Math.round(lap / 10) * 10;
                const s = f.spots.get(k);
                if (!s || s.h < h) f.spots.set(k, { h, lat });
              }
            }
          }
      }
    console.log(`${map.id} (${samples} samples)`);
    for (const [kind, f] of [...found].sort((p, q) => q[1].n - p[1].n)) {
      console.log(`   ${kind.padEnd(22)} ${((100 * f.n) / samples).toFixed(3).padStart(7)} %  max ${(f.max * 100).toFixed(1).padStart(6)} cm at ${f.at}${f.inMax > 0 ? ` | in the lanes ${(f.inMax * 100).toFixed(1)} cm at ${f.inAt}` : ""}`);
      if (list) console.log("      " + [...f.spots].sort((p, q) => p[0] - q[0]).map(([s, e]) => `${s}:${(e.h * 100).toFixed(0)}cm@${e.lat.toFixed(1)}`).join(" "));
    }
    scene.dispose();
    engine.dispose();
  }
}
