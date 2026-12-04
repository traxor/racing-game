// Design helper for road DSL maps: closes the loop (solves two straights), prints stats and writes a PNG.
//   node scripts/run-ts.mjs scripts/probes/dsl-tool.ts <designModulePath> <outPng>
// The design module exports { spec: RoadSpec, free: [number, number], halfWidth: number }.
import { writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { buildRoad, closureError, roadLength } from "../../src/maps/roadDsl";
import type { RoadSegment, RoadSpec } from "../../src/maps/roadDsl";
import type { ControlPoint, MapDefinition } from "../../src/maps/types";
import { TrackSpline } from "../../src/track/TrackSpline";

const DEG = Math.PI / 180;

function crc32(buf: Buffer): number {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]!;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(w: number, h: number, rgb: Uint8Array): Buffer {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    Buffer.from(rgb.buffer, y * w * 3, w * 3).copy(raw, y * (w * 3 + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

export default async function (ctx: { args: string[] }): Promise<void> {
  const [designPath, out] = ctx.args;
  const mod = await import(/* @vite-ignore */ "/" + designPath!.replace(/^\.?\//, ""));
  let hw: number = mod.halfWidth;
  let pts: ControlPoint[];
  if (mod.MAP) {
    const m: MapDefinition = mod.MAP;
    pts = m.controlPoints;
    hw = m.halfWidth;
    console.log(`map ${m.id}: ${pts.length} control points, bridges ${JSON.stringify(m.bridges ?? [])}`);
  } else {
    // Lobes: each starts and ends at the DSL origin (a crossover at the origin), so each is closed on its
    // own by adjusting two of its straights (the end position is linear in them).
    const lobes: { heading: number; segments: RoadSegment[]; free: [number, number] }[] = mod.lobes;
    const segs: RoadSegment[] = [];
    for (const lobe of lobes) {
      const sub: RoadSpec = { heading: lobe.heading, segments: lobe.segments };
      const e = closureError(sub);
      const [a, b] = lobe.free;
      const hAt = (idx: number): number => {
        let h = lobe.heading * DEG;
        for (let i = 0; i < idx; i++) {
          const sg = lobe.segments[i]!;
          if ("turn" in sg) h += sg.turn * DEG;
        }
        return h;
      };
      const ha = hAt(a);
      const hb = hAt(b);
      const m11 = Math.sin(ha);
      const m12 = Math.sin(hb);
      const m21 = Math.cos(ha);
      const m22 = Math.cos(hb);
      const det = m11 * m22 - m12 * m21;
      const da = (-e.dx * m22 + e.dz * m12) / det;
      const db = (-m11 * e.dz + m21 * e.dx) / det;
      const sa = lobe.segments[a] as { straight: number };
      const sb = lobe.segments[b] as { straight: number };
      console.log(`lobe: straight[${a}] ${sa.straight} -> ${(sa.straight + da).toFixed(2)}, straight[${b}] ${sb.straight} -> ${(sb.straight + db).toFixed(2)}`);
      sa.straight += da;
      sb.straight += db;
      if (sa.straight < 10 || sb.straight < 10) console.log("  WARNING: a straight became too short/negative");
      segs.push(...lobe.segments);
    }
    const spec: RoadSpec = { ...(mod.extra as Partial<RoadSpec>), heading: lobes[0]!.heading, segments: segs };
    const e2 = closureError(spec);
    console.log(`closure: dx ${e2.dx.toFixed(4)} dz ${e2.dz.toFixed(4)} dh ${(e2.dh / DEG).toFixed(4)}; length ${roadLength(segs).toFixed(1)}`);
    console.log("lobe lengths " + lobes.map((l) => roadLength(l.segments).toFixed(1)).join(", "));
    console.log("segments " + JSON.stringify(segs.map((q) => ("straight" in q ? Math.round(q.straight * 10) / 10 : [q.turn, q.radius]))));

    pts = buildRoad(spec);
  }
  const sp = new TrackSpline(pts, hw);
  console.log(`control points ${pts.length}, spline length ${sp.length.toFixed(1)} frames ${sp.count}`);
  let minR = Infinity;
  let minRs = 0;
  let maxGrade = 0;
  let maxGradeS = 0;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < sp.count; i++) {
    const r = 1 / Math.max(1e-9, Math.abs(sp.curvature[i]!));
    if (r < minR) {
      minR = r;
      minRs = i * sp.ds;
    }
    const j = (i + 5) % sp.count;
    const g = (sp.py[j]! - sp.py[i]!) / (5 * sp.ds);
    if (Math.abs(g) > maxGrade) {
      maxGrade = Math.abs(g);
      maxGradeS = i * sp.ds;
    }
    minY = Math.min(minY, sp.py[i]!);
    maxY = Math.max(maxY, sp.py[i]!);
  }
  console.log(`min radius ${minR.toFixed(1)} m at s=${minRs.toFixed(0)}; max grade ${(maxGrade * 100).toFixed(1)}% at s=${maxGradeS.toFixed(0)}; y ${minY.toFixed(1)}..${maxY.toFixed(1)}`);
  let maxBank = 0;
  for (let i = 0; i < sp.count; i++) maxBank = Math.max(maxBank, Math.abs(sp.bank[i]!));
  console.log(`max bank ${maxBank.toFixed(3)} rad`);

  // crossings / near passes
  const near: { s1: number; s2: number; d: number; dy: number }[] = [];
  const step = 3;
  for (let i = 0; i < sp.count; i += step) {
    for (let j = i + step; j < sp.count; j += step) {
      let gap = (j - i) * sp.ds;
      gap = Math.min(gap, sp.length - gap);
      if (gap < 120) continue;
      const d = Math.hypot(sp.px[i]! - sp.px[j]!, sp.pz[i]! - sp.pz[j]!);
      if (d < 2 * hw + 36) near.push({ s1: i * sp.ds, s2: j * sp.ds, d, dy: sp.py[j]! - sp.py[i]! });
    }
  }
  // reduce to clusters
  near.sort((p, q) => p.d - q.d);
  const shown: typeof near = [];
  for (const n of near) {
    if (shown.some((m) => Math.abs(m.s1 - n.s1) < 150 && Math.abs(m.s2 - n.s2) < 150)) continue;
    shown.push(n);
    if (shown.length >= 8) break;
  }
  for (const n of shown) console.log(`near pass: s ${n.s1.toFixed(0)} vs ${n.s2.toFixed(0)}  horizontal ${n.d.toFixed(1)} m  dy ${n.dy.toFixed(1)} m`);

  // png
  const W = 1100;
  const H = 900;
  let x0 = Infinity;
  let x1 = -Infinity;
  let z0 = Infinity;
  let z1 = -Infinity;
  for (let i = 0; i < sp.count; i++) {
    x0 = Math.min(x0, sp.px[i]!);
    x1 = Math.max(x1, sp.px[i]!);
    z0 = Math.min(z0, sp.pz[i]!);
    z1 = Math.max(z1, sp.pz[i]!);
  }
  const scale = Math.min((W - 80) / (x1 - x0), (H - 80) / (z1 - z0));
  console.log(`bbox x ${x0.toFixed(0)}..${x1.toFixed(0)} z ${z0.toFixed(0)}..${z1.toFixed(0)}  (${(x1 - x0).toFixed(0)} x ${(z1 - z0).toFixed(0)} m)`);
  const img = new Uint8Array(W * H * 3).fill(240);
  const put = (px: number, py: number, r: number, g: number, bl: number): void => {
    if (px < 0 || py < 0 || px >= W || py >= H) return;
    const o = (py * W + px) * 3;
    img[o] = r;
    img[o + 1] = g;
    img[o + 2] = bl;
  };
  const disc = (cx: number, cy: number, rad: number, r: number, g: number, b: number): void => {
    for (let dy = -rad; dy <= rad; dy++) for (let dx = -rad; dx <= rad; dx++) if (dx * dx + dy * dy <= rad * rad) put(Math.round(cx + dx), Math.round(cy + dy), r, g, b);
  };
  const toPx = (x: number, z: number): [number, number] => [40 + (x - x0) * scale, H - 40 - (z - z0) * scale];
  for (let i = 0; i < sp.count; i++) {
    const [px, py] = toPx(sp.px[i]!, sp.pz[i]!);
    const t = (sp.py[i]! - minY) / Math.max(1, maxY - minY);
    disc(px, py, Math.max(2, Math.round(hw * scale)), Math.round(60 + 195 * t), Math.round(120 - 60 * Math.abs(t - 0.5)), Math.round(255 - 200 * t));
  }
  const [sx, sy] = toPx(sp.px[0]!, sp.pz[0]!);
  disc(sx, sy, 6, 0, 0, 0);
  // heading arrow from start
  for (let k = 0; k < 40; k++) put(Math.round(sx + Math.sin(sp.heading[0]!) * k), Math.round(sy - Math.cos(sp.heading[0]!) * k), 0, 0, 0);
  // s markers every 250 m (black dots) so positions can be read off
  for (let s = 250; s < sp.length; s += 250) {
    const f = sp.frame(s);
    const [mx, my] = toPx(f.x, f.z);
    disc(mx, my, 3, 20, 20, 20);
  }
  writeFileSync(out!, png(W, H, img));
  console.log("wrote " + out);
}
