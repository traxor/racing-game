// Iron Gorge terrain preview: a hillshaded PNG of the heights with the road, water and the tunnel / jump marked.
//   node scripts/run-ts.mjs scripts/probes/gorge-terrain.ts <out.png> [mapId]
import { writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { runSync } from "../../src/core/slicing";
import { getMap } from "../../src/maps";
import { jumpTerrainRanges } from "../../src/track/jumps";
import { hashString, terrainHeightsGen, terrainSampler } from "../../src/track/Terrain";
import { TrackSpline } from "../../src/track/TrackSpline";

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
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

export default async function (ctx: { args: string[] }): Promise<void> {
  const out = ctx.args[0]!;
  const map = getMap(ctx.args[1] ?? "iron-gorge")!;
  const spline = new TrackSpline(map.controlPoints, map.halfWidth);
  const bridges = [...(map.bridges ?? []), ...jumpTerrainRanges(map)];
  const heights = runSync(terrainHeightsGen(map.terrain, spline, bridges, hashString(map.id), map.tunnels));
  const sample = terrainSampler(map.terrain, heights);
  const size = map.terrain.size;
  const W = 1000;
  const px = size / W;
  const water = map.terrain.waterLevel ?? -1e9;
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < heights.length; i++) {
    lo = Math.min(lo, heights[i]!);
    hi = Math.max(hi, heights[i]!);
  }
  console.log(`terrain ${size} m, heights ${lo.toFixed(1)}..${hi.toFixed(1)}, water ${water}`);
  const img = new Uint8Array(W * W * 3);
  for (let j = 0; j < W; j++) {
    for (let i = 0; i < W; i++) {
      const x = -size / 2 + (i + 0.5) * px;
      const z = size / 2 - (j + 0.5) * px; // north up
      const h = sample(x, z);
      const dx = sample(x + 4, z) - sample(x - 4, z);
      const dz = sample(x, z + 4) - sample(x, z - 4);
      const shade = Math.max(0.35, Math.min(1.3, 0.85 - (dx * 0.5 + dz * -0.3) * 0.12));
      const t = Math.max(0, Math.min(1, (h - 0) / 100));
      let r = (70 + 150 * t) * shade;
      let g = (110 + 80 * t) * shade;
      let b = (60 + 120 * t) * shade;
      if (h < water) {
        r = 40;
        g = 90;
        b = 170;
      }
      const o = (j * W + i) * 3;
      img[o] = Math.min(255, r);
      img[o + 1] = Math.min(255, g);
      img[o + 2] = Math.min(255, b);
    }
  }
  const put = (x: number, z: number, r: number, g: number, b: number, rad = 1): void => {
    const i = Math.round((x + size / 2) / px);
    const j = Math.round((size / 2 - z) / px);
    for (let a = -rad; a <= rad; a++)
      for (let c = -rad; c <= rad; c++) {
        const ii = i + a;
        const jj = j + c;
        if (ii < 0 || jj < 0 || ii >= W || jj >= W) continue;
        const o = (jj * W + ii) * 3;
        img[o] = r;
        img[o + 1] = g;
        img[o + 2] = b;
      }
  };
  for (let s = 0; s < spline.length; s += 2) {
    const f = spline.frame(s);
    put(f.x, f.z, 255, 255, 255, 1);
  }
  for (let s = 0; s < spline.length; s += 100) {
    const f = spline.frame(s);
    put(f.x, f.z, 255, 0, 0, 3);
  }
  const jr = jumpTerrainRanges(map);
  for (const r of jr) {
    const f = spline.frame((r.from + r.to) / 2);
    put(f.x, f.z, 255, 220, 0, 5);
  }
  writeFileSync(out, png(W, W, img));
  // cross-section along the jump
  for (const r of jr) {
    const mid = (r.from + r.to) / 2;
    const f = spline.frame(mid);
    console.log(`jump at s=${mid.toFixed(0)} (${f.x.toFixed(0)}, ${f.z.toFixed(0)}) deck y ${f.y.toFixed(1)}:`);
    for (let a = -50; a <= 50; a += 10) {
      const x = f.x + Math.sin(f.heading) * a;
      const z = f.z + Math.cos(f.heading) * a;
      let line = `  along ${String(a).padStart(4)}: `;
      for (let l = -60; l <= 60; l += 15) {
        const xx = x + Math.cos(f.heading) * l;
        const zz = z - Math.sin(f.heading) * l;
        line += sample(xx, zz).toFixed(0).padStart(5);
      }
      console.log(line);
    }
  }
  console.log("wrote " + out);
}
